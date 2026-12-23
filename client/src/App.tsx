import { useCallback, useEffect, useState } from 'react';
import AdminPage from './components/AdminPage.tsx';
import SignIn from './components/SignIn.tsx';
import Workspace from './ui/index.tsx';
import { fetchSession, logout, setSessionEndedHandler } from './services/api';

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
    <>
      <Workspace userId={auth.userId} onSignOut={() => void handleSignOut()} />
      {auth.isAdmin && (
        <button
          type="button"
          onClick={() => go('admin')}
          className="fixed bottom-3 right-3 z-50 rounded-full bg-black/70 px-3 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-black/85 focus:outline-none focus:ring-2 focus:ring-white"
        >
          Admin
        </button>
      )}
    </>
  );
}
