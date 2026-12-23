import { useCallback, useEffect, useState } from 'react';
import SignIn from './components/SignIn.tsx';
import Workspace from './ui/index.tsx';
import { fetchSession, logout, setSessionEndedHandler } from './services/api';

type Auth = { kind: 'checking' } | { kind: 'signedOut'; notice: string | null } | { kind: 'signedIn'; userId: string };

export default function App() {
  const [auth, setAuth] = useState<Auth>({ kind: 'checking' });

  const checkSession = useCallback(() => {
    fetchSession()
      .then((s) => setAuth({ kind: 'signedIn', userId: s.userId }))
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

  return <Workspace userId={auth.userId} onSignOut={() => void handleSignOut()} />;
}
