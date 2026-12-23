import type { DraftState, HandoffState, OrderDraft } from '@silexx/shared';
import type { AuditData, AuditEvent, AuditRow } from '../audit/chain.js';

/** A login account. Secrets never leave the server; see services/auth. */
export interface StoredUser {
  /** Stable id used as the owner of drafts and in the audit log. */
  id: string;
  username: string;
  passwordHash: string;
  /** Base32 TOTP secret once enrollment is confirmed. */
  totpSecret?: string;
  /** Secret shown during enrollment, until the first valid code confirms it. */
  pendingTotpSecret?: string;
  /** Last accepted TOTP time step, so a code can't be replayed. */
  totpLastStep?: number;
  failedAttempts: number;
  lockedUntil?: string;
  disabled?: boolean;
  createdAt: string;
}

export interface KillSwitch {
  tripped: boolean;
  reason?: string;
  at?: string;
}

export type StoredDraft = OrderDraft & { userId: string };

/** Structured draft query: every implementation can turn this into an index lookup. */
export interface DraftFilter {
  userId?: string;
  contentHash?: string;
  handoffState?: HandoffState;
  /** Exclude drafts in this state. */
  notState?: DraftState;
  /** ISO time; only drafts updated at or after it. */
  updatedSince?: string;
}

export interface AuditEntry {
  userId: string;
  event: AuditEvent;
  draftId?: string;
  data?: AuditData;
}

/**
 * One atomic unit of work (R-ATOMIC). Everything done through a Tx commits
 * together or not at all. No network calls inside (R-ATOMIC 3).
 */
export interface Tx {
  getDraft(id: string): Promise<StoredDraft | undefined>;
  listDrafts(filter?: DraftFilter): Promise<StoredDraft[]>;
  putDraft(draft: StoredDraft): Promise<void>;
  getUser(id: string): Promise<StoredUser | undefined>;
  putUser(user: StoredUser): Promise<void>;
  audit(entry: AuditEntry): Promise<AuditRow>;
  getKillSwitch(): Promise<KillSwitch>;
  setKillSwitch(k: KillSwitch): Promise<void>;
  now(): string;
}

export type SessionStage = 'awaiting_mfa' | 'authenticated';

export interface SessionRecord {
  id: string;
  userId: string;
  stage: SessionStage;
  createdAt: number;
  lastSeenAt: number;
}

/** Sessions are not audited state, so they live outside transactions. */
export interface SessionRepo {
  create(s: SessionRecord): Promise<void>;
  get(id: string): Promise<SessionRecord | undefined>;
  touch(id: string, lastSeenAt: number): Promise<void>;
  delete(id: string): Promise<void>;
  deleteForUser(userId: string): Promise<void>;
}

/**
 * What the Silexx adapter knew around one send (S5.2a): order IDs on the account
 * just before it, and the ticket ID once known. Saved before the send so a
 * restart doesn't make later lookups less precise.
 */
export interface HandoffAttemptRecord {
  baseline?: string[];
  ticketId?: string;
  /** The ticket ID came from field matching, not from Silexx's answer. */
  inferred?: boolean;
}

export interface HandoffAttemptRepo {
  get(idempotencyKey: string): Promise<HandoffAttemptRecord | undefined>;
  put(idempotencyKey: string, record: HandoffAttemptRecord): Promise<void>;
}

export interface Store {
  /** Run `fn` atomically; transactions are serialized, so version checks and the audit chain can't race. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** The whole audit chain in order (append-only: there is no API to alter it). */
  auditRows(): Promise<AuditRow[]>;
  readonly sessions: SessionRepo;
  readonly handoffAttempts: HandoffAttemptRepo;
  /** Test hook: throw from inside the next audit append to prove fail-closed behaviour. */
  failNextAudit: boolean;
  close(): Promise<void>;
}

export function matchesFilter(d: StoredDraft, f: DraftFilter = {}): boolean {
  return (
    (f.userId === undefined || d.userId === f.userId) &&
    (f.contentHash === undefined || d.contentHash === f.contentHash) &&
    (f.handoffState === undefined || d.handoff.state === f.handoffState) &&
    (f.notState === undefined || d.state !== f.notState) &&
    (f.updatedSince === undefined || Date.parse(d.updatedAt) >= Date.parse(f.updatedSince))
  );
}
