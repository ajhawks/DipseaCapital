import { useEffect, useState } from 'react';
import { ApiRequestError, fetchPendingSignIn, GOOGLE_SIGN_IN_URL, submitMfaCode } from '../services/api';
import { BrandMark, FOCUS } from './AppHeader.tsx';
import { ShieldIcon } from './icons.tsx';

type Step =
  | { kind: 'loading' }
  | { kind: 'start' }
  | { kind: 'mfa'; email: string }
  | { kind: 'enroll'; email: string; qrDataUrl: string; secret: string }
  | { kind: 'backup'; codes: string[] };

const INPUT =
  'w-full rounded-2xl bg-stone-50 px-4 py-3 text-base text-stone-900 ring-1 ring-inset ring-stone-200 transition focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500';
const BUTTON = `w-full rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-500 ${FOCUS}`;

/** Messages for the reasons the server puts in `?signin_error=` after Google. */
const SIGN_IN_ERRORS: Record<string, string> = {
  wrong_domain: 'Use your Dipsea Capital Google account. Personal and other accounts can’t sign in.',
  not_allowed: 'This account hasn’t been given access. Ask an administrator to add you.',
  locked: 'Too many wrong codes. Try again in 15 minutes, or ask an administrator to unlock you.',
  expired: 'That sign-in took too long or was opened in another window. Please try again.',
  cancelled: 'Google sign-in was cancelled.',
  google_failed: 'Google sign-in could not be completed. Please try again.',
  unavailable: 'Google sign-in isn’t set up on this server yet.',
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="h-5 w-5" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

/**
 * Sign-in: Google (company account) → 6-digit authenticator code. First sign-in
 * enrolls the authenticator by QR and shows one-time backup codes once.
 */
export default function SignIn({ notice, onSignedIn }: { notice: string | null; onSignedIn: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Coming back from Google: either an error reason in the URL, or a pending sign-in on the server.
    const params = new URLSearchParams(window.location.search);
    const reason = params.get('signin_error');
    if (reason) {
      setError(SIGN_IN_ERRORS[reason] ?? SIGN_IN_ERRORS['google_failed'] ?? null);
      params.delete('signin_error');
      const rest = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''));
    }
    fetchPendingSignIn()
      .then((p) => setStep(p.next === 'enroll' && p.enrollment ? { kind: 'enroll', email: p.email, ...p.enrollment } : { kind: 'mfa', email: p.email }))
      .catch(() => setStep({ kind: 'start' }));
  }, []);

  function submitCode(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    submitMfaCode(code)
      .then((r) => (r.backupCodes?.length ? setStep({ kind: 'backup', codes: r.backupCodes }) : onSignedIn()))
      .catch((err: unknown) => {
        if (err instanceof ApiRequestError && err.code === 'SESSION_EXPIRED') setStep({ kind: 'start' });
        setError(err instanceof Error ? err.message : 'Sign-in failed.');
      })
      .finally(() => setBusy(false));
  }

  return (
    <div className="w-full max-w-md space-y-6 rounded-3xl bg-white p-8 sm:p-10 shadow-[0_1px_2px_rgb(28_25_23/0.05),0_12px_32px_-12px_rgb(28_25_23/0.12)] ring-1 ring-stone-200/80">
      <div className="flex flex-col items-center text-center">
        <BrandMark size="lg" />
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-stone-900">Silexx Voice Order Entry</h1>
        <p className="mt-4 flex w-full items-center gap-2.5 rounded-2xl text-left bg-indigo-50 px-4 py-2.5 text-sm text-indigo-950 ring-1 ring-inset ring-indigo-100">
          <ShieldIcon className="h-4 w-4 shrink-0 text-indigo-600" />
          Drafts only. Orders are never submitted automatically.
        </p>
      </div>

      {notice && (
        <p role="status" className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-inset ring-amber-200">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm font-medium text-red-900 ring-1 ring-inset ring-red-200">
          {error}
        </p>
      )}

      {step.kind === 'loading' && <div className="h-11" aria-busy="true" />}

      {step.kind === 'start' && (
        <div className="space-y-3">
          <a
            href={GOOGLE_SIGN_IN_URL}
            className={`flex w-full items-center justify-center gap-3 rounded-full bg-white px-5 py-3 text-base font-semibold text-stone-800 shadow-sm ring-1 ring-inset ring-stone-300 transition hover:bg-stone-50 ${FOCUS}`}
          >
            <GoogleMark />
            Sign in with Google
          </a>
          <p className="text-center text-sm text-stone-500">Use your @dipseacapital.com account. You’ll then enter a code from your authenticator app.</p>
        </div>
      )}

      {step.kind === 'enroll' && (
        <div className="space-y-3 text-center">
          <h2 className="text-lg font-semibold text-stone-900">Set up your authenticator</h2>
          <p className="text-sm text-stone-600">
            Signed in with Google as <span className="whitespace-nowrap font-medium text-stone-900">{step.email}</span>. Scan this with Google Authenticator,
            Microsoft Authenticator or a similar app, then enter the 6-digit code it shows.
          </p>
          <img src={step.qrDataUrl} alt="Authenticator setup QR code" className="mx-auto h-44 w-44 rounded-2xl bg-white p-2 ring-1 ring-stone-200" />
          <details className="text-sm text-stone-500">
            <summary className={`cursor-pointer rounded ${FOCUS}`}>Can't scan? Enter this key instead</summary>
            <code className="mt-2 block break-all rounded-xl bg-stone-50 px-3 py-2 font-mono text-stone-800 ring-1 ring-stone-200">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          </details>
        </div>
      )}

      {(step.kind === 'mfa' || step.kind === 'enroll') && (
        <form onSubmit={submitCode} className="space-y-4" aria-label="Authenticator code">
          {step.kind === 'mfa' && (
            <p className="text-center text-sm text-stone-600">
              Signed in with Google as <span className="whitespace-nowrap font-medium text-stone-900">{step.email}</span>.
            </p>
          )}
          <div className="space-y-1.5">
            <label htmlFor="code" className="block text-sm font-medium text-stone-700">
              {step.kind === 'mfa' ? 'Code from your authenticator app' : '6-digit code'}
            </label>
            <input
              id="code"
              name="code"
              required
              autoComplete="one-time-code"
              maxLength={16}
              autoFocus
              className={`${INPUT} text-center font-mono text-xl tracking-[0.3em]`}
            />
            {step.kind === 'mfa' && <p className="text-sm text-stone-500">Lost your phone? Enter one of your backup codes instead.</p>}
          </div>
          <button type="submit" disabled={busy} className={BUTTON}>Verify</button>
          <a href={GOOGLE_SIGN_IN_URL} className={`block w-full rounded-full py-1 text-center text-sm text-stone-500 hover:text-stone-800 ${FOCUS}`}>
            Use a different Google account
          </a>
        </form>
      )}

      {step.kind === 'backup' && (
        <div className="space-y-4">
          <h2 className="text-lg font-semibold text-stone-900">Save your backup codes</h2>
          <p className="text-sm text-stone-600">
            If you lose your phone, each of these codes signs you in once. They won’t be shown again. Store them somewhere safe, such as a
            password manager.
          </p>
          <ul className="grid grid-cols-2 gap-2 rounded-2xl bg-stone-50 p-4 font-mono text-sm text-stone-800 ring-1 ring-inset ring-stone-200" aria-label="Backup codes">
            {step.codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <button type="button" className={BUTTON} onClick={onSignedIn}>
            I’ve saved these codes
          </button>
        </div>
      )}
    </div>
  );
}
