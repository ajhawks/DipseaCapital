import type {
  ApiError,
  DraftListResponse,
  DraftResponse,
  EditableFields,
  HandoffAvailability,
  AdminUser,
  PendingSignIn,
  ManualCheckResult,
  OrderDraft,
  ParseRequest,
  ParseResponse,
  SessionResponse,
  SilexxRequestPreview,
  TranscribeResponse,
} from '@silexx/shared';

/** A non-2xx API response. `draft` is the server's current copy when the request was stale. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ApiError['code'];
  readonly draft: OrderDraft | undefined;
  constructor(status: number, body: ApiError) {
    super(body.error);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = body.code;
    this.draft = body.draft;
  }
}

let onSessionEnded: (() => void) | undefined;

/** Called whenever the server says the session is gone, so the app can show sign-in again. */
export function setSessionEndedHandler(handler: (() => void) | undefined): void {
  onSessionEnded = handler;
}

// The session lives in an httpOnly cookie the browser sends itself; no token is handled here.
async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  return send<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let err: ApiError;
    try {
      err = (await res.json()) as ApiError;
    } catch {
      err = { error: `Request failed with status ${res.status}`, code: 'SERVER_ERROR' };
    }
    if (res.status === 401 && err.code === 'UNAUTHORIZED' && !path.startsWith('/api/auth/')) onSessionEnded?.();
    throw new ApiRequestError(res.status, err);
  }
  return res.json() as Promise<T>;
}

/** Google sign-in is a full-page redirect, not a fetch: Google's page must be top-level. */
export const GOOGLE_SIGN_IN_URL = '/api/auth/google/start';

/** After Google: what the authenticator step needs (code prompt, or a QR to enroll). */
export const fetchPendingSignIn = () => request<PendingSignIn>('GET', '/api/auth/pending');

export const submitMfaCode = (code: string) => request<SessionResponse>('POST', '/api/auth/mfa', { code });

export const fetchSession = () => request<SessionResponse>('GET', '/api/auth/session');

export const logout = () => request<{ ok: true }>('POST', '/api/auth/logout');

// ── Admin (every change carries a fresh authenticator code) ──────────────────
export const fetchUsers = () => request<{ users: AdminUser[] }>('GET', '/api/admin/users');
export const addUser = (email: string, isAdmin: boolean, code: string) =>
  request<{ users: AdminUser[] }>('POST', '/api/admin/users', { email, isAdmin, code });
export const adminAction = (email: string, action: 'reset-mfa' | 'unlock' | 'disable', code: string, extra: Record<string, unknown> = {}) =>
  request<{ users: AdminUser[] }>('POST', `/api/admin/users/${encodeURIComponent(email)}/${action}`, { code, ...extra });
export const resetKillSwitch = (note: string, code: string) =>
  request<{ ok: true }>('POST', '/api/admin/kill-switch/reset', { note, code });

/**
 * Speech to text (S3.6): one clip, as 16 kHz mono WAV, to the server's local
 * whisper.cpp. The clip lives only in memory, here and on the server (INV-11).
 */
export const transcribeAudio = (wav: Blob) =>
  send<TranscribeResponse>('/api/transcribe', { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav });

export function fetchParse(transcript: string, symbolOverride?: string): Promise<ParseResponse> {
  const body: ParseRequest = symbolOverride ? { transcript, symbolOverride } : { transcript };
  return request('POST', '/api/parse', body);
}

export const fetchDrafts = () => request<DraftListResponse>('GET', '/api/drafts');

export const fetchAvailability = () => request<HandoffAvailability>('GET', '/api/drafts/handoff-availability');

const draftAction = (id: string, action: string, body: unknown) =>
  request<DraftResponse>('POST', `/api/drafts/${encodeURIComponent(id)}/${action}`, body).then((r) => r.draft);

export const editDraft = (d: OrderDraft, changes: EditableFields) =>
  request<DraftResponse>('PATCH', `/api/drafts/${encodeURIComponent(d.id)}`, { version: d.version, changes }).then(
    (r) => r.draft,
  );

export const acknowledgeWarnings = (d: OrderDraft, codes: string[]) =>
  draftAction(d.id, 'acknowledge', { version: d.version, codes });

export const confirmDraft = (d: OrderDraft) => draftAction(d.id, 'confirm', { version: d.version });

export const cancelDraft = (d: OrderDraft) => draftAction(d.id, 'cancel', { version: d.version });

export const handoffDraft = (d: OrderDraft) => draftAction(d.id, 'handoff', { version: d.version });

export const reconcileDraft = (d: OrderDraft, manualResult?: ManualCheckResult) =>
  draftAction(d.id, 'reconcile', manualResult ? { manualResult } : {});

/** Dry run only: the exact Silexx request the server would send for this draft. Nothing is sent. */
export const fetchSilexxRequest = (d: OrderDraft) =>
  request<SilexxRequestPreview>('GET', `/api/drafts/${encodeURIComponent(d.id)}/silexx-request`);
