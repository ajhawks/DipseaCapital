import { useEffect, useRef, useState } from 'react';
import type { HandoffAvailability, OrderDraft } from '@silexx/shared';
import { useVoiceCapture } from '../../hooks/useVoiceCapture.ts';
import { useDrafts } from '../../hooks/useDrafts.ts';
import { MicIcon, ShieldIcon, SpinnerIcon, StopIcon } from '../../components/icons.tsx';
import AppHeader, { FOCUS } from '../../components/AppHeader.tsx';
import TicketCard from './TicketCard.tsx';
import { BADGE, badgeFor } from './lifecycle.ts';
import { useUtteranceLog, type Utterance } from './useUtteranceLog.ts';

/**
 * The trader workspace (S3.8 final): variant C's voice-first split screen in
 * variant B's calm, light card style.
 * Left: the microphone, the live transcript, the typed alternative and a log of
 * everything said. Right: the tickets those words made. Each utterance and its
 * tickets share a "#n" tag; selecting either one marks the other in indigo, so
 * "what I said" and "what it made" are always paired.
 */

export interface WorkspaceProps {
  userId: string;
  onSignOut: () => void;
}

// ── push-to-talk ──────────────────────────────────────────────────────────────

function TalkButton({ isRecording, isLoading, onToggle }: { isRecording: boolean; isLoading: boolean; onToggle: () => void }) {
  return (
    <div className="relative flex h-40 w-40 items-center justify-center">
      {/* Decorative rings: calm when idle, pulsing while listening. */}
      <span aria-hidden="true" className={`absolute inset-0 rounded-full ${isRecording ? 'bg-red-100 animate-ping motion-reduce:animate-none' : 'bg-indigo-50'}`} />
      <span aria-hidden="true" className={`absolute inset-3 rounded-full ${isRecording ? 'bg-red-100' : 'bg-indigo-100/70'}`} />
      <button
        type="button"
        onClick={onToggle}
        disabled={isLoading}
        aria-label={isRecording ? 'Stop recording' : 'Start recording'}
        aria-pressed={isRecording}
        aria-keyshortcuts="Alt+V"
        className={[
          'relative flex h-28 w-28 items-center justify-center rounded-full text-white shadow-lg transition active:scale-95',
          'focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-4 focus-visible:ring-offset-white',
          isLoading
            ? 'cursor-wait bg-stone-400'
            : isRecording
              ? 'bg-red-600 shadow-red-600/30 hover:bg-red-700 focus-visible:ring-red-500'
              : 'bg-indigo-600 shadow-indigo-600/30 hover:bg-indigo-700 focus-visible:ring-indigo-500',
        ].join(' ')}
      >
        {isLoading ? <SpinnerIcon className="h-9 w-9" /> : isRecording ? <StopIcon className="h-11 w-11" /> : <MicIcon className="h-11 w-11" />}
      </button>
    </div>
  );
}

// ── typed entry ───────────────────────────────────────────────────────────────

function TypedEntry({ disabled, onSubmit }: { disabled: boolean; onSubmit: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <form
      aria-label="Type an order"
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) {
          onSubmit(text.trim());
          setText('');
        }
      }}
    >
      <label htmlFor="order-text" className="sr-only">
        Order text
      </label>
      <input
        id="order-text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Or type it: buy 100 AAPL at 195.50"
        autoComplete="off"
        className="min-w-0 flex-1 rounded-2xl bg-stone-50 px-4 py-3 text-base text-stone-900 ring-1 ring-inset ring-stone-200 placeholder:text-stone-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
      />
      <button
        type="submit"
        disabled={disabled || !text.trim()}
        className={`rounded-2xl bg-white px-5 py-3 text-sm font-semibold text-indigo-700 ring-1 ring-inset ring-stone-300 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:text-stone-500 disabled:hover:bg-white ${FOCUS}`}
      >
        Draft it
      </button>
    </form>
  );
}

// ── the "what you said" log ───────────────────────────────────────────────────

function outcomeLine(u: Utterance, byId: Map<string, OrderDraft>, availability: HandoffAvailability | null, current: boolean) {
  switch (u.status) {
    case 'interpreting':
      return <span className="text-stone-500">Interpreting…</span>;
    case 'clarify':
      return <span className="font-semibold text-amber-900">{current ? 'Needs a choice: see the right' : 'Needs a choice: press Try again'}</span>;
    case 'refused':
      return <span className="font-semibold text-red-800">No ticket: refused</span>;
    case 'error':
      return <span className="font-semibold text-red-800">Could not interpret</span>;
    case 'nothing':
      return <span className="text-stone-500">No ticket made</span>;
    case 'drafted':
      return (
        <span className="flex flex-wrap gap-1.5">
          {u.draftIds.map((id) => {
            const d = byId.get(id);
            if (!d) return <span key={id} className="text-stone-500 line-through">ticket cancelled</span>;
            const b = badgeFor(d, availability);
            return (
              <span key={id} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${BADGE[b.tone]}`}>
                {d.side} {d.quantity.toLocaleString()} {d.symbol} · {b.label}
              </span>
            );
          })}
        </span>
      );
  }
}

function UtteranceLog({
  log,
  byId,
  availability,
  selectedN,
  currentN,
  busy,
  onPick,
  onRetry,
  onRemove,
}: {
  log: Utterance[];
  byId: Map<string, OrderDraft>;
  availability: HandoffAvailability | null;
  selectedN: number | null;
  /** The entry whose question or refusal is currently shown on the right. */
  currentN: number | null;
  busy: boolean;
  onPick: (u: Utterance) => void;
  onRetry: (u: Utterance) => void;
  onRemove: (u: Utterance) => void;
}) {
  if (log.length === 0) {
    return (
      <p className="rounded-2xl border-2 border-dashed border-stone-200 px-4 py-5 text-sm text-stone-500">
        Everything you say or type this session is listed here, paired with the ticket it made.
      </p>
    );
  }
  return (
    <ol className="space-y-2" aria-label="Tickets, newest first">
      {[...log].reverse().map((u) => {
        const selected = u.n === selectedN;
        const linked = u.draftIds.some((id) => byId.has(id));
        const body = (
          <>
            <span className="flex items-center gap-2 text-xs text-stone-500">
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono font-bold ${selected ? 'bg-indigo-600 text-white' : 'bg-white text-indigo-700 ring-1 ring-inset ring-indigo-200'}`}
              >
                #{u.n}
              </span>
              <span>{u.source === 'voice' ? 'Spoken' : 'Typed'}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={u.at.toISOString()}>{u.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
            </span>
            <span className="mt-1.5 block text-[15px] leading-snug text-stone-900">
              {/* The highlighter mark is the visual link to the selected ticket. */}
              <mark className={`rounded px-0.5 italic text-stone-900 ${selected ? 'bg-indigo-100' : 'bg-transparent'}`}>&ldquo;{u.text}&rdquo;</mark>
              {u.chosenSymbol && <span className="ml-1 text-xs font-semibold not-italic text-indigo-700">(you chose {u.chosenSymbol})</span>}
            </span>
            <span className="mt-2 block text-xs">{outcomeLine(u, byId, availability, u.n === currentN)}</span>
          </>
        );
        const shell = [
          'relative block w-full rounded-2xl px-4 py-3 text-left transition',
          // The selected entry reaches across to the ticket pane, like a tab.
          selected ? 'bg-indigo-50 ring-2 ring-indigo-500 lg:w-[calc(100%+1.5rem)] lg:rounded-r-none' : 'bg-white ring-1 ring-stone-200',
        ].join(' ');
        return (
          <li key={u.n}>
            {linked ? (
              <button
                type="button"
                aria-label={`#${u.n}: ${u.text}. Show its ticket`}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onPick(u)}
                className={`${shell} ${selected ? '' : 'hover:bg-stone-50'} ${FOCUS}`}
              >
                {body}
                {selected && (
                  <span aria-hidden="true" className="absolute right-0 top-1/2 hidden -translate-y-1/2 pr-3 text-lg font-bold text-indigo-600 lg:block">
                    →
                  </span>
                )}
              </button>
            ) : (
              <div className={shell}>
                {body}
                {/* No ticket on the right for this one: offer to ask again or remove it. */}
                {u.status !== 'interpreting' && (
                  <span className="mt-2.5 flex gap-2">
                    {u.status !== 'drafted' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onRetry(u)}
                        className={`rounded-full bg-white px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 transition hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
                      >
                        Try again
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Remove #${u.n} from the list`}
                      onClick={() => onRemove(u)}
                      className={`rounded-full bg-white px-3 py-1 text-xs font-semibold text-stone-600 ring-1 ring-inset ring-stone-300 transition hover:bg-stone-100 ${FOCUS}`}
                    >
                      Remove
                    </button>
                  </span>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function EmptyTickets() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center rounded-3xl border-2 border-dashed border-stone-200 px-8 py-16 text-center">
      <svg aria-hidden="true" viewBox="0 0 96 72" className="h-20 w-28">
        <rect x="14" y="14" width="68" height="48" rx="10" className="fill-stone-100" />
        <rect x="6" y="6" width="68" height="48" rx="10" className="fill-white stroke-stone-300" strokeWidth="2" />
        <rect x="16" y="18" width="34" height="5" rx="2.5" className="fill-indigo-200" />
        <rect x="16" y="29" width="48" height="4" rx="2" className="fill-stone-200" />
        <rect x="16" y="38" width="40" height="4" rx="2" className="fill-stone-200" />
      </svg>
      <h3 className="mt-5 text-xl font-semibold text-stone-900">No tickets yet</h3>
      <p className="mt-2 max-w-md text-base text-stone-600">
        Say or type one order on the left. Its ticket appears here, next to the words it came from, for you to read back, check and confirm.
      </p>
      <ul aria-label="Examples" className="mt-6 flex flex-wrap justify-center gap-2 text-sm text-stone-600">
        {['buy 100 AAPL at 195.50', 'sell 50 MSFT at market', 'buy 200 NVDA stop 120 limit 121'].map((ex) => (
          <li key={ex} className="rounded-full bg-white px-3.5 py-1.5 ring-1 ring-stone-200">
            &ldquo;{ex}&rdquo;
          </li>
        ))}
      </ul>
    </div>
  );
}

const KBD = 'rounded-md border border-stone-300 bg-white px-1.5 py-0.5 font-mono text-[11px] text-stone-700';

// ── screen ────────────────────────────────────────────────────────────────────

export default function Workspace({ userId, onSignOut }: WorkspaceProps) {
  // The latest `submit`, so the voice hook's callback never sees a stale render.
  const submitRef = useRef<(text: string, source: Utterance['source']) => void>(() => undefined);
  const { isRecording, isTranscribing, transcript, error: speechError, startRecording, stopRecording } = useVoiceCapture({
    onFinal: (text) => submitRef.current(text, 'voice'),
  });
  const d = useDrafts();
  const { log, begin, remove, clear, newestDraftId } = useUtteranceLog(d);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The last utterance, so a symbol choice re-parses those same words with an override.
  const [last, setLast] = useState<{ text: string; n: number } | null>(null);

  const submit = (text: string, source: Utterance['source'], symbolOverride?: string, rerunOf?: number) => {
    const n = begin(text, source, rerunOf, symbolOverride);
    setLast({ text, n });
    void d.submitTranscript(text, symbolOverride);
  };
  submitRef.current = submit;

  // Keyboard push-to-talk: Alt+V toggles from anywhere; Escape stops while listening.
  const toggle = () => (isRecording ? stopRecording() : startRecording());
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const parsingRef = useRef(d.isParsing || isTranscribing);
  parsingRef.current = d.isParsing || isTranscribing;
  const recordingRef = useRef(isRecording);
  recordingRef.current = isRecording;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.code === 'KeyV' && !parsingRef.current) {
        e.preventDefault();
        toggleRef.current();
      } else if (e.key === 'Escape' && recordingRef.current) {
        toggleRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A newly made ticket becomes the selected pair and is scrolled into view (never focused).
  useEffect(() => {
    if (!newestDraftId) return;
    setSelectedId(newestDraftId);
    document.getElementById(`ticket-${newestDraftId}`)?.scrollIntoView({ block: 'nearest' });
  }, [newestDraftId]);

  // A new question or refusal sits above the tickets; bring it into view so it is not
  // left scrolled out of sight behind a long list (never focused).
  const noticesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (d.clarifications.length > 0 || d.refusals.length > 0 || d.error) noticesRef.current?.scrollIntoView({ block: 'nearest' });
  }, [d.clarifications, d.refusals, d.error]);

  const byId = new Map(d.drafts.map((x) => [x.id, x]));
  const ownerOf = new Map<string, Utterance>();
  log.forEach((u) => u.draftIds.forEach((id) => ownerOf.set(id, u)));
  const selectedN = selectedId ? (ownerOf.get(selectedId)?.n ?? null) : null;
  const clarifyFor = last && log.find((u) => u.n === last.n);

  const pick = (u: Utterance) => {
    const id = u.draftIds.find((x) => byId.has(x));
    if (!id) return;
    setSelectedId(id);
    document.getElementById(`ticket-${id}`)?.scrollIntoView({ block: 'nearest' });
  };

  // The entry whose question/refusal is on the right right now (none once dismissed).
  const currentN = clarifyFor && (d.clarifications.length > 0 || d.refusals.length > 0 || d.error) ? clarifyFor.n : null;

  /** Ask again with the same words: its question or refusal comes back on the right. */
  const retry = (u: Utterance) => submit(u.text, u.source, undefined, u.n);

  const removeEntry = (u: Utterance) => {
    if (u.n === currentN) d.dismissPrompts();
    remove(u.n);
  };

  // Drafts that can be cancelled from here (one being handed off right now cannot).
  const clearable = d.drafts.filter((x) => x.handoff.state !== 'in_progress');
  const clearAll = async () => {
    const n = clearable.length;
    const what = n > 0 ? `Cancel ${n} open ${n === 1 ? 'draft' : 'drafts'} and clear the list?` : 'Clear the list?';
    if (!window.confirm(`${what} Nothing is sent to Silexx.`)) return;
    for (const draft of clearable) await d.cancel(draft);
    d.dismissPrompts();
    clear();
    setSelectedId(null);
  };

  const tagFor = (draft: OrderDraft): string | null => {
    const u = ownerOf.get(draft.id);
    if (!u) return null;
    const i = u.draftIds.indexOf(draft.id);
    return u.draftIds.length > 1 ? `#${u.n}${String.fromCharCode(97 + i)}` : `#${u.n}`;
  };

  const status = isRecording
    ? 'Listening: speak one order, then press stop.'
    : isTranscribing
      ? 'Transcribing…'
      : d.isParsing
      ? 'Interpreting…'
      : '';

  return (
    <div className="flex min-h-screen flex-col bg-stone-50 text-stone-900 antialiased lg:h-screen">
      <AppHeader title="Voice Order Entry" subtitle="Drafts for Silexx">
        <span className="flex items-center gap-2 rounded-full bg-stone-100 py-1 pl-1 pr-3 text-sm font-medium text-stone-700">
          <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-full bg-white text-xs font-bold uppercase text-indigo-700 ring-1 ring-stone-200">
            {userId.slice(0, 1)}
          </span>
          <span>{userId}</span>
        </span>
        <button
          type="button"
          onClick={onSignOut}
          className={`rounded-full px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 ${FOCUS}`}
        >
          Sign out
        </button>
      </AppHeader>

      {/* Persistent safety notice: visible on every state of the screen. */}
      <div className="flex items-center gap-3 border-b border-indigo-100 bg-indigo-50 px-6 py-2.5 text-indigo-950 xl:px-8">
        <ShieldIcon className="h-5 w-5 shrink-0 text-indigo-600" />
        <p className="text-sm">
          <span className="font-semibold">Drafts only.</span> Nothing is submitted by this app: it prepares drafts, and you review and submit every order
          yourself in Silexx.
        </p>
      </div>

      <div className="grid flex-1 lg:min-h-0 lg:grid-cols-[minmax(400px,38%)_1fr]">
        {/* ── left: what I said ── */}
        <section aria-label="Order input" className="flex min-w-0 flex-col gap-5 bg-white px-4 pb-6 pt-5 sm:px-6 lg:min-h-0 lg:gap-6 lg:overflow-y-auto lg:pb-16 lg:pt-6">
          <div className="flex flex-col items-center gap-2 text-center">
            <TalkButton isRecording={isRecording} isLoading={d.isParsing || isTranscribing} onToggle={toggle} />
            {/* Only shown while something is happening (listening, transcribing, interpreting). */}
            <p aria-live="polite" className="text-base font-semibold text-stone-800 empty:hidden">
              {status}
            </p>
            <p className="text-sm text-stone-500">
              Tap to talk, tap again to stop. Keyboard: <kbd className={KBD}>Alt</kbd> + <kbd className={KBD}>V</kbd>
            </p>
            {speechError && (
              <p role="alert" className="text-sm font-medium text-red-700">
                {speechError}
              </p>
            )}
          </div>

          <div>
            <div
              role="log"
              aria-live="polite"
              aria-label="Live transcript"
              className={`min-h-[5rem] rounded-2xl bg-stone-50 px-5 py-4 text-xl leading-snug ${isRecording ? 'ring-2 ring-red-400' : 'ring-1 ring-inset ring-stone-200'}`}
            >
              {transcript ? (
                <span className="italic text-stone-900">&ldquo;{transcript}&rdquo;</span>
              ) : isRecording ? (
                <span className="flex items-center gap-2 text-base text-stone-500">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-red-500 animate-pulse motion-reduce:animate-none" />
                  Listening…
                </span>
              ) : (
                <span className="select-none text-base text-stone-500">Your words will appear here as you speak…</span>
              )}
            </div>
          </div>

          <TypedEntry disabled={d.isParsing} onSubmit={(t) => submit(t, 'typed')} />

          <div>
            <h2 className="mb-2 text-sm font-semibold text-stone-500">Tickets</h2>
            {/* Stacked (below lg) the history scrolls in its own box, so it never pushes the tickets far down. */}
            <div className="max-lg:max-h-64 max-lg:overflow-y-auto max-lg:rounded-2xl max-lg:p-0.5">
              <UtteranceLog
                log={log}
                byId={byId}
                availability={d.availability}
                selectedN={selectedN}
                currentN={currentN}
                busy={d.isParsing || isTranscribing}
                onPick={pick}
                onRetry={retry}
                onRemove={removeEntry}
              />
            </div>
          </div>
          <p className="mt-auto text-xs text-stone-500">Audio is never saved: it is turned into words on the firm’s own server and discarded. Only the words are kept, on this screen, until you reload.</p>
        </section>

        {/* ── right: what it made ── */}
        <section aria-label="Tickets" className="flex min-w-0 flex-col gap-4 px-4 pb-16 pt-5 sm:px-6 lg:min-h-0 lg:overflow-y-auto lg:border-l lg:border-stone-200 xl:px-8">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h2 className="text-lg font-semibold text-stone-900">
              Tickets
            </h2>
            <span className="flex items-center gap-3">
              {d.drafts.length > 0 && (
                <span className="text-sm text-stone-500">
                  {d.drafts.length} open {d.drafts.length === 1 ? 'draft' : 'drafts'}
                </span>
              )}
              {(log.length > 0 || d.drafts.length > 0) && (
                <button
                  type="button"
                  onClick={() => void clearAll()}
                  disabled={d.isParsing || d.busyId !== null}
                  className={`rounded-full bg-white px-3.5 py-1.5 text-sm font-semibold text-stone-700 ring-1 ring-inset ring-stone-300 transition hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`}
                >
                  Clear all
                </button>
              )}
            </span>
          </div>

          <div ref={noticesRef} aria-live="polite" className="flex scroll-my-3 flex-col gap-3 empty:hidden">
            {d.error && (
              <p role="alert" className="rounded-2xl bg-red-50 px-5 py-3 text-sm font-medium text-red-900 ring-1 ring-inset ring-red-200">
                {d.error}
              </p>
            )}
            {d.refusals.map((r) => (
              <div key={r.code} role="alert" data-testid="refusal" className="rounded-2xl bg-white px-5 py-3.5 ring-1 ring-inset ring-red-200">
                <p className="text-sm text-stone-800">
                  {clarifyFor && <span className="mr-2 rounded-full bg-red-700 px-2.5 py-0.5 font-mono text-xs font-bold text-white">#{clarifyFor.n}</span>}
                  <span className="mr-2 inline-block rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-semibold text-red-800">Not drafted. </span>
                  {r.message}
                </p>
              </div>
            ))}
            {d.clarifications.map((c) => (
              <div key={c.code} data-testid="clarification" className="rounded-2xl bg-white px-5 py-3.5 ring-1 ring-inset ring-amber-300">
                <p className="text-sm text-stone-800">
                  {clarifyFor && <span className="mr-2 rounded-full bg-indigo-600 px-2.5 py-0.5 font-mono text-xs font-bold text-white">#{clarifyFor.n}</span>}
                  <span className="mr-2 inline-block rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900">Clarification needed. </span>
                  {c.message}
                </p>
                {c.candidates && c.candidates.length > 0 && (
                  <div role="group" aria-label="Which symbol did you mean?" className="mt-3 flex flex-wrap gap-2">
                    {c.candidates.map((cand) => (
                      <button
                        key={cand.symbol}
                        type="button"
                        onClick={() => last && submit(last.text, 'typed', cand.symbol, last.n)}
                        className={`flex flex-col items-start rounded-xl bg-stone-50 px-4 py-2 text-left ring-1 ring-inset ring-stone-200 transition hover:bg-indigo-50 hover:ring-indigo-300 ${FOCUS}`}
                      >
                        <span className="text-base font-bold text-stone-900">{cand.symbol}</span>
                        <span className="text-xs text-stone-600">{cand.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {d.drafts.length === 0 && d.clarifications.length === 0 && d.refusals.length === 0 && !d.isParsing && <EmptyTickets />}

          <div className="flex flex-col gap-3">
            {d.drafts.map((draft) => {
              const tag = tagFor(draft);
              return (
                <TicketCard
                  key={draft.id}
                  draft={draft}
                  tag={tag}
                  selected={draft.id === selectedId}
                  onSelect={() => setSelectedId(draft.id)}
                  busy={d.busyId === draft.id}
                  error={d.cardErrors[draft.id] || undefined}
                  availability={d.availability}
                  onEdit={(c) => void d.edit(draft, c)}
                  onAcknowledge={(codes) => void d.acknowledge(draft, codes)}
                  onConfirm={() => void d.confirmAndHandOff(draft)}
                  onHandOff={() => void d.handOff(draft)}
                  onCancel={() => void d.cancel(draft)}
                  onReconcile={(r) => void d.reconcile(draft, r)}
                />
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
