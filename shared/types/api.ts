import type { EditableFields, OrderDraft, SymbolCandidate } from './order.js';

export interface ParseRequest {
  transcript: string;
  /**
   * A ticker the user explicitly chose after an AMBIGUOUS_SYMBOL clarification.
   * When present, symbol resolution is skipped and this ticker is used.
   */
  symbolOverride?: string;
}

/** The order could be drafted if the trader answers a question. Nothing was guessed. */
export interface Clarification {
  code: 'MISSING_FIELDS' | 'AMBIGUOUS_SYMBOL' | 'LOW_CONFIDENCE';
  message: string;
  missingFields?: string[];
  candidates?: SymbolCandidate[];
}

/** The utterance can't become a draft in this release. */
export interface Refusal {
  code: 'MULTI_ORDER_UNSUPPORTED' | 'OPTIONS_UNSUPPORTED' | 'PARSE_FAILED';
  message: string;
}

export interface ParseResponse {
  drafts: OrderDraft[];
  clarifications: Clarification[];
  refusals: Refusal[];
}

export type ApiErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'STALE_VERSION'
  | 'INVALID_STATE'
  | 'VALIDATION_BLOCKED'
  | 'WARNINGS_UNACKNOWLEDGED'
  | 'HANDOFF_DISABLED'
  | 'PARSER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'UNAUTHORIZED'
  | 'SESSION_EXPIRED'
  | 'INVALID_CODE'
  | 'ACCOUNT_LOCKED'
  | 'FORBIDDEN_ORIGIN'
  | 'FORBIDDEN'
  | 'SIGNIN_UNAVAILABLE'
  | 'VOICE_UNAVAILABLE'
  | 'AUDIO_TOO_LARGE'
  | 'UNSUPPORTED_AUDIO'
  | 'SERVER_ERROR';

/**
 * POST /api/transcribe (S3.6): the body is the audio itself (audio/wav from the
 * browser, 16 kHz mono). The audio is transcribed in memory by the local
 * whisper.cpp service and never stored (INV-11).
 */
export interface TranscribeResponse {
  /** What was heard; may be empty if nothing intelligible was said. */
  text: string;
  /** Length of the clip, when the server could read it from the WAV header. */
  audioMs?: number;
  /** Time spent in the speech-to-text service. */
  latencyMs: number;
}

export interface ApiError {
  error: string;
  code: ApiErrorCode;
  /** Present on STALE_VERSION / INVALID_STATE so the client can reload the card. */
  draft?: OrderDraft;
}

export interface EditDraftRequest {
  version: number;
  changes: EditableFields;
}

export interface VersionedRequest {
  version: number;
}

export interface AcknowledgeRequest {
  version: number;
  codes: string[];
}

export type ManualCheckResult = 'present_correct' | 'absent' | 'wrong';

export interface ReconcileRequest {
  /** Omit to ask the server to look the ticket up in Silexx (when supported). */
  manualResult?: ManualCheckResult;
}

export interface DraftResponse {
  draft: OrderDraft;
}

export interface DraftListResponse {
  drafts: OrderDraft[];
}

export type SilexxMode = 'off' | 'dry_run' | 'stub' | 'live';

export interface HandoffAvailability {
  enabled: boolean;
  reason?: string;
  /** How the server's Silexx adapter is configured. `dry_run` builds requests and sends nothing. */
  silexxMode?: SilexxMode;
}

/**
 * Dry run (S5.2a): the exact Silexx CreateOrder request the server would send
 * for a draft, built and guarded like a real send but never sent. The account,
 * host and token are placeholders; they never reach the browser.
 */
export interface SilexxRequestPreview {
  mode: 'dry_run';
  sent: false;
  draftId: string;
  version: number;
  method?: 'POST';
  url?: string;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  /** Which parts were replaced by placeholders. */
  redacted: string[];
  notes: string[];
  /** Why no request could be built for this draft. */
  refusal?: string;
}

/**
 * After Google sign-in (S4.1): `mfa` asks for an authenticator code; `enroll`
 * shows a QR code to scan first (the secret is also given for manual entry).
 */
export interface PendingSignIn {
  next: 'mfa' | 'enroll';
  email: string;
  enrollment?: { qrDataUrl: string; secret: string };
}

export interface MfaRequest {
  /** A 6-digit authenticator code, or a one-time backup code. */
  code: string;
}

export interface SessionResponse {
  userId: string;
  isAdmin: boolean;
  /** One-time backup codes, returned once right after authenticator enrollment. */
  backupCodes?: string[];
}

/** A user as the admin page shows it. No secrets. */
export interface AdminUser {
  email: string;
  isAdmin: boolean;
  enrolled: boolean;
  locked: boolean;
  disabled: boolean;
  createdAt: string;
  lastSignInAt?: string;
}

/** Every admin change carries a fresh authenticator code (step-up). */
export interface StepUp {
  code: string;
}
