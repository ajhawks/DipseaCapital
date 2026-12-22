import { useState } from 'react';
import type { LoginResponse } from '@silexx/shared';
import { ApiRequestError, login, submitMfaCode } from '../services/api';

type Step = { kind: 'password' } | { kind: 'mfa' } | { kind: 'enroll'; qrDataUrl: string; secret: string };

const INPUT =
  'w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm shadow-sm transition-shadow focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500';
const BUTTON =
  'w-full rounded-lg bg-gradient-to-b from-blue-500 to-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-md shadow-blue-600/25 transition hover:from-blue-600 hover:to-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60';

/** Two-step sign-in: password, then a 6-digit code from an authenticator app (enrolled by QR on first sign-in). */
export default function SignIn({ notice, onSignedIn }: { notice: string | null; onSignedIn: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run<T>(work: () => Promise<T>, then: (r: T) => void) {
    setBusy(true);
    setError(null);
    try {
      then(await work());
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'SESSION_EXPIRED') setStep({ kind: 'password' });
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  function submitPassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void run(
      () => login(String(data.get('username') ?? ''), String(data.get('password') ?? '')),
      (r: LoginResponse) =>
        setStep(r.next === 'enroll' && r.enrollment ? { kind: 'enroll', ...r.enrollment } : { kind: 'mfa' }),
    );
  }

  function submitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code') ?? '').replace(/\s/g, '');
    void run(() => submitMfaCode(code), onSignedIn);
  }

  return (
    <div className="w-full max-w-sm space-y-5 rounded-2xl bg-white p-8 shadow-card ring-1 ring-slate-900/5">
      <div className="text-center">
        <h1 className="text-xl font-bold tracking-tight text-slate-900">Silexx Voice Order Entry</h1>
        <p className="mt-1 text-sm text-slate-500">Drafts only. Orders are never submitted automatically.</p>
      </div>

      {notice && (
        <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-600/20">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800 ring-1 ring-red-600/20">
          {error}
        </p>
      )}

      {step.kind === 'password' && (
        <form onSubmit={submitPassword} className="space-y-4" aria-label="Sign in">
          <div className="space-y-1.5">
            <label htmlFor="username" className="block text-sm font-medium text-slate-700">Username</label>
            <input id="username" name="username" required autoComplete="username" className={INPUT} />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="password" className="block text-sm font-medium text-slate-700">Password</label>
            <input id="password" name="password" type="password" required autoComplete="current-password" className={INPUT} />
          </div>
          <button type="submit" disabled={busy} className={BUTTON}>Continue</button>
        </form>
      )}

      {step.kind === 'enroll' && (
        <div className="space-y-3 text-center">
          <h2 className="text-sm font-semibold text-slate-900">Set up your authenticator</h2>
          <p className="text-sm text-slate-600">
            Scan this with Google Authenticator, Microsoft Authenticator or a similar app, then enter the 6-digit code it shows.
          </p>
          <img src={step.qrDataUrl} alt="Authenticator setup QR code" className="mx-auto h-44 w-44" />
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">Can't scan? Enter this key instead</summary>
            <code className="mt-1 block break-all font-mono text-slate-700">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </details>
        </div>
      )}

      {(step.kind === 'mfa' || step.kind === 'enroll') && (
        <form onSubmit={submitCode} className="space-y-4" aria-label="Authenticator code">
          <div className="space-y-1.5">
            <label htmlFor="code" className="block text-sm font-medium text-slate-700">
              {step.kind === 'mfa' ? 'Code from your authenticator app' : '6-digit code'}
            </label>
            <input
              id="code"
              name="code"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9 ]{6,7}"
              maxLength={7}
              autoFocus
              className={`${INPUT} text-center font-mono text-lg tracking-[0.3em]`}
            />
          </div>
          <button type="submit" disabled={busy} className={BUTTON}>Verify</button>
          <button type="button" className="w-full text-sm text-slate-500 hover:text-slate-700" onClick={() => setStep({ kind: 'password' })}>
            Start over
          </button>
        </form>
      )}
    </div>
  );
}
