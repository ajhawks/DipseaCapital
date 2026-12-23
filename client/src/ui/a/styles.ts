/** Shared class strings for variant A (dense dark trading terminal). */

/** Visible focus ring that reads on near-black surfaces. */
export const FOCUS =
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950';

const BTN = `inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-semibold tracking-wide transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS}`;

/** Neutral action: edit, cancel, reconcile. */
export const BTN_GHOST = `${BTN} bg-slate-800 text-slate-200 ring-1 ring-inset ring-slate-600 hover:bg-slate-700 hover:text-white`;

/** Non-confirm primary action (send / retry handoff). */
export const BTN_ACTION = `${BTN} bg-sky-500 text-slate-950 hover:bg-sky-400`;

/** Confirm takes the side's colour, like a buy/sell ticket. Both pass AA for their text colour. */
const CONFIRM_DISABLED = 'disabled:bg-slate-800 disabled:text-slate-400 disabled:opacity-100 disabled:ring-1 disabled:ring-inset disabled:ring-slate-700';
export const BTN_CONFIRM = {
  BUY: `${BTN} bg-emerald-500 text-slate-950 hover:bg-emerald-400 ${CONFIRM_DISABLED}`,
  SELL: `${BTN} bg-red-600 text-white hover:bg-red-500 ${CONFIRM_DISABLED}`,
} as const;

export const INPUT = `mt-0.5 w-full rounded border border-slate-600 bg-slate-950 px-2 py-1 font-mono text-sm text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none focus:ring-1 focus:ring-sky-400`;

export const LABEL = 'block text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400';

/** Keyboard hint chip. Inside buttons it is aria-hidden so it never changes the accessible name. */
export const KBD = 'rounded border border-slate-600 bg-slate-800 px-1 font-mono text-[10px] font-semibold leading-4 text-slate-300';
