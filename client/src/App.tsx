import { useCallback, useEffect, useState } from 'react';
import VoiceOrderPanel from './components/VoiceOrderPanel.tsx';
import AdminPage from './components/AdminPage.tsx';
import SignIn from './components/SignIn.tsx';
import { MicIcon } from './components/icons.tsx';
import { fetchSession, logout, setSessionEndedHandler } from './services/api';

function BrandMark() {
  return (
    <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 text-white shadow-lg shadow-blue-600/30">
      <MicIcon className="h-5 w-5" />
    </span>
  );
}

type Auth = { kind: 'checking' } | { kind: 'signedOut'; notice: string | null } | { kind: 'signedIn'; userId: string; isAdmin: boolean };

export default function App() {
  const [auth, setAuth] = useState<Auth>({ kind: 'checking' });
  const [page, setPage] = useState<'orders' | 'admin'>(() => (window.location.pathname === '/admin' ? 'admin' : 'orders'));
  const go = (p: 'orders' | 'admin') => {
    window.history.pushState(null, '', p === 'admin' ? '/admin' : '/');
    setPage(p);
  };

  const checkSession = useCallback(() => {
    fetchSession()
      .then((s) => setAuth({ kind: 'signedIn', userId: s.userId, isAdmin: s.isAdmin }))
      .catch(() => setAuth({ kind: 'signedOut', notice: null }));
  }, []);

  useEffect(() => {
    checkSession();
    // Any request that finds the session gone sends the trader back to sign-in. Drafts live on the server.
    setSessionEndedHandler(() =>
      setAuth({ kind: 'signedOut', notice: 'Your session ended. Your drafts are saved; sign in to continue.' }),
    );
    return () => setSessionEndedHandler(undefined);
  }, [checkSession]);

  async function handleSignOut() {
    await logout().catch(() => undefined);
    setAuth({ kind: 'signedOut', notice: 'Signed out.' });
  }

  if (auth.kind === 'checking') {
    return <div className="min-h-screen bg-slate-50" aria-busy="true" />;
  }

  if (auth.kind === 'signedOut') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-slate-100 via-slate-50 to-blue-50 p-4 antialiased">
        <SignIn notice={auth.notice} onSignedIn={checkSession} />
      </div>
    );
  }

  if (page === 'admin' && auth.isAdmin) return <AdminPage me={auth.userId} onBack={() => go('orders')} />;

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
            <span className="text-sm text-slate-300">{auth.userId}</span>
            <button
              type="button"
              onClick={() => void handleSignOut()}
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
      {auth.isAdmin && (
        <button
          type="button"
          onClick={() => go('admin')}
          className="fixed bottom-3 right-3 z-50 rounded-full bg-black/70 px-3 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-black/85 focus:outline-none focus:ring-2 focus:ring-white"
        >
          Admin
        </button>
      )}
    </div>
  );
}
