'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

type Tenant = {
  id: string;
  slug: string;
  name: string;
  status: string;
  city: string | null;
  plan: string | null;
  users: number;
  sales30d: number;
  revenue30d: string;
  lastSaleAt: string | null;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function SupportPanel({ tenants }: { tenants: Tenant[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Tenant | null>(null);
  const [reason, setReason] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;

    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      const response = await fetch('/api/support/access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId: selected.id,
          reason,
          minutes: Number(minutes) || 30,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        access?: { expiresAt: string };
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível registar o acesso.');
        return;
      }

      setNotice(
        `Acesso a ${selected.name} registado até ${new Date(
          data.access?.expiresAt ?? Date.now(),
        ).toLocaleString('pt-PT')}.`,
      );
      setSelected(null);
      setReason('');
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">Farmácia</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                Plano
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Contas</th>
              <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                Vendas 30d
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Receita 30d</th>
              <th className="px-4 py-2.5 font-medium">Estado</th>
              <th className="px-4 py-2.5" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {tenants.map((tenant) => (
              <tr key={tenant.id} className="hover:bg-slate-50">
                <td className="px-4 py-2.5">
                  <p className="font-medium">{tenant.name}</p>
                  <p className="text-xs text-slate-400">
                    {tenant.slug}
                    {tenant.city ? ` · ${tenant.city}` : ''}
                    {tenant.lastSaleAt ? ` · última venda ${tenant.lastSaleAt}` : ''}
                  </p>
                </td>
                <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">
                  {tenant.plan ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {tenant.users}
                </td>
                <td className="hidden px-4 py-2.5 text-right tabular-nums sm:table-cell">
                  {tenant.sales30d}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {tenant.revenue30d}
                </td>
                <td className="px-4 py-2.5">
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                    {tenant.status}
                  </span>
                </td>
                <td className="px-4 py-2.5 text-right">
                  <button
                    type="button"
                    onClick={() => {
                      setSelected(tenant);
                      setNotice(null);
                    }}
                    className="text-xs font-medium text-brand-700 hover:underline"
                  >
                    Acesso
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {selected ? (
        <form
          onSubmit={submit}
          className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
        >
          <h2 className="text-sm font-semibold sm:col-span-2">
            Pedido de acesso a {selected.name}
          </h2>

          <div className="sm:col-span-2">
            <label htmlFor="reason" className="mb-1 block text-sm font-medium text-slate-700">
              Motivo
            </label>
            <input
              id="reason"
              required
              minLength={5}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Ex.: cliente reportou erro na fatura 2026/12"
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="minutes" className="mb-1 block text-sm font-medium text-slate-700">
              Duração (minutos)
            </label>
            <input
              id="minutes"
              type="number"
              min={5}
              max={240}
              value={minutes}
              onChange={(event) => setMinutes(event.target.value)}
              className={inputClass}
            />
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              disabled={loading}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
            >
              {loading ? 'A registar…' : 'Registar acesso'}
            </button>
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
            >
              Cancelar
            </button>
          </div>

          {error ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
              {error}
            </p>
          ) : null}
        </form>
      ) : null}

      {notice ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
