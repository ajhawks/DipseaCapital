import VoiceOrderPanel from '../../components/VoiceOrderPanel.tsx';
import { MicIcon } from '../../components/icons.tsx';
import type { WorkspaceProps } from '../types.ts';

function BrandMark() {
  return (
    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-lg shadow-blue-600/30">
      <MicIcon className="h-5 w-5" />
    </span>
  );
}

/** The current design, kept as the baseline while A/B/C are compared. */
export default function ClassicWorkspace({ userId, onSignOut }: WorkspaceProps) {
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-100 via-slate-50 to-blue-50 antialiased">
      <header className="sticky top-0 z-10 bg-slate-900 shadow-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-3.5">
          <div className="flex items-center gap-3">
            <BrandMark />
            <div>
              <h1 className="text-base font-bold leading-tight tracking-tight text-white">Silexx Voice Order Entry</h1>
              <p className="text-xs text-slate-400">Drafts only — orders are never submitted automatically</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-300">{userId}</span>
            <button
              type="button"
              onClick={onSignOut}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white focus:outline-none focus:ring-2 focus:ring-slate-400"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main className="px-6 py-10">
        <VoiceOrderPanel />
      </main>
    </div>
  );
}
