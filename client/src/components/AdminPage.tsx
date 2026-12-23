import { useCallback, useEffect, useState } from 'react';
import type { AdminUser } from '@silexx/shared';
import { addUser, adminAction, fetchUsers, resetKillSwitch } from '../services/api';

const INPUT =
  'rounded-lg border border-slate-300 px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500';
const BTN = 'rounded-lg px-3 py-1.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50';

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
    <div className="min-h-screen bg-slate-50 antialiased">
      <header className="bg-slate-900 shadow-md">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-3.5">
          <h1 className="text-base font-bold text-white">Admin · Users and safety</h1>
          <button type="button" onClick={onBack} className="rounded-md px-3 py-1.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-white">
            Back to orders
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-4xl space-y-6 px-6 py-8">
        <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <label htmlFor="stepup" className="block text-sm font-semibold text-slate-900">
            Authenticator code
          </label>
          <p className="mb-2 text-xs text-slate-500">Every change below needs a current code from your authenticator app. Each code works once.</p>
          <input
            id="stepup"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            className={`${INPUT} w-40 text-center font-mono tracking-[0.3em]`}
          />
        </section>

        {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800 ring-1 ring-red-600/20">{error}</p>}
        {message && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-emerald-600/20">{message}</p>}

        <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">Add a person</h2>
          <form onSubmit={submitAdd} className="flex flex-wrap items-center gap-3" aria-label="Add a person">
            <label htmlFor="new-email" className="sr-only">Company email</label>
            <input id="new-email" name="email" type="email" required placeholder="name@dipseacapital.com" className={`${INPUT} min-w-64 flex-1`} />
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" name="isAdmin" /> Administrator
            </label>
            <button type="submit" disabled={busy || code.length < 6} className={`${BTN} bg-blue-600 text-white hover:bg-blue-700`}>
              Add
            </button>
          </form>
        </section>

        <section className="overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-slate-200">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">People who can sign in</caption>
            <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2">Person</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2">Last sign-in</th>
                <th className="px-4 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.email}>
                  <td className="px-4 py-2 font-medium text-slate-900">
                    {u.email} {u.isAdmin && <span className="ml-1 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">admin</span>}
                  </td>
                  <td className="px-4 py-2 text-slate-600">
                    {u.disabled ? 'Disabled' : u.locked ? 'Locked' : u.enrolled ? 'Active' : 'Not set up yet'}
                  </td>
                  <td className="px-4 py-2 text-slate-500">{u.lastSignInAt ? new Date(u.lastSignInAt).toLocaleString() : '—'}</td>
                  <td className="space-x-1 px-4 py-2 text-right">
                    {u.locked && (
                      <button type="button" disabled={busy || code.length < 6} className={`${BTN} text-slate-700 hover:bg-slate-100`}
                        onClick={() => void run(`Unlocked ${u.email}.`, () => adminAction(u.email, 'unlock', code))}>Unlock</button>
                    )}
                    {u.enrolled && (
                      <button type="button" disabled={busy || code.length < 6} className={`${BTN} text-slate-700 hover:bg-slate-100`}
                        onClick={() => void run(`${u.email} will set up a new authenticator at next sign-in.`, () => adminAction(u.email, 'reset-mfa', code))}>
                        Reset authenticator
                      </button>
                    )}
                    {u.email !== me && (
                      <button type="button" disabled={busy || code.length < 6} className={`${BTN} ${u.disabled ? 'text-slate-700' : 'text-red-700'} hover:bg-slate-100`}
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

        <section className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Silexx kill switch</h2>
          <p className="mb-3 text-xs text-slate-500">
            The kill switch trips automatically if Silexx ever shows a ticket as already submitted. Reset it only after investigating.
          </p>
          <form onSubmit={submitKill} className="flex flex-wrap items-center gap-3" aria-label="Reset kill switch">
            <label htmlFor="kill-note" className="sr-only">What was investigated</label>
            <input id="kill-note" name="note" required minLength={5} placeholder="What was investigated and resolved" className={`${INPUT} min-w-64 flex-1`} />
            <button type="submit" disabled={busy || code.length < 6} className={`${BTN} bg-amber-600 text-white hover:bg-amber-700`}>
              Reset kill switch
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
