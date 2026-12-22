'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

type User = {
  id: string;
  email: string;
  full_name: string;
  role: string;
  roleLabel: string;
  is_active: boolean;
  mfa_enabled: boolean;
  last_login_at: string | null;
  created_at: string;
};

const ROLES = [
  { value: 'manager', label: 'Gerente' },
  { value: 'pharmacist', label: 'Farmacêutico' },
  { value: 'technician', label: 'Técnico de farmácia' },
  { value: 'pharmacy_admin', label: 'Administrador da farmácia' },
] as const;

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function UsersPanel({
  users,
  currentUserId,
}: {
  users: User[];
  currentUserId: string;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    role: 'technician',
    password: '',
    mfaEnforced: true,
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      const response = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          currentPassword: currentPassword || undefined,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        user?: { email: string };
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível criar o utilizador.');
        return;
      }

      setNotice(
        `Conta criada para ${data.user?.email ?? form.email}. A palavra-passe inicial tem de ser trocada no primeiro acesso.`,
      );
      setCurrentPassword('');
      setForm({
        fullName: '',
        email: '',
        role: 'technician',
        password: '',
        mfaEnforced: true,
      });
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  async function toggle(user: User) {
    setError(null);
    setNotice(null);

    const response = await fetch(`/api/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        isActive: !user.is_active,
        currentPassword,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
    };

    if (!response.ok) {
      setError(
        data.error ??
          'Não foi possível alterar a conta. Confirme a sua palavra-passe atual no campo acima da lista.',
      );
      return;
    }

    router.refresh();
  }

  async function resetPassword(user: User) {
    setError(null);
    setNotice(null);

    const response = await fetch(`/api/users/${user.id}/password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: newPassword, currentPassword }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
    };

    if (!response.ok) {
      setError(data.error ?? 'Não foi possível repor a palavra-passe.');
      return;
    }

    setNotice(
      `Palavra-passe de ${user.full_name} reposta; terá de a trocar no próximo acesso.`,
    );
    setCurrentPassword('');
    setResetFor(null);
    setNewPassword('');
  }

  async function resetMfa(user: User) {
    setError(null);
    setNotice(null);
    const response = await fetch(`/api/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resetMfa: true, currentPassword }),
    });
    const data = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    if (!response.ok) {
      setError(
        data.error ??
          'Não foi possível repor o 2FA. Confirme a sua palavra-passe atual no campo abaixo.',
      );
      return;
    }
    setNotice(`2FA de ${user.full_name} reposto; terá de o configurar de novo.`);
    setCurrentPassword('');
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="space-y-3 border-b border-slate-100 px-4 py-3">
          <h2 className="text-sm font-semibold">Contas da farmácia</h2>
          <div>
            <label
              htmlFor="currentPassword"
              className="mb-1 block text-sm font-medium text-slate-700"
            >
              A sua palavra-passe atual (obrigatória para criar, ativar,
              desativar, repor palavra-passe e repor 2FA)
            </label>
            <input
              id="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className={inputClass}
            />
          </div>
          {error ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
              {notice}
            </p>
          ) : null}
        </header>

        <ul className="divide-y divide-slate-100">
          {users.map((user) => (
            <li key={user.id} className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {user.full_name}
                    {user.id === currentUserId ? (
                      <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                        você
                      </span>
                    ) : null}
                  </p>
                  <p className="text-xs text-slate-500">
                    {user.email} · {user.roleLabel}
                    {user.mfa_enabled ? ' · 2FA ativo' : ' · 2FA inativo'}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={
                      user.is_active
                        ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700'
                        : 'rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500'
                    }
                  >
                    {user.is_active ? 'ativa' : 'desativada'}
                  </span>

                  <button
                    type="button"
                    onClick={() => {
                      setResetFor(resetFor === user.id ? null : user.id);
                      setNewPassword('');
                    }}
                    className="text-xs font-medium text-slate-500 hover:text-slate-900"
                  >
                    Repor palavra-passe
                  </button>

                  {user.mfa_enabled ? (
                    <button
                      type="button"
                      onClick={() => resetMfa(user)}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900"
                    >
                      Repor 2FA
                    </button>
                  ) : null}

                  {user.id !== currentUserId ? (
                    <button
                      type="button"
                      onClick={() => toggle(user)}
                      className="text-xs font-medium text-red-600 hover:underline"
                    >
                      {user.is_active ? 'Desativar' : 'Ativar'}
                    </button>
                  ) : null}
                </div>
              </div>

              {resetFor === user.id ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    placeholder="Nova palavra-passe (12+ caracteres)"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand-500"
                  />
                  <input
                    type="password"
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    placeholder="A sua palavra-passe atual"
                    className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-brand-500"
                  />
                  <button
                    type="button"
                    onClick={() => resetPassword(user)}
                    disabled={newPassword.length < 12 || !currentPassword}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                  >
                    Guardar
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <form
        onSubmit={create}
        className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
      >
        <div className="sm:col-span-2">
          <h2 className="text-sm font-semibold">Nova conta</h2>
        </div>

        <div>
          <label htmlFor="fullName" className="mb-1 block text-sm font-medium text-slate-700">
            Nome completo
          </label>
          <input
            id="fullName"
            required
            value={form.fullName}
            onChange={(event) =>
              setForm((current) => ({ ...current, fullName: event.target.value }))
            }
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="email" className="mb-1 block text-sm font-medium text-slate-700">
            E-mail
          </label>
          <input
            id="email"
            type="email"
            required
            value={form.email}
            onChange={(event) =>
              setForm((current) => ({ ...current, email: event.target.value }))
            }
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="role" className="mb-1 block text-sm font-medium text-slate-700">
            Papel
          </label>
          <select
            id="role"
            value={form.role}
            onChange={(event) =>
              setForm((current) => ({ ...current, role: event.target.value }))
            }
            className={inputClass}
          >
            {ROLES.map((role) => (
              <option key={role.value} value={role.value}>
                {role.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-medium text-slate-700">
            Palavra-passe inicial
          </label>
          <input
            id="password"
            type="password"
            required
            minLength={12}
            value={form.password}
            onChange={(event) =>
              setForm((current) => ({ ...current, password: event.target.value }))
            }
            className={inputClass}
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
          <input
            type="checkbox"
            checked={form.mfaEnforced}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                mfaEnforced: event.target.checked,
              }))
            }
            className="h-4 w-4 rounded border-slate-300"
          />
          Exigir 2FA no primeiro acesso
        </label>

        <div className="sm:col-span-2">
          <button
            type="submit"
            disabled={loading || !currentPassword}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? 'A criar…' : 'Criar conta'}
          </button>
        </div>
      </form>
    </div>
  );
}
