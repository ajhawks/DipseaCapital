import { useEffect, useRef, useState } from 'react';
import { useVoiceCapture } from '../../hooks/useVoiceCapture.ts';
import { useDrafts } from '../../hooks/useDrafts.ts';
import { MicIcon, SpinnerIcon, StopIcon } from '../../components/icons.tsx';
import type { WorkspaceProps } from '../types.ts';
import DraftCard from './DraftCard.tsx';

/**
 * Variant B, "clean cards" (S3.8): a calm, light screen. One composer at the top,
 * then one card per draft with its lifecycle drawn as a step indicator.
 */

const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2';

function ShieldIcon({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className={className}>
      <path
        fillRule="evenodd"
        d="M10 1.94a1 1 0 0 1 .63.22c1.83 1.47 4 2.4 6.27 2.67a1 1 0 0 1 .88 1C17.73 12.3 14.6 16.8 10.36 18.43a1 1 0 0 1-.72 0C5.4 16.8 2.27 12.3 2.22 5.83a1 1 0 0 1 .88-1A12.4 12.4 0 0 0 9.37 2.16a1 1 0 0 1 .63-.22Zm3.2 6.27a.75.75 0 0 0-1.15-.96L9.2 10.67 7.9 9.4a.75.75 0 1 0-1.06 1.06l1.88 1.88a.75.75 0 0 0 1.11-.05l3.37-4.08Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function Header({ userId, onSignOut }: WorkspaceProps) {
  return (
    <header className="border-b border-stone-200/80 bg-white/90 backdrop-blur">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-8 py-4">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-indigo-600 text-white">
            <MicIcon className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-stone-900">Voice Order Entry</h1>
            <p className="text-sm text-stone-500">Drafts for Silexx</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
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
        </div>
      </div>
    </header>
  );
}

/** Persistent, always-visible statement of what this app does not do. */
function SafetyBanner() {
  return (
    <div className="flex items-start gap-3 rounded-2xl bg-indigo-50 px-5 py-4 text-indigo-950 ring-1 ring-inset ring-indigo-100">
      <ShieldIcon className="mt-0.5 h-5 w-5 shrink-0 text-indigo-600" />
      <p className="text-base">
        <span className="font-semibold">Drafts only.</span> Orders are never submitted automatically: this app prepares drafts, and you
        review and submit every order yourself in Silexx.
      </p>
    </div>
  );
}

function Composer({
  isRecording,
  isParsing,
  transcript,
  speechError,
  status,
  onStart,
  onStop,
  onSubmit,
}: {
  isRecording: boolean;
  isParsing: boolean;
  transcript: string;
  speechError: string | null;
  status: string;
  onStart: () => void;
  onStop: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <section aria-label="Order input" className="rounded-3xl bg-white p-6 shadow-[0_1px_2px_rgb(28_25_23/0.05),0_12px_32px_-12px_rgb(28_25_23/0.12)] ring-1 ring-stone-200/80">
      <h2 className="text-sm font-semibold text-stone-500">New order</h2>
      <form
        aria-label="Type an order"
        className="mt-3 flex items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) {
            onSubmit(text.trim());
            setText('');
          }
        }}
      >
        <div className="flex min-w-0 flex-1 items-center rounded-2xl bg-stone-50 ring-1 ring-inset ring-stone-200 focus-within:bg-white focus-within:ring-2 focus-within:ring-indigo-500">
          <label htmlFor="order-text" className="sr-only">
            Order text
          </label>
          <input
            id="order-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Type an order, e.g. buy 100 AAPL at 195.50"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent px-5 py-4 text-lg text-stone-900 placeholder:text-stone-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={isRecording ? onStop : onStart}
            disabled={isParsing}
            aria-label={isRecording ? 'Stop recording' : 'Start recording'}
            aria-pressed={isRecording}
            className={[
              'relative mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition',
              FOCUS,
              isParsing
                ? 'cursor-not-allowed bg-stone-200 text-stone-500'
                : isRecording
                  ? 'bg-red-600 text-white hover:bg-red-700'
                  : 'bg-white text-indigo-700 ring-1 ring-stone-300 hover:bg-indigo-50',
            ].join(' ')}
          >
            {isRecording && <span aria-hidden="true" className="absolute inset-0 rounded-full bg-red-500 opacity-30 animate-ping motion-reduce:animate-none" />}
            <span className="relative">
              {isParsing ? <SpinnerIcon className="h-5 w-5" /> : isRecording ? <StopIcon className="h-5 w-5" /> : <MicIcon className="h-5 w-5" />}
            </span>
          </button>
        </div>
        <button
          type="submit"
          disabled={isParsing || !text.trim()}
          className={`rounded-2xl bg-indigo-600 px-6 py-4 text-base font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-500 disabled:shadow-none ${FOCUS}`}
        >
          Draft it
        </button>
      </form>

      {(isRecording || transcript) && (
        <div role="log" aria-live="polite" aria-label="Live transcript" className="mt-4 rounded-2xl bg-stone-50 px-5 py-3 text-base text-stone-800">
          <span className="text-sm font-medium text-stone-500">You said </span>
          {transcript ? (
            <span className="italic">&ldquo;{transcript}&rdquo;</span>
          ) : (
            <span className="inline-flex items-center gap-2 text-stone-500">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-red-500 animate-pulse motion-reduce:animate-none" />
              Listening…
            </span>
          )}
        </div>
      )}

      <p aria-live="polite" className="mt-3 text-sm text-stone-600">
        {status}
      </p>
      {speechError && (
        <p role="alert" className="mt-2 text-sm font-medium text-red-700">
          Microphone error: {speechError}. You can type the order instead.
        </p>
      )}
    </section>
  );
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center rounded-3xl border-2 border-dashed border-stone-200 px-8 py-14 text-center">
      <svg aria-hidden="true" viewBox="0 0 96 72" className="h-20 w-28">
        <rect x="14" y="14" width="68" height="48" rx="10" className="fill-stone-100" />
        <rect x="6" y="6" width="68" height="48" rx="10" className="fill-white stroke-stone-300" strokeWidth="2" />
        <rect x="16" y="18" width="34" height="5" rx="2.5" className="fill-indigo-200" />
        <rect x="16" y="29" width="48" height="4" rx="2" className="fill-stone-200" />
        <rect x="16" y="38" width="40" height="4" rx="2" className="fill-stone-200" />
      </svg>
      <h2 className="mt-5 text-xl font-semibold text-stone-900">No drafts yet</h2>
      <p className="mt-2 max-w-md text-base text-stone-600">
        Say or type one order above. It becomes a draft card here that you read, check and confirm before anything goes to Silexx.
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

export default function CardsWorkspace({ userId, onSignOut }: WorkspaceProps) {
  const { isRecording, transcript, error: speechError, startRecording, stopRecording } = useVoiceCapture();
  const d = useDrafts();
  // Remember the last utterance so a symbol choice can re-parse it with an override.
  const [lastTranscript, setLastTranscript] = useState('');

  const submit = (text: string, symbolOverride?: string) => {
    setLastTranscript(text);
    void d.submitTranscript(text, symbolOverride);
  };

  // Web Speech fires onend asynchronously after stop(); submit when recording flips off.
  const wasRecordingRef = useRef(false);
  useEffect(() => {
    if (wasRecordingRef.current && !isRecording && transcript.trim()) submit(transcript);
    wasRecordingRef.current = isRecording;
  }, [isRecording, transcript]); // `submit` is recreated each render; including it would re-fire the effect.

  const status = isRecording
    ? 'Listening: speak one order, then press stop.'
    : d.isParsing
      ? 'Interpreting…'
      : d.drafts.length > 0
        ? 'Review each draft below. Each one is confirmed on its own.'
        : 'Type an order, or press the microphone and speak it.';

  const hasPrompts = Boolean(d.error) || d.refusals.length > 0 || d.clarifications.length > 0;

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900 antialiased">
      <Header userId={userId} onSignOut={onSignOut} />
      <main className="mx-auto max-w-5xl space-y-8 px-8 pb-28 pt-10">
        <SafetyBanner />

        <Composer
          isRecording={isRecording}
          isParsing={d.isParsing}
          transcript={transcript}
          speechError={speechError}
          status={status}
          onStart={startRecording}
          onStop={stopRecording}
          onSubmit={(t) => submit(t)}
        />

        <div aria-live="polite" className={hasPrompts ? 'space-y-4' : undefined}>
          {d.error && (
            <p role="alert" className="rounded-2xl bg-red-50 px-5 py-4 text-base font-medium text-red-900 ring-1 ring-inset ring-red-200">
              {d.error}
            </p>
          )}
          {d.refusals.map((r) => (
            <div key={r.code} role="alert" data-testid="refusal" className="rounded-3xl bg-white px-6 py-5 ring-1 ring-inset ring-red-200">
              <p className="text-base text-stone-800">
                <span className="mr-2 inline-block rounded-full bg-red-50 px-2.5 py-0.5 text-sm font-semibold text-red-800">Not drafted. </span>
                {r.message}
              </p>
            </div>
          ))}
          {d.clarifications.map((c) => (
            <div key={c.code} data-testid="clarification" className="rounded-3xl bg-white px-6 py-5 ring-1 ring-inset ring-amber-300">
              <p className="text-base text-stone-800">
                <span className="mr-2 inline-block rounded-full bg-amber-50 px-2.5 py-0.5 text-sm font-semibold text-amber-900">Clarification needed. </span>
                {c.message}
              </p>
              {c.candidates && c.candidates.length > 0 && (
                <div role="group" aria-label="Which symbol did you mean?" className="mt-4 flex flex-wrap gap-3">
                  {c.candidates.map((cand) => (
                    <button
                      key={cand.symbol}
                      type="button"
                      onClick={() => submit(lastTranscript, cand.symbol)}
                      className={`flex flex-col items-start rounded-2xl bg-stone-50 px-5 py-3 text-left ring-1 ring-inset ring-stone-200 transition hover:bg-indigo-50 hover:ring-indigo-300 ${FOCUS}`}
                    >
                      <span className="text-lg font-bold text-stone-900">{cand.symbol}</span>
                      <span className="text-sm text-stone-600">{cand.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <section aria-labelledby="b-drafts-heading" className="space-y-5">
          <h2 id="b-drafts-heading" className="text-lg font-semibold text-stone-900">
            Drafts
            {d.drafts.length > 0 && <span className="ml-2 text-base font-medium text-stone-500">{d.drafts.length}</span>}
          </h2>
          {d.drafts.length === 0 && !d.isParsing ? (
            <EmptyState />
          ) : (
            d.drafts.map((draft) => (
              <DraftCard
                key={draft.id}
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
            ))
          )}
        </section>
      </main>
    </div>
  );
}
