import type { HandoffAvailability, OrderDraft, OrderType } from '@silexx/shared';

/**
 * Pure helpers for the trader workspace: the readback sentence, the R-VERIFY
 * badge (copy is word-for-word from DESIGN_DOC R-VERIFY; do not reword), and
 * the four-step lifecycle drawn on each ticket.
 */

export const money = (n: number | undefined) => (n !== undefined ? `$${n.toFixed(2)}` : '—');

export const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  MARKET: 'Market',
  LIMIT: 'Limit',
  STOP: 'Stop (market)',
  STOP_LIMIT: 'Stop-limit',
};

/** Plain-English restatement: the on-screen readback of exactly what will be handed off. */
export function orderSentence(d: OrderDraft): string {
  const action = d.side === 'BUY' ? 'buy' : 'sell';
  const unit = d.quantity === 1 ? 'share' : 'shares';
  const price =
    d.orderType === 'MARKET'
      ? 'at the market'
      : d.orderType === 'LIMIT'
        ? `with a limit of ${money(d.limitPrice)}`
        : d.orderType === 'STOP'
          ? `with a stop of ${money(d.stopPrice)} (stop-market)`
          : `with a stop of ${money(d.stopPrice)} and a limit of ${money(d.limitPrice)}`;
  const tif = d.timeInForce ? `, ${d.timeInForce}` : '';
  return `Draft order to ${action} ${d.quantity.toLocaleString()} ${unit} of ${d.symbol} ${price}${tif}.`;
}

export type Tone = 'red' | 'amber' | 'blue' | 'green' | 'neutral';

export function badgeFor(d: OrderDraft, availability: HandoffAvailability | null): { label: string; tone: Tone } {
  switch (d.handoff.state) {
    case 'in_progress':
      return { label: 'Handoff in progress', tone: 'blue' };
    case 'populated_verified':
      return { label: 'Populated, verified', tone: 'green' };
    case 'populated_unverified':
      return { label: 'Populated, unverified: check Silexx', tone: 'amber' };
    case 'failed_known':
      return { label: 'Handoff failed', tone: 'red' };
    case 'uncertain':
      return { label: 'Outcome uncertain: check Silexx', tone: 'amber' };
    case 'mismatch':
      return { label: 'Mismatch: do not submit', tone: 'red' };
    case 'safety_violation':
      return { label: 'Safety stop', tone: 'red' };
    case 'none':
      break;
  }
  if (d.state === 'draft') return { label: 'Fix required', tone: 'red' };
  if (d.state === 'awaiting_confirmation') return { label: 'Awaiting confirmation', tone: 'amber' };
  if (d.state === 'confirmed' && availability?.enabled === false) return { label: 'Confirmed · handoff disabled', tone: 'neutral' };
  return { label: 'Confirmed', tone: 'blue' };
}

/** Badge pill colours; the ticket's left edge uses the matching ACCENT_BAR. */
export const BADGE: Record<Tone, string> = {
  red: 'bg-red-50 text-red-800 ring-red-200',
  amber: 'bg-amber-50 text-amber-900 ring-amber-200',
  blue: 'bg-indigo-50 text-indigo-800 ring-indigo-200',
  green: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
  neutral: 'bg-stone-100 text-stone-700 ring-stone-200',
};

export const ACCENT_BAR: Record<Tone, string> = {
  red: 'bg-red-500',
  amber: 'bg-amber-400',
  blue: 'bg-indigo-500',
  green: 'bg-emerald-500',
  neutral: 'bg-stone-300',
};

// ── lifecycle stepper ─────────────────────────────────────────────────────────

export type StepStatus = 'done' | 'current' | 'todo' | 'attention' | 'blocked' | 'off';

export interface Step {
  label: string;
  status: StepStatus;
  /** Short screen-reader explanation of the status. */
  note: string;
}

/** drafted → reviewed → confirmed → in Silexx, derived only from server state. */
export function stepsFor(d: OrderDraft, availability: HandoffAvailability | null): Step[] {
  const errors = d.issues.filter((i) => i.severity === 'error');
  const unacked = d.issues.filter((i) => i.severity === 'warning' && !d.acknowledgedWarnings.includes(i.code));
  const confirmed = d.state === 'confirmed';
  const reviewed = confirmed || (d.state === 'awaiting_confirmation' && errors.length === 0 && unacked.length === 0);
  const h = d.handoff.state;

  const reviewStep: Step = reviewed
    ? { label: 'Reviewed', status: 'done', note: 'done' }
    : errors.length > 0 || d.state === 'draft'
      ? { label: 'Reviewed', status: 'blocked', note: 'fix required' }
      : { label: 'Reviewed', status: 'current', note: unacked.length > 0 ? 'acknowledge the warnings' : 'in review' };

  const confirmStep: Step = confirmed
    ? { label: 'Confirmed', status: 'done', note: 'done' }
    : reviewed
      ? { label: 'Confirmed', status: 'current', note: 'waiting for you to confirm' }
      : { label: 'Confirmed', status: 'todo', note: 'not yet' };

  let silexx: Step;
  if (h === 'populated_verified') silexx = { label: 'In Silexx', status: 'done', note: 'populated and verified, not submitted' };
  else if (h === 'in_progress') silexx = { label: 'In Silexx', status: 'current', note: 'handoff in progress' };
  else if (h === 'populated_unverified' || h === 'uncertain') silexx = { label: 'In Silexx', status: 'attention', note: 'check Silexx' };
  else if (h === 'mismatch' || h === 'safety_violation' || h === 'failed_known') silexx = { label: 'In Silexx', status: 'blocked', note: 'problem' };
  else if (confirmed && availability?.enabled === false) silexx = { label: 'In Silexx', status: 'off', note: 'handoff unavailable' };
  else if (confirmed) silexx = { label: 'In Silexx', status: 'current', note: 'ready to send' };
  else silexx = { label: 'In Silexx', status: 'todo', note: 'not yet' };

  return [{ label: 'Drafted', status: 'done', note: 'done' }, reviewStep, confirmStep, silexx];
}
