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
import { WarningIcon } from '../../components/icons.tsx';
import { ACCENT_BAR, BADGE, badgeFor, money, ORDER_TYPE_LABEL, orderSentence, stepsFor } from './lifecycle.ts';
import Stepper from './Stepper.tsx';

/**
 * One ticket on the right of the split screen (S3.8 final): a calm white card
 * whose left edge matches its R-VERIFY badge, with the readback sentence,
 * the four-step lifecycle, and a "Heard" strip that quotes the words it came
 * from. When selected, the card and those words are both marked in indigo.
 */

// ── styles ────────────────────────────────────────────────────────────────────

const BTN =
  'inline-flex items-center justify-center rounded-full px-4 py-2 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-500 disabled:shadow-none disabled:ring-0';
const PRIMARY = `${BTN} bg-indigo-600 text-white shadow-sm hover:bg-indigo-700 focus-visible:ring-indigo-500`;
const SECONDARY = `${BTN} bg-white text-stone-700 ring-1 ring-inset ring-stone-300 hover:bg-stone-50 focus-visible:ring-indigo-500`;
const QUIET = `${BTN} text-stone-600 hover:bg-stone-100 hover:text-stone-900 focus-visible:ring-indigo-500`;
const INPUT =
  'mt-1 w-full min-w-0 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm text-stone-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/40';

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
    <label className="block min-w-0 text-xs font-medium text-stone-600">
      {label}
      {control}
    </label>
  );

  return (
    <form onSubmit={submit} aria-label="Edit draft" className="rounded-xl bg-white p-4 ring-1 ring-stone-200">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 sm:grid-cols-4">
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
      </div>
      <p className="mt-3 text-sm text-stone-600">Saving creates a new version. You will review and confirm it again.</p>
      <div className="mt-3 flex flex-wrap gap-2">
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
    <section aria-label="Silexx dry run request" data-testid="dry-run-request" className="rounded-xl border-2 border-dashed border-stone-300 bg-white p-4">
      <div className="flex items-center gap-2">
        <span className="rounded-full bg-stone-200 px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-stone-700">Preview</span>
        <h4 className="text-sm font-semibold text-stone-800">Dry run: request that would be sent (not sent)</h4>
      </div>
      {failed && <p className="mt-2 text-sm text-red-800">Could not build the request preview.</p>}
      {preview?.refusal && <p className="mt-2 text-sm font-medium text-red-800">The adapter would refuse this draft: {preview.refusal}</p>}
      {preview?.body && (
        <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-stone-50 p-3 font-mono text-xs leading-relaxed text-stone-800 ring-1 ring-stone-200">
          {`${preview.method ?? 'POST'} ${preview.url ?? ''}\n${JSON.stringify(preview.body, null, 2)}`}
        </pre>
      )}
      {preview?.notes.map((n) => (
        <p key={n} className="mt-2 text-sm text-stone-600">{n}</p>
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

function Fact({ k, v }: { k: string; v: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-stone-500">{k}</dt>
      <dd className="break-words text-sm font-semibold tabular-nums text-stone-900">{v}</dd>
    </div>
  );
}

export default function TicketCard(p: TicketCardProps) {
  const { draft: d } = p;
  const [editing, setEditing] = useState(false);
  const badge = badgeFor(d, p.availability);
  const steps = stepsFor(d, p.availability);
  const errors = d.issues.filter((i) => i.severity === 'error');
  const warnings = d.issues.filter((i) => i.severity === 'warning');
  const unacked = warnings.filter((w) => !d.acknowledgedWarnings.includes(w.code));
  const canEdit = d.state !== 'cancelled' && EDITABLE_HANDOFF.has(d.handoff.state);
  const canConfirm = d.state === 'awaiting_confirmation' && errors.length === 0 && unacked.length === 0;
  const h = d.handoff.state;
  const titleId = `ticket-${d.id}-title`;
  const severe = h === 'mismatch' || h === 'safety_violation' || h === 'failed_known';

  return (
    <article
      id={`ticket-${d.id}`}
      aria-labelledby={titleId}
      data-testid="draft-card"
      // Clicking or tabbing into a ticket selects it, which highlights the words it came from.
      onClick={p.onSelect}
      onFocusCapture={p.onSelect}
      className={[
        'relative scroll-my-3 overflow-hidden rounded-2xl bg-white transition animate-fade-up motion-reduce:animate-none',
        p.selected
          ? 'shadow-[0_1px_2px_rgb(28_25_23/0.05),0_16px_40px_-16px_rgb(79_70_229/0.35)] ring-2 ring-indigo-500'
          : 'shadow-[0_1px_2px_rgb(28_25_23/0.05),0_12px_32px_-12px_rgb(28_25_23/0.12)] ring-1 ring-stone-200/80',
      ].join(' ')}
    >
      {/* Left edge: the same colour as the R-VERIFY badge. */}
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1.5 ${ACCENT_BAR[badge.tone]}`} />

      {/* "Heard" strip: the words this ticket was made from, tinted when it is the selected pair. */}
      <div className={`flex items-start gap-2.5 border-b py-1.5 pl-6 pr-5 text-sm ${p.selected ? 'border-indigo-100 bg-indigo-50' : 'border-stone-100 bg-stone-50/70'}`}>
        {p.tag && (
          <span
            className={`mt-px shrink-0 rounded-full px-2.5 py-0.5 font-mono text-xs font-bold ${p.selected ? 'bg-indigo-600 text-white' : 'bg-white text-indigo-700 ring-1 ring-inset ring-indigo-200'}`}
          >
            {p.tag}
          </span>
        )}
        <p className="min-w-0 break-words text-stone-600">
          {p.heard !== null ? (
            <>
              <span className="font-medium text-stone-500">Heard </span>
              <q className="italic text-stone-900">{p.heard}</q>
            </>
          ) : (
            <span className="font-medium text-stone-500">From an earlier session (words not kept)</span>
          )}
        </p>
      </div>

      <div className="pb-4 pl-6 pr-5 pt-3.5">
        {/* Top row: what at a glance, and the R-VERIFY state. */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`rounded-md px-2 py-0.5 text-xs font-bold tracking-wide ring-1 ring-inset ${d.side === 'BUY' ? 'bg-sky-50 text-sky-800 ring-sky-200' : 'bg-rose-50 text-rose-800 ring-rose-200'}`}
            >
              {d.side}
            </span>
            <span className="min-w-0 break-all text-lg font-bold tracking-tight text-stone-900">{d.symbol}</span>
          </div>
          <span data-testid="draft-badge" className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${BADGE[badge.tone]}`}>
            {badge.label}
          </span>
        </div>

        {/* Readback: the one sentence the trader must read. */}
        <h3 id={titleId} className="mt-2.5 break-words text-lg font-semibold leading-snug tracking-tight text-stone-900 xl:text-xl">
          {orderSentence(d)}
        </h3>
        <p className="mt-1 text-xs font-medium text-stone-600">
          Draft only. Nothing is submitted or executed by this app; you submit in Silexx.
        </p>

        <div className="mt-3.5">
          <Stepper steps={steps} />
        </div>
      </div>

      <div className="flex flex-col gap-3 border-t border-stone-100 bg-stone-50/60 py-3.5 pl-6 pr-5">
        {/* Status changes are announced to screen readers. */}
        <div aria-live="polite" className="flex flex-col gap-2 empty:hidden">
          {d.handoff.message && (
            <p
              role={h === 'mismatch' || h === 'safety_violation' ? 'alert' : undefined}
              className={[
                'rounded-xl px-3.5 py-2 text-sm leading-relaxed ring-1 ring-inset',
                h === 'populated_verified'
                  ? 'bg-emerald-50 text-emerald-900 ring-emerald-200'
                  : severe
                    ? 'bg-red-50 font-semibold text-red-900 ring-red-200'
                    : 'bg-amber-50 text-amber-950 ring-amber-200',
              ].join(' ')}
            >
              {d.handoff.message}
              {d.handoff.silexxTicketId && <span className="ml-1 font-mono text-xs">(ticket {d.handoff.silexxTicketId})</span>}
            </p>
          )}
          {d.state === 'confirmed' && h === 'none' && p.availability?.enabled === false && (
            <p className="rounded-xl bg-stone-100 px-3.5 py-2 text-sm text-stone-700">{p.availability.reason}</p>
          )}
          {p.error && (
            <p role="alert" className="rounded-xl bg-red-50 px-3.5 py-2 text-sm font-medium text-red-900 ring-1 ring-inset ring-red-200">
              {p.error}
            </p>
          )}
        </div>

        {!editing && (
          <dl className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-x-4 gap-y-2">
            <Fact k="Side" v={d.side} />
            <Fact k="Quantity" v={d.quantity.toLocaleString()} />
            <Fact k="Symbol" v={d.symbol} />
            <Fact k="Type" v={ORDER_TYPE_LABEL[d.orderType]} />
            {d.limitPrice !== undefined && <Fact k="Limit" v={money(d.limitPrice)} />}
            {d.stopPrice !== undefined && <Fact k="Stop" v={money(d.stopPrice)} />}
            <Fact k="Time in force" v={d.timeInForce ?? 'Not set'} />
            <Fact k="Account" v={d.account ?? 'Not set'} />
          </dl>
        )}

        {editing && (
          <EditForm
            draft={d}
            onClose={() => setEditing(false)}
            onSave={(c) => {
              setEditing(false);
              p.onEdit(c);
            }}
          />
        )}

        {d.state === 'confirmed' && h === 'none' && p.availability?.silexxMode === 'dry_run' && <DryRunRequest draft={d} />}

        {errors.length > 0 && (
          <ul aria-label="Blocking errors" className="space-y-1.5">
            {errors.map((e) => (
              <li key={e.code + (e.field ?? '')} className="rounded-xl bg-red-50 px-3.5 py-2 text-sm text-red-900 ring-1 ring-inset ring-red-200">
                <span className="font-bold">Blocked:</span> {e.message}
              </li>
            ))}
          </ul>
        )}

        {warnings.length > 0 && d.state !== 'confirmed' && (
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-sm font-semibold text-amber-900">Warnings: acknowledge each to continue</legend>
            {warnings.map((w) => {
              const acked = d.acknowledgedWarnings.includes(w.code);
              return (
                <label
                  key={w.code}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl px-3.5 py-2 text-sm ring-1 ring-inset ${acked ? 'bg-white text-stone-600 ring-stone-200' : 'bg-amber-50 text-amber-950 ring-amber-300'}`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 accent-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2"
                    checked={acked}
                    disabled={acked || p.busy || d.state !== 'awaiting_confirmation'}
                    onChange={() => p.onAcknowledge([w.code])}
                  />
                  <WarningIcon className="mt-px h-[1.125rem] w-[1.125rem] shrink-0 text-amber-600" />
                  <span>{w.message}</span>
                </label>
              );
            })}
          </fieldset>
        )}

        {(h === 'uncertain' || h === 'populated_unverified') && (
          <div role="group" aria-labelledby={`${titleId}-recon`} className="rounded-xl bg-white p-3 ring-1 ring-inset ring-stone-200">
            <p id={`${titleId}-recon`} className="text-sm font-semibold text-stone-700">
              Record what you found in Silexx
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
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
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            {canEdit && !editing && (
              <button type="button" className={SECONDARY} disabled={p.busy} onClick={() => setEditing(true)}>
                Edit
              </button>
            )}
            {d.state !== 'cancelled' && h !== 'in_progress' && (
              <button type="button" className={QUIET} disabled={p.busy} onClick={p.onCancel}>
                {h === 'none' || h === 'failed_known' ? 'Cancel draft' : 'Dismiss (does not change Silexx)'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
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
          </div>
        </div>
      </div>
    </article>
  );
}
