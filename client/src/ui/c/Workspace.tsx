import { useEffect, useRef, useState } from 'react';
import type { HandoffAvailability, OrderDraft } from '@silexx/shared';
import { useVoiceCapture } from '../../hooks/useVoiceCapture.ts';
import { useDrafts } from '../../hooks/useDrafts.ts';
import { MicIcon, SpinnerIcon, StopIcon } from '../../components/icons.tsx';
import type { WorkspaceProps } from '../types.ts';
import TicketCard, { badgeFor, TONE } from './TicketCard.tsx';
import { useUtteranceLog, type Utterance } from './useUtteranceLog.ts';

/**
 * Variant C · voice-first split screen (S3.8).
 * Left, on lilac: the microphone, the live transcript, the typed alternative and
 * a log of everything said. Right, on sand: the paper tickets those words made.
 * Each utterance and its tickets share a "#n" tag; selecting either one marks the
 * other in gold, so "what I said" and "what it made" are always paired.
 */

const FOCUS_RING = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#6d2e7a] focus-visible:ring-offset-2';

// ── push-to-talk ──────────────────────────────────────────────────────────────

function TalkButton({ isRecording, isLoading, onToggle }: { isRecording: boolean; isLoading: boolean; onToggle: () => void }) {
  return (
    <div className="relative flex h-44 w-44 items-center justify-center">
      {/* Decorative rings: calm when idle, pulsing while listening. */}
      <span aria-hidden="true" className={`absolute inset-0 rounded-full border-2 ${isRecording ? 'border-rose-400/60 animate-ping motion-reduce:animate-none' : 'border-[#cdb9d6]'}`} />
      <span aria-hidden="true" className={`absolute inset-3 rounded-full ${isRecording ? 'bg-rose-200/60' : 'bg-[#e2d4ec]'}`} />
      <button
        type="button"
        onClick={onToggle}
        disabled={isLoading}
        aria-label={isRecording ? 'Stop recording' : 'Start recording'}
        aria-pressed={isRecording}
        aria-keyshortcuts="Alt+V"
        className={[
          'relative flex h-32 w-32 items-center justify-center rounded-full text-white shadow-xl transition active:scale-95',
          'focus:outline-none focus-visible:ring-4 focus-visible:ring-offset-4 focus-visible:ring-offset-[#ece3f3]',
          isLoading
            ? 'cursor-wait bg-[#8d7a97]'
            : isRecording
              ? 'bg-gradient-to-b from-rose-600 to-rose-700 shadow-rose-700/40 hover:from-rose-700 focus-visible:ring-rose-500'
              : 'bg-gradient-to-b from-[#7d3a8b] to-[#55235f] shadow-[#55235f]/40 hover:from-[#6d2e7a] focus-visible:ring-[#6d2e7a]',
        ].join(' ')}
      >
        {isLoading ? <SpinnerIcon className="h-10 w-10" /> : isRecording ? <StopIcon className="h-12 w-12" /> : <MicIcon className="h-12 w-12" />}
      </button>
    </div>
  );
}

// ── typed entry (same label, button and behaviour as the shared TextEntry) ──────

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
        className="min-w-0 flex-1 rounded-full border border-[#cdb9d6] bg-white px-4 py-2.5 text-sm text-[#2d1838] placeholder:text-[#76657f] focus:outline-none focus:ring-2 focus:ring-[#6d2e7a]"
      />
      <button
        type="submit"
        disabled={disabled || !text.trim()}
        className={`rounded-full bg-[#4a2453] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#3a1c42] disabled:opacity-50 ${FOCUS_RING} focus-visible:ring-offset-[#ece3f3]`}
      >
        Draft it
      </button>
    </form>
  );
}

// ── the "what you said" log ───────────────────────────────────────────────────

function outcomeLine(u: Utterance, byId: Map<string, OrderDraft>, availability: HandoffAvailability | null) {
  switch (u.status) {
    case 'interpreting':
      return <span className="text-[#5b4a66]">Interpreting…</span>;
    case 'clarify':
      return <span className="font-semibold text-amber-900">Needs a choice: see the right</span>;
    case 'refused':
      return <span className="font-semibold text-red-800">No ticket: refused</span>;
    case 'error':
      return <span className="font-semibold text-red-800">Could not interpret</span>;
    case 'nothing':
      return <span className="text-[#5b4a66]">No ticket made</span>;
    case 'drafted':
      return (
        <span className="flex flex-wrap gap-1.5">
          {u.draftIds.map((id) => {
            const d = byId.get(id);
            if (!d) return <span key={id} className="text-[#5b4a66] line-through">ticket cancelled</span>;
            const b = badgeFor(d, availability);
            return (
              <span key={id} className={`rounded-full px-2 py-0.5 text-[11px] font-bold ring-1 ring-inset ${TONE[b.tone]}`}>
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
  onPick,
}: {
  log: Utterance[];
  byId: Map<string, OrderDraft>;
  availability: HandoffAvailability | null;
  selectedN: number | null;
  onPick: (u: Utterance) => void;
}) {
  if (log.length === 0) {
    return <p className="rounded-2xl border border-dashed border-[#cdb9d6] px-4 py-5 text-sm text-[#5b4a66]">Everything you say or type this session is listed here, paired with the ticket it made.</p>;
  }
  return (
    <ol className="space-y-2" aria-label="What you said, newest first">
      {[...log].reverse().map((u) => {
        const selected = u.n === selectedN;
        const linked = u.draftIds.some((id) => byId.has(id));
        const body = (
          <>
            <span className="flex items-center gap-2 text-xs text-[#5b4a66]">
              <span className={`rounded-full px-2 py-0.5 font-mono font-bold ${selected ? 'bg-[#4a2453] text-white' : 'bg-white text-[#4a2453] ring-1 ring-inset ring-[#cdb9d6]'}`}>#{u.n}</span>
              <span>{u.source === 'voice' ? 'Spoken' : 'Typed'}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={u.at.toISOString()}>{u.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
            </span>
            <span className="mt-1.5 block text-[15px] leading-snug text-[#2d1838]">
              {/* The highlighter mark is the visual link to the selected ticket. */}
              <mark className={`rounded px-0.5 italic ${selected ? 'bg-[#f7d96b] text-[#2d1838]' : 'bg-transparent text-[#2d1838]'}`}>&ldquo;{u.text}&rdquo;</mark>
              {u.chosenSymbol && <span className="ml-1 text-xs font-semibold not-italic text-[#4a2453]">(you chose {u.chosenSymbol})</span>}
            </span>
            <span className="mt-2 block text-xs">{outcomeLine(u, byId, availability)}</span>
          </>
        );
        const shell = [
          'relative block w-full rounded-2xl px-4 py-3 text-left transition',
          selected ? 'bg-[#fff8dc] shadow-md ring-2 ring-[#e3bd3c] lg:rounded-r-none lg:w-[calc(100%+1.5rem)]' : 'bg-white/70 ring-1 ring-[#ddd0e6]',
        ].join(' ');
        return (
          <li key={u.n}>
            {linked ? (
              <button
                type="button"
                aria-label={`#${u.n}: ${u.text}. Show its ticket`}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onPick(u)}
                className={`${shell} hover:bg-white ${FOCUS_RING} focus-visible:ring-offset-[#ece3f3]`}
              >
                {body}
                {selected && (
                  <span aria-hidden="true" className="absolute -right-0 top-1/2 hidden -translate-y-1/2 text-lg font-bold text-[#b48a0f] lg:block lg:pr-2">
                    →
                  </span>
                )}
              </button>
            ) : (
              <div className={shell}>{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

// ── screen ────────────────────────────────────────────────────────────────────

export default function VoiceFirstWorkspace({ userId, onSignOut }: WorkspaceProps) {
  const { isRecording, transcript, error: speechError, startRecording, stopRecording } = useVoiceCapture();
  const d = useDrafts();
  const { log, begin, newestDraftId } = useUtteranceLog(d);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The last utterance, so a symbol choice re-parses those same words with an override.
  const [last, setLast] = useState<{ text: string; n: number } | null>(null);

  const submit = (text: string, source: Utterance['source'], symbolOverride?: string, rerunOf?: number) => {
    const n = begin(text, source, rerunOf, symbolOverride);
    setLast({ text, n });
    void d.submitTranscript(text, symbolOverride);
  };

  // Web Speech fires onend asynchronously after stop(); submit when recording flips off.
  const wasRecordingRef = useRef(false);
  useEffect(() => {
    if (wasRecordingRef.current && !isRecording && transcript.trim()) submit(transcript, 'voice');
    wasRecordingRef.current = isRecording;
  }, [isRecording, transcript]); // `submit` is recreated each render; including it would re-fire the effect.

  // Keyboard push-to-talk: Alt+V toggles from anywhere; Escape stops while listening.
  const toggle = () => (isRecording ? stopRecording() : startRecording());
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;
  const parsingRef = useRef(d.isParsing);
  parsingRef.current = d.isParsing;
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

  // A newly made ticket becomes the selected pair.
  useEffect(() => {
    if (newestDraftId) setSelectedId(newestDraftId);
  }, [newestDraftId]);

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

  const tagFor = (draft: OrderDraft): { tag: string | null; heard: string | null } => {
    const u = ownerOf.get(draft.id);
    if (!u) return { tag: null, heard: null };
    const i = u.draftIds.indexOf(draft.id);
    return { tag: u.draftIds.length > 1 ? `#${u.n}${String.fromCharCode(97 + i)}` : `#${u.n}`, heard: u.text };
  };

  const status = isRecording
    ? 'Listening: speak one order, then press stop.'
    : d.isParsing
      ? 'Interpreting…'
      : d.drafts.length > 0
        ? 'Review each ticket on the right. Each one is confirmed on its own.'
        : 'Press the microphone or type an order.';

  return (
    <div className="flex min-h-screen flex-col bg-[#f7f1e7] text-[#2d1838] antialiased lg:h-screen">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e4d8c4] bg-[#fbf7f0] px-6 py-3">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#4a2453] text-white">
            <MicIcon className="h-5 w-5" />
          </span>
          <h1 className="text-base font-bold tracking-tight">Silexx Voice Order Entry</h1>
        </div>
        {/* Persistent safety notice: visible on every state of the screen. */}
        <p className="order-last w-full rounded-full bg-amber-100 px-4 py-1.5 text-center text-sm font-semibold text-amber-900 ring-1 ring-inset ring-amber-700/25 md:order-none md:w-auto">
          Drafts only. Nothing is submitted by this app; you review and submit in Silexx.
        </p>
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-[#4a2453]">{userId}</span>
          <button
            type="button"
            onClick={onSignOut}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold text-[#4a2453] ring-1 ring-inset ring-[#cdb9d6] transition hover:bg-[#f1e8f5] ${FOCUS_RING} focus-visible:ring-offset-[#fbf7f0]`}
          >
            Sign out
          </button>
        </div>
      </header>

      <div className="grid flex-1 lg:min-h-0 lg:grid-cols-[minmax(400px,38%)_1fr]">
        {/* ── left: what I said ── */}
        <section aria-label="Order input" className="flex flex-col gap-5 bg-[#ece3f3] px-6 pb-16 pt-6 lg:min-h-0 lg:overflow-y-auto">
          <div className="flex flex-col items-center gap-2 text-center">
            <TalkButton isRecording={isRecording} isLoading={d.isParsing} onToggle={toggle} />
            <p aria-live="polite" className="text-sm font-semibold text-[#4a2453]">
              {status}
            </p>
            <p className="text-xs text-[#5b4a66]">
              Tap to talk, tap again to stop. Keyboard: <kbd className="rounded border border-[#cdb9d6] bg-white px-1.5 py-0.5 font-mono text-[11px]">Alt</kbd> +{' '}
              <kbd className="rounded border border-[#cdb9d6] bg-white px-1.5 py-0.5 font-mono text-[11px]">V</kbd>
            </p>
            {speechError && (
              <p role="alert" className="text-sm font-semibold text-red-800">
                Microphone error: {speechError}. You can type the order instead.
              </p>
            )}
          </div>

          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[#5b4a66]">You said</p>
            <div
              role="log"
              aria-live="polite"
              aria-label="Live transcript"
              className={`min-h-[5rem] rounded-2xl bg-white px-5 py-4 text-xl leading-snug shadow-sm ring-1 ${isRecording ? 'ring-2 ring-rose-400' : 'ring-[#ddd0e6]'}`}
            >
              {transcript ? (
                <span className="italic text-[#2d1838]">&ldquo;{transcript}&rdquo;</span>
              ) : isRecording ? (
                <span className="flex items-center gap-2 text-base text-[#5b4a66]">
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-rose-600 animate-pulse motion-reduce:animate-none" />
                  Listening…
                </span>
              ) : (
                <span className="select-none text-base text-[#76657f]">Your words will appear here as you speak…</span>
              )}
            </div>
          </div>

          <TypedEntry disabled={d.isParsing} onSubmit={(t) => submit(t, 'typed')} />

          <div>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5b4a66]">What you said</h2>
            <UtteranceLog log={log} byId={byId} availability={d.availability} selectedN={selectedN} onPick={pick} />
          </div>
          <p className="mt-auto text-[11px] text-[#5b4a66]">Audio is never recorded or stored. Only the words are kept, on this screen, until you reload.</p>
        </section>

        {/* ── right: what it made ── */}
        <section aria-label="Tickets" className="flex flex-col gap-4 px-6 pb-16 pt-6 lg:min-h-0 lg:overflow-y-auto lg:border-l lg:border-[#e4d8c4] xl:px-10">
          <div className="flex items-baseline justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-stone-600">Tickets made from what you said</h2>
            {d.drafts.length > 0 && (
              <span className="text-xs text-stone-600">
                {d.drafts.length} open {d.drafts.length === 1 ? 'draft' : 'drafts'}
              </span>
            )}
          </div>

          <div aria-live="polite" className="space-y-3 empty:hidden">
            {d.error && (
              <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-800 ring-1 ring-red-700/25">
                {d.error}
              </p>
            )}
            {d.refusals.map((r) => (
              <p key={r.code} role="alert" data-testid="refusal" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-700/25">
                {clarifyFor && <span className="mr-2 rounded-full bg-red-800 px-2 py-0.5 font-mono text-xs font-bold text-white">#{clarifyFor.n}</span>}
                <span className="font-semibold">Not drafted. </span>
                {r.message}
              </p>
            ))}
            {d.clarifications.map((c) => (
              <div key={c.code} data-testid="clarification" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-700/25">
                <p>
                  {clarifyFor && <span className="mr-2 rounded-full bg-amber-800 px-2 py-0.5 font-mono text-xs font-bold text-white">#{clarifyFor.n}</span>}
                  <span className="font-semibold">Clarification needed. </span>
                  {c.message}
                </p>
                {c.candidates && c.candidates.length > 0 && (
                  <div role="group" aria-label="Which symbol did you mean?" className="mt-2 flex flex-wrap gap-2">
                    {c.candidates.map((cand) => (
                      <button
                        key={cand.symbol}
                        type="button"
                        onClick={() => last && submit(last.text, 'typed', cand.symbol, last.n)}
                        className={`rounded-full bg-white px-3.5 py-1.5 text-sm font-semibold text-[#2d1838] ring-1 ring-inset ring-amber-700/30 hover:bg-amber-100 ${FOCUS_RING} focus-visible:ring-offset-amber-50`}
                      >
                        {cand.symbol} <span className="font-normal text-stone-600">{cand.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {d.drafts.length === 0 && d.clarifications.length === 0 && d.refusals.length === 0 && (
            <div className="flex flex-1 flex-col items-center justify-center rounded-3xl border-2 border-dashed border-[#e4d8c4] px-8 py-16 text-center">
              <p className="text-lg font-semibold text-[#4a2453]">No tickets yet</p>
              <p className="mt-2 max-w-sm text-sm text-stone-600">
                Say one order, for example <q className="italic">Buy 100 shares of AAPL at 195.50</q>. Its ticket appears here, next to the words it came from, for you to read back and confirm.
              </p>
            </div>
          )}

          <div className="space-y-4">
            {d.drafts.map((draft) => {
              const { tag, heard } = tagFor(draft);
              return (
                <TicketCard
                  key={draft.id}
                  draft={draft}
                  tag={tag}
                  heard={heard}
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
