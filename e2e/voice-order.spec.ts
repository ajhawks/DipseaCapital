import { test, expect, type Page, type Route } from '@playwright/test';

// ── mock API ──────────────────────────────────────────────────────────────────
// A small in-test stand-in for the server's draft lifecycle, so the UI can be
// driven through confirm / edit / handoff without a backend.

type Json = Record<string, unknown>;

const BASE_DRAFT = {
  side: 'BUY',
  quantity: 100,
  symbol: 'AAPL',
  rawSymbol: 'AAPL',
  orderType: 'LIMIT',
  limitPrice: 195.5,
  assetClass: 'EQUITY',
  contentHash: 'h1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  issues: [],
  acknowledgedWarnings: [],
  handoff: { state: 'none' },
};

interface MockOptions {
  parse?: Json;
  handoff?: Json;
  availability?: Json;
  /** Start signed out, to drive the sign-in screens. */
  signedOut?: boolean;
  /** Make Google sign-in come back refused with this reason (e.g. wrong_domain). */
  googleRefusal?: string;
}

interface MockApi {
  calls: string[];
  /** Simulate the server ending the session (expiry, restart). */
  endSession: () => void;
}

async function mockApi(page: Page, opts: MockOptions = {}): Promise<MockApi> {
  let signedIn = !opts.signedOut;
  // Someone who starts signed in has enrolled an authenticator before.
  let enrolled = !opts.signedOut;
  let pending: 'mfa' | 'enroll' | null = null;
  const api: MockApi = { calls: [], endSession: () => (signedIn = false) };
  const drafts = new Map<string, Json>();
  let seq = 0;
  const unauthorized = { status: 401, json: { error: 'Your session has ended. Sign in again; your drafts are saved.', code: 'UNAUTHORIZED' } };
  const EMAIL = 'e2e-trader@dipseacapital.com';

  await page.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = (req.postDataJSON() ?? {}) as Json;
    const path = url.pathname;
    api.calls.push(`${req.method()} ${path}`);

    if (path === '/api/auth/session') return route.fulfill(signedIn ? { json: { userId: 'e2e-trader', isAdmin: false } } : unauthorized);
    // Google's round trip, collapsed: the server would redirect to Google and back.
    if (path === '/api/auth/google/start') {
      if (opts.googleRefusal) return route.fulfill({ status: 302, headers: { location: `/?signin_error=${opts.googleRefusal}` } });
      pending = enrolled ? 'mfa' : 'enroll';
      return route.fulfill({ status: 302, headers: { location: '/' } });
    }
    if (path === '/api/auth/pending') {
      if (!pending) return route.fulfill({ status: 401, json: { error: 'Your sign-in timed out.', code: 'SESSION_EXPIRED' } });
      return route.fulfill({
        json: pending === 'enroll'
          ? { next: 'enroll', email: EMAIL, enrollment: { qrDataUrl: 'data:image/png;base64,iVBORw0KGgo=', secret: 'JBSWY3DPEHPK3PXP' } }
          : { next: 'mfa', email: EMAIL },
      });
    }
    if (path === '/api/auth/mfa') {
      if (body['code'] !== '123456') return route.fulfill({ status: 401, json: { error: 'That code is not valid.', code: 'INVALID_CODE' } });
      const firstTime = pending === 'enroll';
      signedIn = true;
      enrolled = true;
      pending = null;
      return route.fulfill({ json: { userId: 'e2e-trader', isAdmin: false, ...(firstTime ? { backupCodes: ['aaaa-bbbb-cccc', 'dddd-eeee-ffff'] } : {}) } });
    }
    if (path === '/api/auth/logout') {
      signedIn = false;
      return route.fulfill({ json: { ok: true } });
    }
    if (!signedIn) return route.fulfill(unauthorized);

    if (path === '/api/parse') {
      if (opts.parse) return route.fulfill({ json: opts.parse });
      seq += 1;
      const d = { ...BASE_DRAFT, id: `d${seq}`, version: 1, state: 'awaiting_confirmation', ...(body['symbolOverride'] ? { symbol: body['symbolOverride'] } : {}) };
      drafts.set(d.id, d);
      return route.fulfill({ json: { drafts: [d], clarifications: [], refusals: [] } });
    }
    if (path === '/api/drafts' && req.method() === 'GET') {
      return route.fulfill({ json: { drafts: [...drafts.values()].filter((d) => d['state'] !== 'cancelled') } });
    }
    if (path === '/api/drafts/handoff-availability') return route.fulfill({ json: opts.availability ?? { enabled: true } });

    const m = /^\/api\/drafts\/([^/]+)(?:\/(\w+))?$/.exec(path);
    const d = m ? drafts.get(m[1] as string) : undefined;
    if (!m || !d) return route.fulfill({ status: 404, json: { error: 'Draft not found.', code: 'NOT_FOUND' } });
    if (body['version'] !== undefined && body['version'] !== d['version']) {
      return route.fulfill({ status: 409, json: { error: 'stale', code: 'STALE_VERSION', draft: d } });
    }
    const action = m[2] ?? 'edit';
    const v = (d['version'] as number) + 1;
    let next: Json = d;
    if (action === 'edit') next = { ...d, ...(body['changes'] as Json), version: v, state: 'awaiting_confirmation', confirmation: undefined, handoff: { state: 'none' } };
    if (action === 'confirm') next = { ...d, version: v, state: 'confirmed', confirmation: { version: v, contentHash: 'h1', confirmedAt: 'now' } };
    if (action === 'cancel') next = { ...d, state: 'cancelled' };
    if (action === 'handoff') {
      next = { ...d, handoff: opts.handoff ?? { state: 'populated_verified', silexxTicketId: 'STUB-0001', message: 'Populated in Silexx, fields verified. Not submitted. Review and submit in Silexx.' } };
    }
    drafts.set(d['id'] as string, next);
    return route.fulfill({ json: { draft: next } });
  });
  return api;
}

// ── helpers ───────────────────────────────────────────────────────────────────

/** What the page posted to /api/transcribe, decoded from its WAV header. */
interface PostedClip {
  contentType: string;
  bytes: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  durationMs: number;
  /** Root-mean-square level of the samples (0..1); silence is ~0. */
  rms: number;
}

function readWav(buf: Buffer, contentType: string): PostedClip {
  expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
  expect(buf.toString('ascii', 8, 12)).toBe('WAVE');
  const sampleRate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22);
  const dataBytes = buf.readUInt32LE(40);
  let sum = 0;
  const n = Math.floor((buf.length - 44) / 2);
  for (let i = 0; i < n; i++) sum += (buf.readInt16LE(44 + i * 2) / 32768) ** 2;
  return {
    contentType,
    bytes: buf.length,
    sampleRate,
    channels,
    bitsPerSample: buf.readUInt16LE(34),
    durationMs: (dataBytes / (sampleRate * channels * 2)) * 1000,
    rms: Math.sqrt(sum / Math.max(1, n)),
  };
}

/**
 * Stand-in for the server's whisper.cpp: answer /api/transcribe with `reply`
 * (heard words, or a scripted error) and keep each clip the page posted.
 */
async function mockTranscribe(page: Page, reply: string | { status: number; json: Json }): Promise<PostedClip[]> {
  const clips: PostedClip[] = [];
  await page.unroute('**/api/transcribe');
  await page.route('**/api/transcribe', (route) => {
    const req = route.request();
    clips.push(readWav(req.postDataBuffer() ?? Buffer.alloc(0), req.headers()['content-type'] ?? ''));
    if (typeof reply === 'string') return route.fulfill({ json: { text: reply, latencyMs: 120, audioMs: 1000 } });
    return route.fulfill(reply);
  });
  return clips;
}

/**
 * Push-to-talk with the fake microphone (Chromium plays e2e/fixtures/order-clip.wav),
 * then stop. The real MediaRecorder → 16 kHz WAV → POST /api/transcribe path runs;
 * the mocked server "hears" `transcript`.
 */
async function recordAndStop(page: Page, transcript: string): Promise<PostedClip[]> {
  const clips = await mockTranscribe(page, transcript);
  await page.click('button[aria-label="Start recording"]');
  await expect(page.locator('button[aria-label="Stop recording"]')).toBeVisible({ timeout: MIC_START_MS });
  await page.waitForTimeout(800); // let the recorder capture some of the clip
  await page.click('button[aria-label="Stop recording"]');
  return clips;
}

/** A cold browser can take a few seconds to open the (fake) microphone. */
const MIC_START_MS = 15_000;

const CONFIRM = { name: 'Confirm and send draft to Silexx' };

// ── tests ─────────────────────────────────────────────────────────────────────

test('voice happy path: speak → draft card → confirm → populated and verified, not submitted', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await recordAndStop(page, 'Buy 100 shares of AAPL at 195.50');

  const card = page.getByTestId('draft-card');
  await expect(card.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
  await expect(card.getByText('Draft order to buy 100 shares of AAPL with a limit of $195.50.')).toBeVisible();
  // The drafts-only notice is the persistent banner (the per-card line was removed on the owner's request).
  await expect(page.getByText(/Nothing is submitted by this app/)).toBeVisible();

  await card.getByRole('button', CONFIRM).click();
  await expect(card.getByTestId('draft-badge')).toHaveText('Populated, verified');
  await expect(card.getByText(/fields verified\. Not submitted/)).toBeVisible();
  expect(api.calls).toContain('POST /api/drafts/d1/confirm');
  expect(api.calls).toContain('POST /api/drafts/d1/handoff');
});

test('manual text entry drafts an order with no microphone', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
});

test('clarification: ambiguous symbol → trader picks → drafted with that symbol', async ({ page }) => {
  let parses = 0;
  await mockApi(page);
  await page.route('**/api/parse', async (route) => {
    parses += 1;
    if (parses === 1) {
      return route.fulfill({
        json: {
          drafts: [],
          refusals: [],
          clarifications: [{ code: 'AMBIGUOUS_SYMBOL', message: '"Alphabet" matches more than one ticker.', candidates: [{ symbol: 'GOOGL', name: 'Class A' }, { symbol: 'GOOG', name: 'Class C' }] }],
        },
      });
    }
    return route.fallback();
  });
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 10 Alphabet at market');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('clarification')).toContainText('matches more than one ticker');
  await expect(page.getByTestId('draft-card')).toHaveCount(0);
  await page.getByRole('button', { name: /GOOGL/ }).click();
  await expect(page.getByTestId('draft-card')).toContainText('GOOGL');
});

test('an earlier question is not stranded: Try again brings it back, Remove clears the entry', async ({ page }) => {
  const ambiguous = {
    drafts: [],
    refusals: [],
    clarifications: [{ code: 'AMBIGUOUS_SYMBOL', message: '"Alphabet" matches more than one ticker.', candidates: [{ symbol: 'GOOGL', name: 'Class A' }, { symbol: 'GOOG', name: 'Class C' }] }],
  };
  await mockApi(page);
  await page.route('**/api/parse', async (route) => {
    const body = route.request().postDataJSON() as { transcript?: string; symbolOverride?: string };
    return String(body.transcript ?? '').includes('Alphabet') && !body.symbolOverride ? route.fulfill({ json: ambiguous }) : route.fallback();
  });
  await page.goto('/');
  const log = page.getByRole('list', { name: 'Tickets, newest first' });
  await page.getByLabel('Order text').fill('buy 10 Alphabet at market');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('clarification')).toBeVisible();
  // A new order replaces the question on the right; #1 must not be left stuck.
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(1);
  await expect(page.getByTestId('clarification')).toHaveCount(0);
  await expect(log).toContainText('Needs a choice: press Try again');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('clarification')).toContainText('matches more than one ticker');
  await page.getByRole('button', { name: /GOOGL/ }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(2);

  // A refused/unresolved entry can simply be removed from the list.
  await page.getByLabel('Order text').fill('buy 10 Alphabet at market');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('clarification')).toBeVisible();
  await page.getByRole('button', { name: 'Remove #3 from the list' }).click();
  await expect(page.getByTestId('clarification')).toHaveCount(0);
  await expect(log).not.toContainText('#3');
});

test('Clear all cancels open drafts after one confirmation and empties the list; nothing reaches Silexx', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  for (let i = 0; i < 2; i += 1) {
    await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
    await page.getByRole('button', { name: 'Draft it' }).click();
    await expect(page.getByTestId('draft-card')).toHaveCount(i + 1);
  }
  // Saying no to the confirmation changes nothing.
  page.once('dialog', (dlg) => void dlg.dismiss());
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(2);
  page.once('dialog', (dlg) => {
    expect(dlg.message()).toContain('Cancel 2 open drafts');
    void dlg.accept();
  });
  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(0);
  await expect(page.getByText('No tickets yet')).toBeVisible();
  expect(api.calls.filter((c) => c.endsWith('/cancel'))).toHaveLength(2);
  expect(api.calls.some((c) => c.endsWith('/handoff'))).toBe(false);
});

test('refusal: several orders in one utterance → nothing drafted, reason shown', async ({ page }) => {
  await mockApi(page, {
    parse: { drafts: [], clarifications: [], refusals: [{ code: 'MULTI_ORDER_UNSUPPORTED', message: 'This sounds like more than one order (heard: buy, sell). Enter one order at a time. Nothing was drafted.' }] },
  });
  await page.goto('/');
  await recordAndStop(page, 'buy 100 AAPL and sell 50 MSFT');
  await expect(page.getByTestId('refusal')).toContainText('more than one order');
  await expect(page.getByTestId('draft-card')).toHaveCount(0);
});

test('edit after confirm → card returns to Awaiting confirmation', async ({ page }) => {
  await mockApi(page, { availability: { enabled: false, reason: 'Silexx is not configured on this server.' } });
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  const card = page.getByTestId('draft-card');
  await card.getByRole('button', CONFIRM).click();
  await expect(card.getByTestId('draft-badge')).toHaveText('Confirmed · handoff disabled');

  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByLabel('Quantity').fill('250');
  await card.getByRole('button', { name: 'Save changes' }).click();
  await expect(card.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
  await expect(card.getByText(/buy 250 shares/)).toBeVisible();
});

test('Silexx dry run: confirmed card shows the exact request, marked not sent; no handoff call is made', async ({ page }) => {
  const api = await mockApi(page, {
    availability: {
      enabled: false,
      silexxMode: 'dry_run',
      reason: 'Dry run: nothing is sent to Silexx. The exact request that would be sent is shown on the card.',
    },
  });
  await page.route('**/api/drafts/*/silexx-request', (route) => {
    api.calls.push(`GET ${new URL(route.request().url()).pathname}`);
    return route.fulfill({
      json: {
        mode: 'dry_run',
        sent: false,
        draftId: 'd1',
        version: 2,
        method: 'POST',
        url: 'https://<SILEXX_HOST>/api/v1/orders/create',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <token from /application/login>' },
        body: {
          account_id: '<SILEXX_ACCOUNT_ID>', ord_type: 'ORD_TYPE_LIMIT', position_effect: 'POSITION_EFFECT_AUTO',
          price: { value: 195.5 }, price_type: 'PRICE_TYPE_PER_UNIT', qty: 100, route: 'STAGE', side: 'SIDE_BUY',
          symbol: { value: 'AAPL' }, tif: 'TIF_DAY',
        },
        redacted: ['host', 'token', 'account_id'],
        notes: ['Dry run: this request was built but not sent. Nothing reached Silexx.'],
      },
    });
  });
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  const card = page.getByTestId('draft-card');
  await expect(card.getByTestId('dry-run-request')).toHaveCount(0); // only once confirmed
  await card.getByRole('button', CONFIRM).click();
  await expect(card.getByTestId('draft-badge')).toHaveText('Confirmed · handoff disabled');
  const preview = card.getByTestId('dry-run-request');
  await expect(preview).toContainText('not sent');
  await expect(preview).toContainText('"route": "STAGE"');
  await expect(preview).toContainText('"account_id": "<SILEXX_ACCOUNT_ID>"');
  await expect(card.getByText(/exact request that would be sent is shown/)).toBeVisible();
  await expect(card.getByRole('button', { name: /Send draft to Silexx/ })).toHaveCount(0);
  expect(api.calls).toContain('GET /api/drafts/d1/silexx-request');
  expect(api.calls.some((c) => c.endsWith('/handoff'))).toBe(false);
});

test('uncertain handoff: says check Silexx, offers reconciliation, no blind retry', async ({ page }) => {
  await mockApi(page, { handoff: { state: 'uncertain', message: 'Silexx did not respond in time. Outcome unknown: check Silexx manually before doing anything else with this order.' } });
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  const card = page.getByTestId('draft-card');
  await card.getByRole('button', CONFIRM).click();
  await expect(card.getByTestId('draft-badge')).toHaveText('Outcome uncertain: check Silexx');
  await expect(card.getByRole('button', { name: 'Checked: not in Silexx' })).toBeVisible();
  await expect(card.getByRole('button', { name: /Try handoff again|Send draft to Silexx/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Edit' })).toHaveCount(0);
});

test('keyboard-only: Confirm is reachable by Tab, not auto-focused, and Enter in the text box never confirms', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  const box = page.getByLabel('Order text');
  await box.fill('buy 100 AAPL at 195.50');
  await box.press('Enter');
  const confirm = page.getByRole('button', CONFIRM);
  await expect(confirm).toBeEnabled();
  await expect(confirm).not.toBeFocused();

  // Enter in the text field submits another parse at most; it never confirms.
  await box.fill('buy 5 MSFT at market');
  await box.press('Enter');
  await expect(page.getByTestId('draft-card')).toHaveCount(2);
  expect(api.calls.some((c) => c.endsWith('/confirm'))).toBe(false);

  // Tab until the first card's Confirm has focus, then activate it with the keyboard.
  const first = page.getByTestId('draft-card').first().getByRole('button', CONFIRM);
  for (let i = 0; i < 25 && !(await first.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('draft-badge').first()).toHaveText('Populated, verified');
  // The second draft is untouched: confirmation is per draft.
  await expect(page.getByTestId('draft-badge').nth(1)).toHaveText('Awaiting confirmation');
});

test('cancel: the draft disappears and nothing is handed off', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await recordAndStop(page, 'Buy 100 shares of AAPL at 195.50');
  await page.getByRole('button', { name: 'Cancel draft' }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(0);
  expect(api.calls.some((c) => c.endsWith('/handoff'))).toBe(false);
});

test('sign-in: Google → authenticator enrollment → backup codes → app; wrong code is refused', async ({ page }) => {
  await mockApi(page, { signedOut: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in with Google' }).click();
  await expect(page.getByAltText('Authenticator setup QR code')).toBeVisible();
  await expect(page.getByText('e2e-trader@dipseacapital.com')).toBeVisible();

  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toContainText('not valid');

  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  // Backup codes are shown once, before entering the app.
  await expect(page.getByRole('list', { name: 'Backup codes' })).toContainText('aaaa-bbbb-cccc');
  await page.getByRole('button', { name: /saved these codes/ }).click();
  await expect(page.getByLabel('Order text')).toBeVisible();
  await expect(page.getByText('e2e-trader', { exact: true })).toBeVisible();
});

test('sign-in: a non-company Google account is turned away with a clear reason', async ({ page }) => {
  await mockApi(page, { signedOut: true, googleRefusal: 'wrong_domain' });
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('alert')).toContainText('Dipsea Capital Google account');
  await expect(page.getByRole('link', { name: 'Sign in with Google' })).toBeVisible();
  await expect(page.getByLabel('Order text')).toHaveCount(0);
});

test('session ends mid-review → back to sign-in with notice; drafts are still there after signing in', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('draft-card')).toHaveCount(1);

  api.endSession();
  await page.getByRole('button', CONFIRM).click();
  await expect(page.getByRole('status')).toContainText('Your drafts are saved');
  expect(api.calls.filter((c) => c.endsWith('/confirm'))).toHaveLength(1); // refused by the server, not retried

  await page.getByRole('link', { name: 'Sign in with Google' }).click();
  await page.getByLabel('Code from your authenticator app').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
});

// ── S3.6: self-hosted speech to text ─────────────────────────────────────────

test('whisper voice: fixture clip → 16 kHz mono WAV posted → transcript → ticket', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  const clips = await recordAndStop(page, 'Buy 100 shares of AAPL at 195.50');

  await expect(page.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
  await expect(page.getByRole('log', { name: 'Live transcript' })).toContainText('Buy 100 shares of AAPL at 195.50');
  await expect(page.getByRole('list', { name: 'Tickets, newest first' })).toContainText('Spoken');

  // The browser converted the recording to what whisper.cpp reads natively.
  expect(clips).toHaveLength(1);
  const clip = clips[0] as PostedClip;
  expect(clip.contentType).toBe('audio/wav');
  expect(clip).toMatchObject({ sampleRate: 16000, channels: 1, bitsPerSample: 16 });
  expect(clip.durationMs).toBeGreaterThan(300);
  expect(clip.bytes).toBeLessThan(1024 * 1024);
  expect(clip.rms).toBeGreaterThan(0.005); // the fake mic's clip, not silence
  // The transcript went through the normal parse flow, exactly like typed text.
  expect(api.calls).toContain('POST /api/parse');
});

test('whisper voice: Alt+V starts and Escape stops (keyboard push-to-talk)', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  const clips = await mockTranscribe(page, 'sell 50 MSFT at market');
  await expect(page.locator('button[aria-label="Start recording"]')).toBeVisible(); // workspace mounted
  await page.keyboard.press('Alt+KeyV');
  await expect(page.locator('button[aria-label="Stop recording"]')).toBeVisible({ timeout: MIC_START_MS });
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('draft-card')).toHaveCount(1);
  await expect(page.getByRole('log', { name: 'Live transcript' })).toContainText('sell 50 MSFT at market');
  expect(clips).toHaveLength(1);
});

test('whisper unavailable → clear error, no ticket, and typed entry still works', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await mockTranscribe(page, {
    status: 503,
    json: { error: 'Voice transcription is unavailable right now. You can type the order instead.', code: 'VOICE_UNAVAILABLE' },
  });
  await page.click('button[aria-label="Start recording"]');
  await expect(page.locator('button[aria-label="Stop recording"]')).toBeVisible({ timeout: MIC_START_MS });
  await page.waitForTimeout(500);
  await page.click('button[aria-label="Stop recording"]');

  await expect(page.getByRole('alert')).toContainText('Voice transcription is unavailable right now. You can type the order instead.');
  await expect(page.getByTestId('draft-card')).toHaveCount(0);
  expect(api.calls).not.toContain('POST /api/parse');
  // The microphone is ready to try again, and typing works.
  await expect(page.locator('button[aria-label="Start recording"]')).toBeEnabled();
  await page.getByLabel('Order text').fill('buy 100 AAPL at 195.50');
  await page.getByRole('button', { name: 'Draft it' }).click();
  await expect(page.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
});

test('whisper hears nothing → asks to try again, nothing is parsed', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await recordAndStop(page, '   ');
  await expect(page.getByRole('alert')).toContainText('No words were heard');
  expect(api.calls).not.toContain('POST /api/parse');
});

// ── S3.8 follow-up: ticket layout ─────────────────────────────────────────────

for (const size of [{ width: 1280, height: 720 }, { width: 800, height: 900 }]) {
  test(`layout ${size.width}×${size.height}: several tickets never overlap, no sideways scroll, newest Confirm reachable`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockApi(page);
    // Tickets 1, 3 and 5 (so also the newest) carry two warnings: the tallest ordinary awaiting ticket.
    let n = 0;
    await page.route('**/api/parse', async (route) => {
      n += 1;
      if (n % 2 === 0) return route.fallback();
      const d = {
        ...BASE_DRAFT, id: `w${n}`, version: 1, state: 'awaiting_confirmation', quantity: 10000, timeInForce: 'GTC', account: 'DIPSEA-MAIN-PRIME-0001',
        issues: [
          { code: 'LARGE_NOTIONAL', severity: 'warning', message: 'Notional value is $1,955,000, above your $1,000,000 review threshold.' },
          { code: 'PRICE_AWAY', severity: 'warning', message: 'Limit price is 6.2% away from the last trade ($184.10).' },
        ],
      };
      return route.fulfill({ json: { drafts: [d], clarifications: [], refusals: [] } });
    });
    await page.goto('/');
    const cards = page.getByTestId('draft-card');
    for (let i = 0; i < 5; i++) {
      await page.getByLabel('Order text').fill(`buy ${100 + i} AAPL at 195.50`);
      await page.getByRole('button', { name: 'Draft it' }).click();
      await expect(cards).toHaveCount(i + 1);
    }
    await page.waitForTimeout(400); // let the fade-in finish

    const boxes = await cards.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i] as DOMRect;
        const b = boxes[j] as DOMRect;
        const overlap = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        expect(overlap, `cards ${i} and ${j} overlap`).toBe(false);
      }
    }
    const { scrollW, clientW } = await page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth }));
    expect(scrollW).toBeLessThanOrEqual(clientW);

    // The newest ticket (with warnings) fits: once scrolled to, its whole card and Confirm are on screen.
    const newest = cards.last();
    await newest.scrollIntoViewIfNeeded();
    // Measured against what is actually visible: the viewport, and on wide screens the
    // ticket pane, which scrolls on its own and clips whatever is outside it.
    const fits = await newest.evaluate((card) => {
      const pane = (card.closest('section[aria-label="Tickets"]') as HTMLElement).getBoundingClientRect();
      const confirm = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Confirm and send draft to Silexx') as HTMLElement;
      const top = Math.max(0, pane.top);
      const bottom = Math.min(window.innerHeight, pane.bottom);
      const inside = (r: DOMRect) => r.top >= top - 1 && r.bottom <= bottom + 1 && r.left >= 0 && r.right <= window.innerWidth;
      return { confirm: inside(confirm.getBoundingClientRect()), card: inside(card.getBoundingClientRect()) };
    });
    expect(fits.confirm, 'newest ticket Confirm is fully visible').toBe(true);
    if (size.width >= 1024) expect(fits.card, 'the whole newest ticket fits in the ticket pane').toBe(true);
  });
}
