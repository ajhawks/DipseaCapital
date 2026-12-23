import type { OrderFields } from '@silexx/shared';

/**
 * Boundary to Silexx (S1.4). The adapter only *classifies* what it observed;
 * the handoff service decides states. "uncertain" means the request may have
 * reached Silexx: it must never be reported as success or blindly retried.
 */

export interface AdapterCapabilities {
  /** Silexx deduplicates requests carrying the same idempotency key. */
  idempotency: boolean;
  /** Tickets can be looked up by idempotency key. */
  lookup: boolean;
  /** A looked-up ticket exposes its fields and status for comparison. */
  readBack: boolean;
}

export type PopulateResult =
  /**
   * Created. `identityInferred` means the ticket was found by matching fields
   * after an ambiguous send, not by an ID Silexx returned: it is never "verified".
   */
  | { kind: 'accepted'; ticketId: string; echoedKey?: string; identityInferred?: boolean }
  /** Definitely not created (e.g. validation rejection, connection refused before send). */
  | { kind: 'rejected'; reason: string }
  | { kind: 'uncertain'; reason: string };

export interface TicketSnapshot {
  ticketId: string;
  fields: OrderFields;
  /** Silexx's own status for the ticket. Anything other than a draft is a safety violation. */
  status: 'draft' | 'submitted' | 'working' | 'routed' | 'filled' | 'unknown';
  /**
   * The adapter's own comparison against exactly what it sent, when it can make
   * one (S5.2a). When present it replaces the generic OrderFields comparison.
   */
  fieldsMatch?: boolean;
  /** Names of the differing fields, for the audit log. Never values. */
  mismatchedFields?: string[];
  /** Found by matching fields, not by ID: may not be the ticket this app created. */
  identityInferred?: boolean;
}

/** What the caller knows about the attempt, so an adapter without idempotency keys can look it up. */
export interface LookupContext {
  /** The confirmed fields that were handed off. */
  fields: OrderFields;
  /** The ticket ID Silexx returned, when it returned one. */
  ticketId?: string;
}

export interface SilexxAdapter {
  readonly capabilities: AdapterCapabilities;
  populate(fields: OrderFields, idempotencyKey: string): Promise<PopulateResult>;
  lookup?(idempotencyKey: string, context?: LookupContext): Promise<TicketSnapshot | 'absent'>;
}
