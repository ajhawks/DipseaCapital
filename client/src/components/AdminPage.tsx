import { useCallback, useEffect, useState } from 'react';
import type { AdminUser } from '@silexx/shared';
import { addUser, adminAction, fetchUsers, resetKillSwitch } from '../services/api';
import AppHeader, { FOCUS } from './AppHeader.tsx';

const INPUT =
  'rounded-2xl bg-stone-50 px-4 py-2.5 text-base text-stone-900 ring-1 ring-inset ring-stone-200 placeholder:text-stone-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500';
const BTN = `rounded-full px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const ROW_BTN = `rounded-full px-3 py-1.5 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;
const CARD = 'rounded-3xl bg-white p-6 shadow-[0_1px_2px_rgb(28_25_23/0.05),0_12px_32px_-12px_rgb(28_25_23/0.12)] ring-1 ring-stone-200/80';

/**
 * Admin page (S4.1): who can sign in. Every change asks for a fresh code from
 * the admin's own authenticator app (step-up), and the server audits it.
 */
export default function AdminPage({ me, onBack }: { me: string; onBack: () => void }) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetchUsers()
      .then((r) => setUsers(r.users))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not load users.'));
  }, []);
  useEffect(load, [load]);

  async function run(label: string, work: () => Promise<{ users?: AdminUser[] } | { ok: true }>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await work();
      if ('users' in r && r.users) setUsers(r.users);
      setMessage(label);
      setCode(''); // each code works once
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That didn’t work.');
    } finally {
      setBusy(false);
    }
  }

  function submitAdd(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email') ?? '').trim();
    void run(`Added ${email}. They can now sign in with Google.`, () => addUser(email, data.get('isAdmin') === 'on', code)).then(() => form.reset());
  }

  function submitKill(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const note = String(new FormData(e.currentTarget).get('note') ?? '');
    void run('Kill switch reset. Silexx handoff is available again.', () => resetKillSwitch(note, code));
  }

  return (
    <div className="min-h-screen bg-stone-50 text-stone-900 antialiased">
      <AppHeader title="Admin · Users and safety" subtitle="Voice Order Entry">
        <button
          type="button"
          onClick={onBack}
          className={`rounded-full px-4 py-2 text-sm font-semibold text-stone-600 transition hover:bg-stone-100 hover:text-stone-900 ${FOCUS}`}
        >
          Back to orders
        </button>
      </AppHeader>
      <main className="mx-auto max-w-5xl space-y-6 px-6 pb-24 pt-10">
        <section className={CARD}>
          <label htmlFor="stepup" className="block text-base font-semibold text-stone-900">
            Authenticator code
          </label>
          <p className="mb-3 mt-1 text-sm text-stone-500">Every change below needs a current code from your authenticator app. Each code works once.</p>
          <input
            id="stepup"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            className={`${INPUT} w-44 text-center font-mono text-lg tracking-[0.3em]`}
          />
        </section>

        {error && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-base font-medium text-red-900 ring-1 ring-inset ring-red-200">{error}</p>}
        {message && <p role="status" className="rounded-2xl bg-emerald-50 px-4 py-3 text-base text-emerald-900 ring-1 ring-inset ring-emerald-200">{message}</p>}

        <section className={CARD}>
          <h2 className="mb-4 text-base font-semibold text-stone-900">Add a person</h2>
          <form onSubmit={submitAdd} className="flex flex-wrap items-center gap-3" aria-label="Add a person">
            <label htmlFor="new-email" className="sr-only">Company email</label>
            <input id="new-email" name="email" type="email" required placeholder="name@dipseacapital.com" className={`${INPUT} min-w-64 flex-1`} />
            <label className="flex items-center gap-2 text-sm text-stone-700">
              <input type="checkbox" name="isAdmin" className="h-4 w-4 accent-indigo-600" /> Administrator
            </label>
            <button type="submit" disabled={busy || code.length < 6} className={`${BTN} bg-indigo-600 text-white shadow-sm hover:bg-indigo-700`}>
              Add
            </button>
          </form>
        </section>

        <section className="overflow-hidden rounded-3xl bg-white shadow-[0_1px_2px_rgb(28_25_23/0.05),0_12px_32px_-12px_rgb(28_25_23/0.12)] ring-1 ring-stone-200/80">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">People who can sign in</caption>
            <thead className="bg-stone-50 text-xs font-medium text-stone-500">
              <tr>
                <th className="px-5 py-3">Person</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Last sign-in</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {users.map((u) => (
                <tr key={u.email}>
                  <td className="px-5 py-3 font-medium text-stone-900">
                    {u.email} {u.isAdmin && <span className="ml-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-semibold text-indigo-800 ring-1 ring-inset ring-indigo-200">admin</span>}
                  </td>
                  <td className="px-5 py-3 text-stone-600">
                    {u.disabled ? 'Disabled' : u.locked ? 'Locked' : u.enrolled ? 'Active' : 'Not set up yet'}
                  </td>
                  <td className="px-5 py-3 text-stone-500">{u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString() : '—'}</td>
                  <td className="space-x-1 whitespace-nowrap px-5 py-3 text-right">
                    {u.locked && (
                      <button type="button" disabled={busy || code.length < 6} className={`${ROW_BTN} text-stone-700 ring-1 ring-inset ring-stone-300 hover:bg-stone-50`}
                        onClick={() => void run(`Unlocked ${u.email}.`, () => adminAction(u.email, 'unlock', code))}>Unlock</button>
                    )}
                    {u.enrolled && (
                      <button type="button" disabled={busy || code.length < 6} className={`${ROW_BTN} text-stone-700 ring-1 ring-inset ring-stone-300 hover:bg-stone-50`}
                        onClick={() => void run(`${u.email} will set up a new authenticator at next sign-in.`, () => adminAction(u.email, 'reset-mfa', code))}>
                        Reset authenticator
                      </button>
                    )}
                    {u.email !== me && (
                      <button type="button" disabled={busy || code.length < 6} className={`${ROW_BTN} ${u.disabled ? 'text-stone-700' : 'text-red-700'} ring-1 ring-inset ring-stone-300 hover:bg-stone-50`}
                        onClick={() => void run(`${u.disabled ? 'Enabled' : 'Disabled'} ${u.email}.`, () => adminAction(u.email, 'disable', code, { disabled: !u.disabled }))}>
                        {u.disabled ? 'Enable' : 'Disable'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className={CARD}>
          <h2 className="text-base font-semibold text-stone-900">Silexx kill switch</h2>
          <p className="mb-4 mt-1 text-sm text-stone-500">
            The kill switch trips automatically if Silexx ever shows a ticket as already submitted. Reset it only after investigating.
          </p>
          <form onSubmit={submitKill} className="flex flex-wrap items-center gap-3" aria-label="Reset kill switch">
            <label htmlFor="kill-note" className="sr-only">What was investigated</label>
            <input id="kill-note" name="note" required minLength={5} placeholder="What was investigated and resolved" className={`${INPUT} min-w-64 flex-1`} />
            <button type="submit" disabled={busy || code.length < 6} className={`${BTN} bg-white text-amber-900 ring-1 ring-inset ring-amber-300 hover:bg-amber-50`}>
              Reset kill switch
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
