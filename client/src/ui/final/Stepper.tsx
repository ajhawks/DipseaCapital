import type { Step, StepStatus } from './lifecycle.ts';

const DOT: Record<StepStatus, string> = {
  done: 'bg-indigo-600 text-white ring-indigo-600',
  current: 'bg-white text-indigo-700 ring-2 ring-indigo-600',
  todo: 'bg-white text-stone-500 ring-stone-300',
  attention: 'bg-amber-400 text-amber-950 ring-amber-500',
  blocked: 'bg-red-600 text-white ring-red-600',
  off: 'bg-stone-100 text-stone-500 ring-stone-300',
};

const LABEL: Record<StepStatus, string> = {
  done: 'text-stone-900',
  current: 'text-indigo-700',
  todo: 'text-stone-500',
  attention: 'text-amber-800',
  blocked: 'text-red-700',
  off: 'text-stone-500',
};

function Glyph({ status, n }: { status: StepStatus; n: number }) {
  if (status === 'done') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className="h-3 w-3">
        <path fillRule="evenodd" d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.58l7.3-7.3a1 1 0 0 1 1.4 0Z" clipRule="evenodd" />
      </svg>
    );
  }
  if (status === 'attention' || status === 'blocked') return <span aria-hidden="true">!</span>;
  if (status === 'off') return <span aria-hidden="true">–</span>;
  return <span aria-hidden="true">{n}</span>;
}

/** The card's lifecycle: drafted → reviewed → confirmed → in Silexx. Presentation only. */
export default function Stepper({ steps }: { steps: Step[] }) {
  return (
    <ol aria-label="Draft progress" className="grid grid-cols-4">
      {steps.map((s, i) => {
        const next = steps[i + 1];
        return (
          <li key={s.label} className="relative flex min-w-0 flex-col items-center gap-1" aria-current={s.status === 'current' ? 'step' : undefined}>
            {next && (
              <span
                aria-hidden="true"
                className={`absolute left-[calc(50%+1rem)] right-[calc(-50%+1rem)] top-3 h-0.5 rounded-full ${s.status === 'done' && (next.status === 'done' || next.status === 'current') ? 'bg-indigo-600' : 'bg-stone-200'}`}
              />
            )}
            <span className={`relative flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold ring-1 ring-inset ${DOT[s.status]}`}>
              <Glyph status={s.status} n={i + 1} />
            </span>
            <span className={`text-center text-xs font-semibold leading-tight ${LABEL[s.status]}`}>
              {s.label}
              <span className="sr-only">: {s.note}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}
