import { useEffect, useRef, useState } from 'react';
import type { HandoffAvailability, OrderDraft, SilexxMode } from '@silexx/shared';
import { useVoiceCapture } from '../../hooks/useVoiceCapture.ts';
import { useDrafts } from '../../hooks/useDrafts.ts';
import { MicIcon, SpinnerIcon, StopIcon } from '../../components/icons.tsx';
import type { WorkspaceProps } from '../types.ts';
import DraftRow from './DraftRow.tsx';
import { BTN_GHOST, FOCUS, KBD } from './styles.ts';

/**
 * Variant A: dense dark trading terminal (S3.8).
 * Status strip on top, order entry on the left, the draft blotter on the right.
 * Keyboard-first: / type, M mic, J/K move between drafts, E edit, 1–9 pick a symbol.
 * Confirm has no shortcut on purpose: Tab to it and press Enter.
 */

// ── status strip ──────────────────────────────────────────────────────────────

const MODE_LABEL: Record<SilexxMode, string> = { off: 'OFF', dry_run: 'DRY RUN', stub: 'STUB', live: 'LIVE' };
const MODE_TONE: Record<SilexxMode, string> = {
  off: 'text-slate-300',
  dry_run: 'text-sky-300',
  stub: 'text-violet-300',
  live: 'text-amber-300',
};

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-r border-slate-800 px-3 last:border-r-0">
      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">{label}</span>
      {children}
    </div>
  );
}

function StatusStrip({ availability, drafts }: { availability: HandoffAvailability | null; drafts: OrderDraft[] }) {
  const awaiting = drafts.filter((d) => d.state === 'awaiting_confirmation' || d.state === 'draft').length;
  const confirmed = drafts.filter((d) => d.state === 'confirmed').length;
  const attention = drafts.filter((d) => ['uncertain', 'populated_unverified', 'mismatch', 'safety_violation', 'failed_known'].includes(d.handoff.state)).length;
  const handoff =
    availability === null
      ? { text: 'UNKNOWN', tone: 'text-amber-300', dot: 'bg-amber-400' }
      : availability.enabled
        ? { text: 'AVAILABLE', tone: 'text-emerald-300', dot: 'bg-emerald-400' }
        : { text: 'UNAVAILABLE', tone: 'text-amber-300', dot: 'bg-amber-400' };
  const mode = availability?.silexxMode;

  return (
    <section aria-label="Silexx handoff status" className="flex flex-wrap items-center border-b border-slate-800 bg-slate-950 py-1.5 font-mono text-xs">
      <Cell label="Silexx handoff">
        <span className={`flex items-center gap-1.5 font-semibold ${handoff.tone}`}>
          <span aria-hidden="true" className={`h-2 w-2 rounded-full ${handoff.dot}`} />
          {handoff.text}
        </span>
      </Cell>
      <Cell label="Mode">
        <span className={`font-semibold ${mode ? MODE_TONE[mode] : 'text-slate-300'}`}>{mode ? MODE_LABEL[mode] : '—'}</span>
      </Cell>
      <Cell label="Drafts">
        <span className="font-semibold tabular-nums text-slate-100">{drafts.length}</span>
      </Cell>
      <Cell label="Awaiting">
        <span className={`font-semibold tabular-nums ${awaiting ? 'text-amber-300' : 'text-slate-300'}`}>{awaiting}</span>
      </Cell>
      <Cell label="Confirmed">
        <span className="font-semibold tabular-nums text-slate-300">{confirmed}</span>
      </Cell>
      <Cell label="Check Silexx">
        <span className={`font-semibold tabular-nums ${attention ? 'text-red-300' : 'text-slate-300'}`}>{attention}</span>
      </Cell>
      {availability && !availability.enabled && availability.reason && (
        <p className="min-w-0 flex-1 truncate px-3 font-sans text-[11px] text-slate-300" title={availability.reason}>
          {availability.reason}
        </p>
      )}
      {availability === null && <p className="min-w-0 flex-1 truncate px-3 font-sans text-[11px] text-amber-200">Could not read handoff availability from the server.</p>}
    </section>
  );
}

// ── order entry ───────────────────────────────────────────────────────────────

function MicButton({ isRecording, isLoading, onStart, onStop }: { isRecording: boolean; isLoading: boolean; onStart: () => void; onStop: () => void }) {
  return (
    <button
      type="button"
      onClick={isRecording ? onStop : onStart}
      disabled={isLoading}
      aria-label={isRecording ? 'Stop recording' : 'Start recording'}
      aria-pressed={isRecording}
      aria-keyshortcuts="M"
      className={[
        'relative flex h-11 w-11 shrink-0 items-center justify-center rounded transition-colors',
        FOCUS,
        isLoading
          ? 'cursor-not-allowed bg-slate-800 text-slate-400'
          : isRecording
            ? 'bg-red-600 text-white hover:bg-red-500'
            : 'bg-slate-800 text-sky-300 ring-1 ring-inset ring-sky-500/60 hover:bg-slate-700',
      ].join(' ')}
    >
      {isRecording && <span aria-hidden="true" className="absolute inset-0 rounded bg-red-500 opacity-40 animate-ping motion-reduce:animate-none" />}
      <span className="relative">
        {isLoading ? <SpinnerIcon className="h-5 w-5" /> : isRecording ? <StopIcon className="h-5 w-5" /> : <MicIcon className="h-5 w-5" />}
      </span>
    </button>
  );
}

function PanelTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5">
      <h2 className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-300">{children}</h2>
      {right}
    </div>
  );
}

const SHORTCUTS: [string, string][] = [
  ['/', 'Type an order'],
  ['M', 'Start / stop microphone'],
  ['J K', 'Next / previous draft'],
  ['E', 'Edit the selected draft'],
  ['1–9', 'Pick a suggested symbol'],
  ['Esc', 'Leave field / discard edit'],
  ['Tab', 'Reach Confirm, then Enter'],
];

// ── workspace ─────────────────────────────────────────────────────────────────

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));

export default function TerminalWorkspace({ userId, onSignOut }: WorkspaceProps) {
  const { isRecording, transcript, error: speechError, startRecording, stopRecording } = useVoiceCapture();
  const d = useDrafts();
  const [lastTranscript, setLastTranscript] = useState('');
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const blotterRef = useRef<HTMLElement>(null);

  const submit = (t: string, symbolOverride?: string) => {
    setLastTranscript(t);
    void d.submitTranscript(t, symbolOverride);
  };

  // Web Speech fires onend asynchronously after stop(); submit when recording flips off.
  const wasRecordingRef = useRef(false);
  useEffect(() => {
    if (wasRecordingRef.current && !isRecording && transcript.trim()) submit(transcript);
    wasRecordingRef.current = isRecording;
  }, [isRecording, transcript]); // `submit` is recreated each render; including it would re-fire the effect.

  // Global single-key shortcuts. Never active while typing, never with modifiers, never for Confirm.
  const keyState = useRef({ isRecording, isParsing: d.isParsing, candidates: d.clarifications.flatMap((c) => c.candidates ?? []), lastTranscript });
  keyState.current = { isRecording, isParsing: d.isParsing, candidates: d.clarifications.flatMap((c) => c.candidates ?? []), lastTranscript };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTyping(e.target)) return;
      const s = keyState.current;
      const key = e.key.toLowerCase();
      if (key === '/') {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (key === 'm') {
        if (s.isParsing) return;
        e.preventDefault();
        if (s.isRecording) stopRecording();
        else startRecording();
      } else if (key === 'j' || key === 'k') {
        const rows = Array.from(blotterRef.current?.querySelectorAll<HTMLElement>('[data-a-row]') ?? []);
        if (rows.length === 0) return;
        e.preventDefault();
        const current = rows.findIndex((r) => r.contains(document.activeElement));
        const next = current === -1 ? (key === 'j' ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, current + (key === 'j' ? 1 : -1)));
        rows[next]?.focus();
        rows[next]?.scrollIntoView({ block: 'nearest' });
      } else if (/^[1-9]$/.test(key)) {
        const cand = s.candidates[Number(key) - 1];
        if (!cand || s.isParsing) return;
        e.preventDefault();
        submitRef.current(s.lastTranscript, cand.symbol);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [startRecording, stopRecording]);

  const status = isRecording
    ? 'Listening: speak one order, then press stop.'
    : d.isParsing
      ? 'Interpreting…'
      : d.drafts.length > 0
        ? 'Review each draft. Each one is confirmed on its own.'
        : 'Press M to speak, or / to type an order.';

  let candidateNo = 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#07090d] text-slate-200 antialiased">
      {/* Top bar */}
      <header className="sticky top-0 z-20 shadow-[0_1px_0_0_rgb(30_41_59)]">
        <div className="flex items-center justify-between gap-4 bg-slate-950 px-4 py-2">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="flex h-7 w-7 items-center justify-center rounded-sm bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/50">
              <MicIcon className="h-4 w-4" />
            </span>
            <h1 className="font-mono text-sm font-bold tracking-[0.08em] text-slate-50">
              SILEXX<span className="text-slate-400">/</span>VOICE <span className="font-sans text-xs font-medium tracking-normal text-slate-400">Order Entry</span>
            </h1>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">Trader</span>
            <span className="font-mono font-semibold text-slate-100">{userId}</span>
            <button type="button" onClick={onSignOut} className={BTN_GHOST}>
              Sign out
            </button>
          </div>
        </div>
        <StatusStrip availability={d.availability} drafts={d.drafts} />
        {/* Persistent safety banner (INV-1). */}
        <p className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-400/10 px-4 py-1 text-xs text-amber-200">
          <span className="rounded-sm bg-amber-400 px-1.5 py-px font-mono text-[10px] font-bold tracking-wider text-slate-950">DRAFTS ONLY</span>
          Orders are never submitted automatically. You review and submit every order yourself in Silexx.
        </p>
      </header>

      <div className="grid flex-1 grid-cols-1 gap-px bg-slate-800 lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* Left: order entry + prompts + key map */}
        <aside className="flex flex-col bg-[#0b0e14] pb-16">
          <section aria-label="Order input">
            <PanelTitle
              right={
                <span className="font-mono text-[10px] text-slate-400">
                  {isRecording ? <span className="text-red-300">● REC</span> : d.isParsing ? <span className="text-sky-300">PARSING</span> : 'READY'}
                </span>
              }
            >
              Order entry
            </PanelTitle>
            <div className="space-y-2.5 p-3">
              <div className="flex items-center gap-3">
                <MicButton isRecording={isRecording} isLoading={d.isParsing} onStart={startRecording} onStop={stopRecording} />
                <p aria-live="polite" className="text-xs font-medium text-slate-300">
                  {status}
                </p>
              </div>
              {speechError && (
                <p role="alert" className="rounded-sm border-l-2 border-red-500 bg-red-500/15 px-2 py-1.5 text-xs font-medium text-red-200">
                  Microphone error: {speechError}. You can type the order instead.
                </p>
              )}
              <div>
                <p className="mb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">You said</p>
                <div role="log" aria-live="polite" aria-label="Live transcript" className="min-h-[3rem] rounded-sm border border-slate-700 bg-black/50 px-2.5 py-2 font-mono text-sm text-slate-100">
                  {transcript ? (
                    <span>&ldquo;{transcript}&rdquo;</span>
                  ) : isRecording ? (
                    <span className="flex items-center gap-2 text-slate-300">
                      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red-500 animate-pulse motion-reduce:animate-none" />
                      Listening…
                    </span>
                  ) : (
                    <span className="select-none text-slate-400">Transcript will appear here…</span>
                  )}
                </div>
              </div>
              <form
                aria-label="Type an order"
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim()) {
                    submit(text.trim());
                    setText('');
                  }
                }}
              >
                <label htmlFor="a-order-text" className="sr-only">
                  Order text
                </label>
                <div className="relative min-w-0 flex-1">
                  <span aria-hidden="true" className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-mono text-sm text-sky-400">
                    &gt;
                  </span>
                  <input
                    id="a-order-text"
                    ref={inputRef}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()}
                    placeholder="buy 100 AAPL at 195.50"
                    autoComplete="off"
                    spellCheck={false}
                    aria-keyshortcuts="/"
                    className="w-full rounded-sm border border-slate-600 bg-black/50 py-1.5 pl-6 pr-8 font-mono text-sm text-slate-50 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400"
                  />
                  <kbd aria-hidden="true" className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 ${KBD}`}>
                    /
                  </kbd>
                </div>
                <button
                  type="submit"
                  disabled={d.isParsing || !text.trim()}
                  className={`rounded-sm bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS}`}
                >
                  Draft it
                </button>
              </form>
            </div>
          </section>

          {/* Parser outcomes: clarifications and refusals. */}
          <div aria-live="polite" className="space-y-2 px-3 empty:hidden">
            {d.error && (
              <p role="alert" className="rounded-sm border-l-2 border-red-500 bg-red-500/15 px-2.5 py-2 text-xs font-medium text-red-200">
                {d.error}
              </p>
            )}
            {d.refusals.map((r) => (
              <p key={r.code} role="alert" data-testid="refusal" className="rounded-sm border-l-2 border-red-500 bg-red-500/15 px-2.5 py-2 text-xs text-red-100">
                <span className="font-bold text-red-300">Not drafted. </span>
                {r.message}
              </p>
            ))}
            {d.clarifications.map((c) => (
              <div key={c.code} data-testid="clarification" className="rounded-sm border-l-2 border-amber-400 bg-amber-400/10 px-2.5 py-2 text-xs text-amber-100">
                <p>
                  <span className="font-bold text-amber-300">Clarification needed. </span>
                  {c.message}
                </p>
                {c.candidates && c.candidates.length > 0 && (
                  <div role="group" aria-label="Which symbol did you mean?" className="mt-2 flex flex-col gap-1">
                    {c.candidates.map((cand) => {
                      candidateNo += 1;
                      const n = candidateNo;
                      return (
                        <button
                          key={cand.symbol}
                          type="button"
                          aria-keyshortcuts={n <= 9 ? String(n) : undefined}
                          onClick={() => submit(lastTranscript, cand.symbol)}
                          className={`flex items-center gap-2 rounded-sm bg-slate-900 px-2 py-1.5 text-left ring-1 ring-inset ring-slate-600 hover:bg-slate-800 hover:ring-amber-400/60 ${FOCUS}`}
                        >
                          {n <= 9 && (
                            <kbd aria-hidden="true" className={KBD}>
                              {n}
                            </kbd>
                          )}
                          <span className="font-mono text-sm font-bold text-slate-50">{cand.symbol}</span> <span className="text-slate-300">{cand.name}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>

          <section aria-label="Keyboard shortcuts" className="mt-auto pt-4">
            <PanelTitle>Keys</PanelTitle>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 px-3 py-2 text-[11px]">
              {SHORTCUTS.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-right">
                    <kbd className={KBD}>{k}</kbd>
                  </dt>
                  <dd className="text-slate-300">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="px-3 text-[11px] text-slate-400">Confirm has no shortcut, by design.</p>
          </section>
        </aside>

        {/* Right: the blotter */}
        <main className="flex flex-col bg-[#07090d] pb-16">
          <PanelTitle
            right={
              <span className="font-mono text-[10px] text-slate-400">
                {d.drafts.length} {d.drafts.length === 1 ? 'draft' : 'drafts'}
              </span>
            }
          >
            Draft blotter
          </PanelTitle>
          <p className="sr-only" aria-live="polite">
            {d.drafts.length === 0 ? 'No drafts.' : `${d.drafts.length} ${d.drafts.length === 1 ? 'draft' : 'drafts'} to review.`}
          </p>
          <section ref={blotterRef} aria-label="Drafts" className="space-y-2 p-3">
            {d.drafts.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-slate-700 px-6 py-16 text-center">
                <p className="font-mono text-xs uppercase tracking-[0.16em] text-slate-400">No drafts</p>
                <p className="text-sm text-slate-300">
                  Press <kbd className={KBD}>M</kbd> and speak one order, or press <kbd className={KBD}>/</kbd> and type it.
                </p>
                <p className="text-xs text-slate-400">Each draft is read back in plain English and must be confirmed on its own.</p>
              </div>
            )}
            {d.drafts.map((draft, i) => (
              <DraftRow
                key={draft.id}
                index={i}
                draft={draft}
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
            ))}
          </section>
        </main>
      </div>
    </div>
  );
}
