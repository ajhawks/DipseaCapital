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

async function recordAndStop(page: Page, transcript: string): Promise<void> {
  await page.click('button[aria-label="Start recording"]');
  // Inject transcript text into the mock SpeechRecognition instance
  await page.evaluate((text: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__setSpeechTranscript(text);
  }, transcript);
  await page.click('button[aria-label="Stop recording"]');
}

const CONFIRM = { name: 'Confirm and send draft to Silexx' };

// ── per-test setup ────────────────────────────────────────────────────────────

test.beforeEach(async ({ page }) => {

  // Replace the browser's SpeechRecognition with a controllable stub.
  // Exposes window.__setSpeechTranscript(text) which tests call to inject a
  // final transcript before clicking Stop.
  await page.addInitScript(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let activeInstance: any = null;

    class MockSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onresult: any = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onerror: any = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      onend: any = null;

      constructor() { activeInstance = this; }
      start() {}
      // Firing onend is what the hook reacts to: it flips isRecording→false and
      // triggers submitTranscript via the useEffect in VoiceOrderPanel.
      stop() { this.onend?.(new Event('end')); }
      abort() { this.onend?.(new Event('end')); }
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).SpeechRecognition = MockSpeechRecognition;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).webkitSpeechRecognition = MockSpeechRecognition;

    // Called by tests to push a final transcript into the active recognition instance.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__setSpeechTranscript = (text: string) => {
      if (!activeInstance?.onresult) return;
      // Build a minimal SpeechRecognitionResultList-shaped object
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result: any = [{ transcript: text, confidence: 1.0 }];
      result.isFinal = true;
      activeInstance.onresult({ resultIndex: 0, results: [result] });
    };
  });

});

// ── tests ─────────────────────────────────────────────────────────────────────

test('voice happy path: speak → draft card → confirm → populated and verified, not submitted', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/');
  await recordAndStop(page, 'Buy 100 shares of AAPL at 195.50');

  const card = page.getByTestId('draft-card');
  await expect(card.getByTestId('draft-badge')).toHaveText('Awaiting confirmation');
  await expect(card.getByText('Draft order to buy 100 shares of AAPL with a limit of $195.50.')).toBeVisible();
  await expect(card.getByText(/Nothing is submitted or executed by this app/)).toBeVisible();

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
