import { useEffect, useState } from 'react';
import type {
  EditableFields,
  HandoffAvailability,
  ManualCheckResult,
  OrderDraft,
  OrderSide,
  OrderType,
  SilexxRequestPreview,
  TimeInForce,
} from '@silexx/shared';
import { fetchSilexxRequest } from '../../services/api.ts';
import { orderSentence } from '../../components/DraftCard.tsx';
import { WarningIcon } from '../../components/icons.tsx';

/**
 * Variant C ticket: the classic DraftCard's behaviour and copy, restyled as a
 * paper ticket on the right of the split screen. It adds a "heard" strip that
 * quotes the utterance this ticket came from, so the link back to the left pane
 * is visible on the ticket itself. All safety copy and test ids are unchanged.
 */

const money = (n: number | undefined) => (n !== undefined ? `$${n.toFixed(2)}` : '—');

const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  MARKET: 'Market',
  LIMIT: 'Limit',
  STOP: 'Stop (market)',
  STOP_LIMIT: 'Stop-limit',
};

type Tone = 'red' | 'amber' | 'blue' | 'green' | 'slate';

/** Same labels as the classic badge (R-VERIFY copy). Exported so the transcript log can echo the status. */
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
  if (d.state === 'confirmed' && availability?.enabled === false) return { label: 'Confirmed · handoff disabled', tone: 'slate' };
  return { label: 'Confirmed', tone: 'blue' };
}

export const TONE: Record<Tone, string> = {
  red: 'bg-red-50 text-red-800 ring-red-700/30',
  amber: 'bg-amber-50 text-amber-900 ring-amber-700/30',
  blue: 'bg-sky-50 text-sky-900 ring-sky-700/30',
  green: 'bg-emerald-50 text-emerald-900 ring-emerald-700/30',
  slate: 'bg-stone-100 text-stone-700 ring-stone-500/30',
};

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#fffdf8]';
const BUTTON = `rounded-full px-4 py-2 text-sm font-semibold transition ${FOCUS} disabled:cursor-not-allowed disabled:opacity-50`;
const PRIMARY = `${BUTTON} bg-[#0f5c5c] text-white hover:bg-[#0b4747] focus-visible:ring-[#0f5c5c]`;
const SECONDARY = `${BUTTON} bg-white text-[#4a2453] ring-1 ring-inset ring-[#cdb9d6] hover:bg-[#f6f0f9] focus-visible:ring-[#6d2e7a]`;
const INPUT =
  'mt-1 w-full rounded-lg border border-[#d9ccbb] bg-white px-2.5 py-1.5 text-sm text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#6d2e7a]';

const EDITABLE_HANDOFF = new Set(['none', 'failed_known']);

// ── edit form ─────────────────────────────────────────────────────────────────

function EditForm({ draft, onSave, onClose }: { draft: OrderDraft; onSave: (c: EditableFields) => void; onClose: () => void }) {
  const [side, setSide] = useState<OrderSide>(draft.side);
  const [quantity, setQuantity] = useState(String(draft.quantity));
  const [symbol, setSymbol] = useState(draft.symbol);
  const [orderType, setOrderType] = useState<OrderType>(draft.orderType);
  const [limit, setLimit] = useState(draft.limitPrice?.toString() ?? '');
  const [stop, setStop] = useState(draft.stopPrice?.toString() ?? '');
  const [tif, setTif] = useState<string>(draft.timeInForce ?? '');
  const [account, setAccount] = useState(draft.account ?? '');

  function submit(e: React.FormEvent) {
    e.preventDefault();
    // Only send what changed. An emptied field is sent as null, which the server clears.
    const changes: Record<string, unknown> = {};
    const num = (s: string) => (s.trim() === '' ? null : Number(s));
    if (side !== draft.side) changes['side'] = side;
    if (Number(quantity) !== draft.quantity) changes['quantity'] = Number(quantity);
    if (symbol.trim().toUpperCase() !== draft.symbol) changes['symbol'] = symbol;
    if (orderType !== draft.orderType) changes['orderType'] = orderType;
    if (num(limit) !== (draft.limitPrice ?? null)) changes['limitPrice'] = num(limit);
    if (num(stop) !== (draft.stopPrice ?? null)) changes['stopPrice'] = num(stop);
    if ((tif || null) !== (draft.timeInForce ?? null)) changes['timeInForce'] = tif || null;
    if ((account.trim() || null) !== (draft.account ?? null)) changes['account'] = account.trim() || null;
    if (Object.keys(changes).length === 0) return onClose();
    onSave(changes as EditableFields);
  }

  const field = (label: string, control: React.ReactNode) => (
    <label className="block text-xs font-semibold uppercase tracking-wide text-stone-600">
      {label}
      {control}
    </label>
  );

  return (
    <form onSubmit={submit} aria-label="Edit draft" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {field('Side', <select className={INPUT} value={side} onChange={(e) => setSide(e.target.value as OrderSide)}><option>BUY</option><option>SELL</option></select>)}
      {field('Quantity', <input className={INPUT} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />)}
      {field('Symbol', <input className={INPUT} value={symbol} onChange={(e) => setSymbol(e.target.value)} />)}
      {field(
        'Order type',
        <select className={INPUT} value={orderType} onChange={(e) => setOrderType(e.target.value as OrderType)}>
          {(Object.keys(ORDER_TYPE_LABEL) as OrderType[]).map((t) => (
            <option key={t} value={t}>{ORDER_TYPE_LABEL[t]}</option>
          ))}
        </select>,
      )}
      {field('Limit price', <input className={INPUT} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />)}
      {field('Stop price', <input className={INPUT} inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} />)}
      {field(
        'Time in force',
        <select className={INPUT} value={tif} onChange={(e) => setTif(e.target.value as TimeInForce | '')}>
          <option value="">Not set</option>
          <option>DAY</option><option>GTC</option><option>IOC</option><option>FOK</option>
        </select>,
      )}
      {field('Account', <input className={INPUT} value={account} onChange={(e) => setAccount(e.target.value)} />)}
      <div className="col-span-full flex gap-2">
        <button type="submit" className={PRIMARY}>Save changes</button>
        <button type="button" className={SECONDARY} onClick={onClose}>Discard</button>
      </div>
    </form>
  );
}

// ── dry run (S5.2a) ───────────────────────────────────────────────────────────

/** The exact Silexx request the server would send for a confirmed draft. Dry run sends nothing. */
function DryRunRequest({ draft }: { draft: OrderDraft }) {
  const [preview, setPreview] = useState<SilexxRequestPreview | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setPreview(null);
    setFailed(false);
    fetchSilexxRequest(draft)
      .then((p) => live && setPreview(p))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // Rebuild only when the draft itself changes.
  }, [draft.id, draft.version]);

  return (
    <section aria-label="Silexx dry run request" data-testid="dry-run-request" className="mt-4 rounded-xl border-2 border-dashed border-[#d9ccbb] bg-[#faf5ec] p-3">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-700">Dry run: request that would be sent (not sent)</h4>
      {failed && <p className="mt-1 text-sm text-red-800">Could not build the request preview.</p>}
      {preview?.refusal && <p className="mt-1 text-sm font-medium text-red-800">The adapter would refuse this draft: {preview.refusal}</p>}
      {preview?.body && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-white p-2 font-mono text-xs text-stone-800 ring-1 ring-[#e4d8c4]">
          {`${preview.method ?? 'POST'} ${preview.url ?? ''}\n${JSON.stringify(preview.body, null, 2)}`}
        </pre>
      )}
      {preview?.notes.map((n) => (
        <p key={n} className="mt-1 text-xs text-stone-600">{n}</p>
      ))}
    </section>
  );
}

// ── ticket ────────────────────────────────────────────────────────────────────

export interface TicketCardProps {
  draft: OrderDraft;
  /** Short tag shared with the utterance in the left pane, e.g. "#2". */
  tag: string | null;
  /** The words this ticket came from, or null if they are not in this session's log. */
  heard: string | null;
  selected: boolean;
  onSelect: () => void;
  busy: boolean;
  error: string | undefined;
  availability: HandoffAvailability | null;
  onEdit: (changes: EditableFields) => void;
  onAcknowledge: (codes: string[]) => void;
  onConfirm: () => void;
  onHandOff: () => void;
  onCancel: () => void;
  onReconcile: (result?: ManualCheckResult) => void;
}

export default function TicketCard(p: TicketCardProps) {
  const { draft: d } = p;
  const [editing, setEditing] = useState(false);
  const badge = badgeFor(d, p.availability);
  const errors = d.issues.filter((i) => i.severity === 'error');
  const warnings = d.issues.filter((i) => i.severity === 'warning');
  const unacked = warnings.filter((w) => !d.acknowledgedWarnings.includes(w.code));
  const canEdit = d.state !== 'cancelled' && EDITABLE_HANDOFF.has(d.handoff.state);
  const canConfirm = d.state === 'awaiting_confirmation' && errors.length === 0 && unacked.length === 0;
  const h = d.handoff.state;
  const titleId = `ticket-${d.id}-title`;

  return (
    <article
      id={`ticket-${d.id}`}
      aria-labelledby={titleId}
      data-testid="draft-card"
      // Clicking or tabbing into a ticket selects it, which highlights the words it came from.
      onClick={p.onSelect}
      onFocusCapture={p.onSelect}
      className={[
        'relative overflow-hidden rounded-2xl border bg-[#fffdf8] shadow-[0_1px_0_#e4d8c4,0_10px_30px_-18px_rgb(74_36_83/0.45)] transition animate-fade-up motion-reduce:animate-none',
        p.selected ? 'border-[#6d2e7a] ring-2 ring-[#6d2e7a]/30' : 'border-[#e4d8c4]',
      ].join(' ')}
    >
      {/* Left edge: gold when selected, matching the highlighted words on the left. */}
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${p.selected ? 'bg-[#f2c94c]' : 'bg-[#e9dcc7]'}`} />

      {/* "Heard" strip: the utterance this ticket was made from. */}
      <div className={`flex items-start gap-3 border-b border-dashed px-6 py-2.5 pl-7 text-sm ${p.selected ? 'border-[#e8cf7a] bg-[#fff6d6]' : 'border-[#e9dcc7] bg-[#fbf6ee]'}`}>
        {p.tag && (
          <span className="mt-px shrink-0 rounded-full bg-[#4a2453] px-2 py-0.5 font-mono text-xs font-bold text-white">{p.tag}</span>
        )}
        <p className="min-w-0 text-stone-700">
          {p.heard !== null ? (
            <>
              <span className="text-xs font-semibold uppercase tracking-wide text-stone-600">Heard </span>
              <q className="italic text-stone-900">{p.heard}</q>
            </>
          ) : (
            <span className="text-xs font-semibold uppercase tracking-wide text-stone-600">From an earlier session (words not kept)</span>
          )}
        </p>
      </div>

      <div className="px-6 pb-5 pl-7 pt-4">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <h3 id={titleId} className="max-w-[46ch] text-lg font-semibold leading-snug text-[#2d1838]">
            {orderSentence(d)}
          </h3>
          <span data-testid="draft-badge" className={`rounded-full px-3 py-1 text-xs font-bold ring-1 ring-inset ${TONE[badge.tone]}`}>
            {badge.label}
          </span>
        </header>

        <p className="mt-1 text-xs font-semibold text-amber-800">
          Draft only. Nothing is submitted or executed by this app; you submit in Silexx.
        </p>

        {/* Status changes are announced to screen readers. */}
        <div aria-live="polite" className="mt-3 space-y-2">
          {d.handoff.message && (
            <p
              role={h === 'mismatch' || h === 'safety_violation' ? 'alert' : undefined}
              className={[
                'rounded-xl px-3 py-2 text-sm',
                h === 'populated_verified'
                  ? 'bg-emerald-50 text-emerald-900'
                  : h === 'mismatch' || h === 'safety_violation' || h === 'failed_known'
                    ? 'bg-red-50 font-semibold text-red-800'
                    : 'bg-amber-50 text-amber-900',
              ].join(' ')}
            >
              {d.handoff.message}
              {d.handoff.silexxTicketId && <span className="ml-1 font-mono text-xs">(ticket {d.handoff.silexxTicketId})</span>}
            </p>
          )}
          {d.state === 'confirmed' && h === 'none' && p.availability?.enabled === false && (
            <p className="rounded-xl bg-stone-100 px-3 py-2 text-sm text-stone-700">{p.availability.reason}</p>
          )}
          {p.error && (
            <p role="alert" className="rounded-xl bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
              {p.error}
            </p>
          )}
        </div>

        {!editing && (
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm lg:grid-cols-4">
            {[
              ['Side', d.side],
              ['Quantity', d.quantity.toLocaleString()],
              ['Symbol', d.symbol],
              ['Type', ORDER_TYPE_LABEL[d.orderType]],
              ...(d.limitPrice !== undefined ? [['Limit', money(d.limitPrice)]] : []),
              ...(d.stopPrice !== undefined ? [['Stop', money(d.stopPrice)]] : []),
              ['Time in force', d.timeInForce ?? 'Not set'],
              ['Account', d.account ?? 'Not set'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl bg-[#f6efe3] px-3 py-2">
                <dt className="text-[11px] font-semibold uppercase tracking-wider text-stone-600">{k}</dt>
                <dd className="font-bold tabular-nums text-stone-900">{v}</dd>
              </div>
            ))}
          </dl>
        )}

        {editing && (
          <div className="mt-4">
            <EditForm
              draft={d}
              onClose={() => setEditing(false)}
              onSave={(c) => {
                setEditing(false);
                p.onEdit(c);
              }}
            />
          </div>
        )}

        {d.state === 'confirmed' && h === 'none' && p.availability?.silexxMode === 'dry_run' && <DryRunRequest draft={d} />}

        {errors.length > 0 && (
          <ul aria-label="Blocking errors" className="mt-4 space-y-1">
            {errors.map((e) => (
              <li key={e.code + (e.field ?? '')} className="flex gap-2 rounded-xl border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
                <span className="font-bold">Blocked:</span> {e.message}
              </li>
            ))}
          </ul>
        )}

        {warnings.length > 0 && d.state !== 'confirmed' && (
          <fieldset className="mt-4 space-y-1">
            <legend className="text-xs font-semibold uppercase tracking-wide text-amber-900">Warnings: acknowledge each to continue</legend>
            {warnings.map((w) => {
              const acked = d.acknowledgedWarnings.includes(w.code);
              return (
                <label key={w.code} className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[#6d2e7a] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6d2e7a]"
                    checked={acked}
                    disabled={acked || p.busy || d.state !== 'awaiting_confirmation'}
                    onChange={() => p.onAcknowledge([w.code])}
                  />
                  <WarningIcon className="h-4 w-4 shrink-0 text-amber-700" />
                  <span>{w.message}</span>
                </label>
              );
            })}
          </fieldset>
        )}

        <div className="mt-5 flex flex-wrap gap-2">
          {/* In the tab order, never auto-focused, and never triggered by Enter in a text field. */}
          {(d.state === 'awaiting_confirmation' || d.state === 'draft') && (
            <button type="button" className={PRIMARY} disabled={!canConfirm || p.busy || editing} onClick={p.onConfirm}>
              Confirm and send draft to Silexx
            </button>
          )}
          {d.state === 'confirmed' && h === 'failed_known' && (
            <button type="button" className={PRIMARY} disabled={p.busy} onClick={p.onHandOff}>
              Try handoff again
            </button>
          )}
          {d.state === 'confirmed' && h === 'none' && p.availability?.enabled !== false && (
            <button type="button" className={PRIMARY} disabled={p.busy} onClick={p.onHandOff}>
              Send draft to Silexx
            </button>
          )}
          {(h === 'uncertain' || h === 'populated_unverified') && (
            <div role="group" aria-label="Record what you found in Silexx" className="flex flex-wrap gap-2">
              {h === 'uncertain' && (
                <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => p.onReconcile()}>
                  Look it up in Silexx
                </button>
              )}
              <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => p.onReconcile('present_correct')}>
                Checked: present and correct
              </button>
              <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => p.onReconcile('absent')}>
                Checked: not in Silexx
              </button>
              <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => p.onReconcile('wrong')}>
                Checked: ticket is wrong
              </button>
            </div>
          )}
          {canEdit && !editing && (
            <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {d.state !== 'cancelled' && h !== 'in_progress' && (
            <button type="button" className={SECONDARY} disabled={p.busy} onClick={p.onCancel}>
              {h === 'none' || h === 'failed_known' ? 'Cancel draft' : 'Dismiss (does not change Silexx)'}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
