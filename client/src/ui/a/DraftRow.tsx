import { useEffect, useRef, useState } from 'react';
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
import { BTN_ACTION, BTN_CONFIRM, BTN_GHOST, INPUT, KBD, LABEL } from './styles.ts';

// ── helpers (badge copy is identical to the classic card: R-VERIFY table) ─────

const money = (n: number | undefined) => (n !== undefined ? n.toFixed(2) : '—');

const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  MARKET: 'Market',
  LIMIT: 'Limit',
  STOP: 'Stop (market)',
  STOP_LIMIT: 'Stop-limit',
};

const ORDER_TYPE_SHORT: Record<OrderType, string> = { MARKET: 'MKT', LIMIT: 'LMT', STOP: 'STP', STOP_LIMIT: 'STP LMT' };

type Tone = 'red' | 'amber' | 'blue' | 'green' | 'slate';

function badgeFor(d: OrderDraft, availability: HandoffAvailability | null): { label: string; tone: Tone } {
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

const TONE: Record<Tone, string> = {
  red: 'bg-red-500/15 text-red-300 ring-red-500/50',
  amber: 'bg-amber-400/10 text-amber-300 ring-amber-400/50',
  blue: 'bg-sky-400/10 text-sky-300 ring-sky-400/50',
  green: 'bg-emerald-400/10 text-emerald-300 ring-emerald-400/50',
  slate: 'bg-slate-700/60 text-slate-200 ring-slate-500/60',
};

const DOT: Record<Tone, string> = {
  red: 'bg-red-400',
  amber: 'bg-amber-400',
  blue: 'bg-sky-400',
  green: 'bg-emerald-400',
  slate: 'bg-slate-400',
};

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
  const firstRef = useRef<HTMLSelectElement>(null);

  // Opening the editor moves focus into it (never onto Confirm).
  useEffect(() => firstRef.current?.focus(), []);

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
    <label className={LABEL}>
      {label}
      {control}
    </label>
  );

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
      aria-label="Edit draft"
      className="grid grid-cols-2 gap-2 rounded border border-sky-500/40 bg-slate-950/60 p-2.5 sm:grid-cols-4 xl:grid-cols-8"
    >
      {field(
        'Side',
        <select ref={firstRef} className={INPUT} value={side} onChange={(e) => setSide(e.target.value as OrderSide)}>
          <option>BUY</option>
          <option>SELL</option>
        </select>,
      )}
      {field('Quantity', <input className={INPUT} inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />)}
      {field('Symbol', <input className={INPUT} value={symbol} onChange={(e) => setSymbol(e.target.value)} />)}
      {field(
        'Order type',
        <select className={INPUT} value={orderType} onChange={(e) => setOrderType(e.target.value as OrderType)}>
          {(Object.keys(ORDER_TYPE_LABEL) as OrderType[]).map((t) => (
            <option key={t} value={t}>
              {ORDER_TYPE_LABEL[t]}
            </option>
          ))}
        </select>,
      )}
      {field('Limit price', <input className={INPUT} inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />)}
      {field('Stop price', <input className={INPUT} inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} />)}
      {field(
        'Time in force',
        <select className={INPUT} value={tif} onChange={(e) => setTif(e.target.value as TimeInForce | '')}>
          <option value="">Not set</option>
          <option>DAY</option>
          <option>GTC</option>
          <option>IOC</option>
          <option>FOK</option>
        </select>,
      )}
      {field('Account', <input className={INPUT} value={account} onChange={(e) => setAccount(e.target.value)} />)}
      <div className="col-span-full flex items-center gap-2">
        <button type="submit" className={BTN_ACTION}>
          Save changes
        </button>
        <button type="button" className={BTN_GHOST} onClick={onClose}>
          Discard <kbd aria-hidden="true" className={KBD}>Esc</kbd>
        </button>
        <span className="text-[11px] text-slate-400">Saving returns the draft to Awaiting confirmation.</span>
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
    <section aria-label="Silexx dry run request" data-testid="dry-run-request" className="mt-2 rounded border border-dashed border-sky-500/50 bg-slate-950 p-2">
      <h4 className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.12em] text-sky-300">
        <span aria-hidden="true" className="rounded bg-sky-400/15 px-1 py-px text-sky-300 ring-1 ring-inset ring-sky-400/50">
          DRY RUN
        </span>
        Dry run: request that would be sent (not sent)
      </h4>
      {failed && <p className="mt-1 text-xs text-red-300">Could not build the request preview.</p>}
      {preview?.refusal && <p className="mt-1 text-xs font-medium text-red-300">The adapter would refuse this draft: {preview.refusal}</p>}
      {preview?.body && (
        <pre className="mt-1.5 max-h-96 overflow-auto rounded bg-black/60 p-2 font-mono text-[11px] leading-snug text-emerald-200 ring-1 ring-slate-700">
          {`${preview.method ?? 'POST'} ${preview.url ?? ''}\n${JSON.stringify(preview.body, null, 2)}`}
        </pre>
      )}
      {preview?.notes.map((n) => (
        <p key={n} className="mt-1 text-[11px] text-slate-300">
          {n}
        </p>
      ))}
    </section>
  );
}

// ── row ───────────────────────────────────────────────────────────────────────

export interface DraftRowProps {
  draft: OrderDraft;
  index: number;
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

/** One draft on the blotter: a compact ticket strip, the readback sentence, state, and actions. */
export default function DraftRow(p: DraftRowProps) {
  const { draft: d } = p;
  const [editing, setEditing] = useState(false);
  const badge = badgeFor(d, p.availability);
  const errors = d.issues.filter((i) => i.severity === 'error');
  const warnings = d.issues.filter((i) => i.severity === 'warning');
  const unacked = warnings.filter((w) => !d.acknowledgedWarnings.includes(w.code));
  const canEdit = d.state !== 'cancelled' && EDITABLE_HANDOFF.has(d.handoff.state);
  const canConfirm = d.state === 'awaiting_confirmation' && errors.length === 0 && unacked.length === 0;
  const h = d.handoff.state;
  const titleId = `a-draft-${d.id}-title`;
  const buy = d.side === 'BUY';
  const critical = h === 'mismatch' || h === 'safety_violation';

  const cells: [string, string, string | undefined][] = [
    ['Qty', d.quantity.toLocaleString(), 'text-slate-50'],
    ['Symbol', d.symbol, 'text-slate-50'],
    ['Type', ORDER_TYPE_SHORT[d.orderType], undefined],
    ['Limit', d.limitPrice !== undefined ? money(d.limitPrice) : '—', d.limitPrice !== undefined ? 'text-slate-50' : 'text-slate-500'],
    ['Stop', d.stopPrice !== undefined ? money(d.stopPrice) : '—', d.stopPrice !== undefined ? 'text-slate-50' : 'text-slate-500'],
    ['TIF', d.timeInForce ?? 'Not set', d.timeInForce ? undefined : 'text-amber-300'],
    ['Acct', d.account ?? 'Not set', d.account ? undefined : 'text-amber-300'],
  ];

  return (
    <article
      aria-labelledby={titleId}
      data-testid="draft-card"
      data-a-row=""
      tabIndex={-1}
      onKeyDown={(e) => {
        // `E` on a focused row opens its editor. There is deliberately no key for Confirm.
        if (e.target === e.currentTarget && e.key.toLowerCase() === 'e' && !e.metaKey && !e.ctrlKey && !e.altKey && canEdit && !p.busy) {
          e.preventDefault();
          setEditing(true);
        }
      }}
      className={[
        'relative rounded-sm border border-l-[3px] bg-slate-900 px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-400',
        critical ? 'border-red-500/70 border-l-red-500' : 'border-slate-700/80',
        !critical && (buy ? 'border-l-emerald-400' : 'border-l-red-500'),
      ].join(' ')}
    >
      {/* Ticket strip */}
      <div className="flex items-stretch gap-3">
        <div className="flex w-12 shrink-0 flex-col items-start justify-center">
          <span className="font-mono text-[10px] text-slate-400">#{String(p.index + 1).padStart(2, '0')}</span>
          <span
            className={[
              'mt-0.5 rounded-sm px-1.5 py-px font-mono text-xs font-bold tracking-wider',
              buy ? 'bg-emerald-400/15 text-emerald-300 ring-1 ring-inset ring-emerald-400/50' : 'bg-red-500/15 text-red-300 ring-1 ring-inset ring-red-500/50',
            ].join(' ')}
          >
            {d.side}
          </span>
        </div>
        {!editing && (
          <dl className="grid flex-1 grid-cols-4 gap-x-3 gap-y-1 sm:grid-cols-7">
            {cells.map(([k, v, cls]) => (
              <div key={k} className="min-w-0">
                <dt className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">{k}</dt>
                <dd className={`truncate font-mono text-sm font-semibold tabular-nums ${cls ?? 'text-slate-200'}`}>{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {editing && <div className="flex-1 self-center text-[11px] font-semibold uppercase tracking-[0.12em] text-sky-300">Editing draft</div>}
        <div className="flex w-60 shrink-0 flex-col items-end justify-between gap-1">
          <span data-testid="draft-badge" className={`inline-flex items-center gap-1.5 rounded-sm px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${TONE[badge.tone]}`}>
            {badge.label}
          </span>
          <span aria-hidden="true" className="flex items-center gap-1 font-mono text-[10px] text-slate-400">
            <span className={`h-1.5 w-1.5 rounded-full ${DOT[badge.tone]}`} />v{d.version}
          </span>
        </div>
      </div>

      {/* Readback: the plain-English restatement of exactly what will be handed off. */}
      <h3 id={titleId} className="mt-2 border-t border-slate-800 pt-2 text-sm font-medium text-slate-100">
        {orderSentence(d)}
      </h3>
      <p className="mt-0.5 text-[11px] font-medium text-amber-300">Draft only. Nothing is submitted or executed by this app; you submit in Silexx.</p>

      {/* Status changes are announced to screen readers. */}
      <div aria-live="polite" className="mt-2 space-y-1.5 empty:hidden">
        {d.handoff.message && (
          <p
            role={critical ? 'alert' : undefined}
            className={[
              'rounded-sm border-l-2 px-2 py-1.5 text-xs',
              h === 'populated_verified'
                ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200'
                : critical || h === 'failed_known'
                  ? 'border-red-500 bg-red-500/15 font-semibold text-red-200'
                  : 'border-amber-400 bg-amber-400/10 text-amber-200',
            ].join(' ')}
          >
            {d.handoff.message}
            {d.handoff.silexxTicketId && <span className="ml-1 font-mono text-[11px]">(ticket {d.handoff.silexxTicketId})</span>}
          </p>
        )}
        {d.state === 'confirmed' && h === 'none' && p.availability?.enabled === false && (
          <p className="rounded-sm border-l-2 border-slate-500 bg-slate-800 px-2 py-1.5 text-xs text-slate-200">{p.availability.reason}</p>
        )}
        {p.error && (
          <p role="alert" className="rounded-sm border-l-2 border-red-500 bg-red-500/15 px-2 py-1.5 text-xs font-medium text-red-200">
            {p.error}
          </p>
        )}
      </div>

      {editing && (
        <div className="mt-2">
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
        <ul aria-label="Blocking errors" className="mt-2 space-y-1">
          {errors.map((e) => (
            <li key={e.code + (e.field ?? '')} className="flex gap-2 rounded-sm border border-red-500/60 bg-red-500/10 px-2 py-1.5 text-xs text-red-200">
              <span className="font-bold text-red-300">Blocked:</span> {e.message}
            </li>
          ))}
        </ul>
      )}

      {warnings.length > 0 && d.state !== 'confirmed' && (
        <fieldset className="mt-2 space-y-1">
          <legend className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-300">Warnings: acknowledge each to continue</legend>
          {warnings.map((w) => {
            const acked = d.acknowledgedWarnings.includes(w.code);
            return (
              <label
                key={w.code}
                className={[
                  'flex cursor-pointer items-start gap-2 rounded-sm border px-2 py-1.5 text-xs focus-within:ring-2 focus-within:ring-sky-400',
                  acked ? 'border-slate-700 bg-slate-800/60 text-slate-300' : 'border-amber-400/60 bg-amber-400/10 text-amber-100',
                ].join(' ')}
              >
                <input
                  type="checkbox"
                  className="mt-0.5 accent-amber-400 focus:outline-none"
                  checked={acked}
                  disabled={acked || p.busy || d.state !== 'awaiting_confirmation'}
                  onChange={() => p.onAcknowledge([w.code])}
                />
                <WarningIcon className={`h-3.5 w-3.5 shrink-0 ${acked ? 'text-slate-400' : 'text-amber-400'}`} />
                <span>{w.message}</span>
                {acked && <span className="ml-auto shrink-0 font-mono text-[10px] uppercase text-slate-400">ack</span>}
              </label>
            );
          })}
        </fieldset>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {/* In the tab order, never auto-focused, never bound to a shortcut, and never triggered by Enter in a text field. */}
        {(d.state === 'awaiting_confirmation' || d.state === 'draft') && (
          <button type="button" className={BTN_CONFIRM[d.side]} disabled={!canConfirm || p.busy || editing} onClick={p.onConfirm}>
            Confirm and send draft to Silexx
          </button>
        )}
        {d.state === 'confirmed' && h === 'failed_known' && (
          <button type="button" className={BTN_ACTION} disabled={p.busy} onClick={p.onHandOff}>
            Try handoff again
          </button>
        )}
        {d.state === 'confirmed' && h === 'none' && p.availability?.enabled !== false && (
          <button type="button" className={BTN_ACTION} disabled={p.busy} onClick={p.onHandOff}>
            Send draft to Silexx
          </button>
        )}
        {(h === 'uncertain' || h === 'populated_unverified') && (
          <div role="group" aria-label="Record what you found in Silexx" className="flex flex-wrap gap-1.5">
            {h === 'uncertain' && (
              <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={() => p.onReconcile()}>
                Look it up in Silexx
              </button>
            )}
            <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={() => p.onReconcile('present_correct')}>
              Checked: present and correct
            </button>
            <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={() => p.onReconcile('absent')}>
              Checked: not in Silexx
            </button>
            <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={() => p.onReconcile('wrong')}>
              Checked: ticket is wrong
            </button>
          </div>
        )}
        <span className="flex-1" />
        {canEdit && !editing && (
          <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        {d.state !== 'cancelled' && h !== 'in_progress' && (
          <button type="button" className={BTN_GHOST} disabled={p.busy} onClick={p.onCancel}>
            {h === 'none' || h === 'failed_known' ? 'Cancel draft' : 'Dismiss (does not change Silexx)'}
          </button>
        )}
        {p.busy && (
          <span aria-hidden="true" className="font-mono text-[10px] uppercase tracking-wider text-sky-300">
            working…
          </span>
        )}
      </div>
      {!canConfirm && d.state === 'awaiting_confirmation' && unacked.length > 0 && (
        <p className="mt-1 text-[11px] text-amber-300">Acknowledge {unacked.length === 1 ? 'the warning' : `all ${unacked.length} warnings`} above to enable Confirm.</p>
      )}
    </article>
  );
}
