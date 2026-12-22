'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

export type Plan = {
  id: string; name: string; priceXof: string;
  billingPeriod: string; maxUsers: number;
};

export type Pharmacy = {
  id: string; slug: string; name: string; city: string | null;
  phone: string | null; status: string; planId: string | null;
  planName: string | null; maxUsers: number | null;
  maxUsersOverride: number | null; users: number;
  periodEnd: string | null; expiry: string; daysLeft: number | null;
  lastActivity: string | null;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';
const labelClass = 'mb-1 block text-sm font-medium text-slate-700';

function statusLabel(p: Pharmacy): string {
  if (p.status === 'suspended') return 'Suspensa';
  if (p.status === 'cancelled') return 'Cancelada';
  if (p.expiry === 'expired') return 'Expirada — aguarda decisão';
  if (p.expiry === 'expiring') return `A expirar (${p.daysLeft} dia(s))`;
  return 'Ativa';
}

function statusClass(p: Pharmacy): string {
  if (p.status === 'suspended' || p.status === 'cancelled')
    return 'bg-red-50 text-red-700';
  if (p.expiry === 'expired') return 'bg-red-50 text-red-700';
  if (p.expiry === 'expiring') return 'bg-amber-50 text-amber-800';
  return 'bg-emerald-50 text-emerald-800';
}

function inOneMonth(): string {
  const d = new Date();
  d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 10);
}

export function PharmacyPanel({
  plans,
  pharmacies,
}: {
  plans: Plan[];
  pharmacies: Pharmacy[];
}) {
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);
  const [managing, setManaging] = useState<Pharmacy | null>(null);
  const [action, setAction] = useState('renew');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    name: string; slug: string; adminEmail: string; temporaryPassword: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const maxUsers = String(form.get('maxUsersOverride') ?? '').trim();
    setError(null); setNotice(null); setCreated(null); setLoading(true);
    try {
      const response = await fetch('/api/support/pharmacies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.get('name'),
          legalName: form.get('legalName') || undefined,
          nif: form.get('nif') || undefined,
          phone: form.get('phone') || undefined,
          email: form.get('email') || undefined,
          addressLine: form.get('addressLine') || undefined,
          city: form.get('city') || undefined,
          planId: form.get('planId'),
          validUntil: form.get('validUntil'),
          adminName: form.get('adminName'),
          adminEmail: form.get('adminEmail'),
          adminPhone: form.get('adminPhone') || undefined,
          maxUsersOverride: maxUsers ? Number(maxUsers) : null,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível criar a farmácia.');
        return;
      }
      setCreated({
        name: String(form.get('name')),
        slug: data.pharmacy.slug,
        adminEmail: data.pharmacy.adminEmail,
        temporaryPassword: data.pharmacy.temporaryPassword,
      });
      setShowCreate(false);
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  async function manage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!managing) return;
    const form = new FormData(event.currentTarget);
    const maxUsers = String(form.get('maxUsersOverride') ?? '').trim();
    setError(null); setNotice(null); setLoading(true);
    try {
      const response = await fetch(`/api/support/pharmacies/${managing.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          reason: form.get('reason'),
          validUntil: form.get('validUntil') || undefined,
          planId: form.get('planId') || undefined,
          maxUsersOverride:
            action === 'set_limits' ? (maxUsers ? Number(maxUsers) : null) : undefined,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(data.error ?? 'Não foi possível concluir a operação.');
        return;
      }
      setNotice(`Operação registada para ${managing.name}.`);
      setManaging(null);
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold">Farmácias clientes</h2>
            <p className="text-xs text-slate-400">
              Cobrança pessoal fora do sistema — aqui controla plano, prazo
              e estado. Expirar não suspende sozinho: decide você.
            </p>
          </div>
          <button
            type="button"
            onClick={() => { setShowCreate(!showCreate); setCreated(null); }}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            Nova farmácia
          </button>
        </header>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Farmácia</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">Plano</th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Validade</th>
                <th className="px-4 py-2.5 text-right font-medium">Contas</th>
                <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Último acesso</th>
                <th className="px-4 py-2.5 font-medium">Estado</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pharmacies.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5">
                    <p className="font-medium">{p.name}</p>
                    <p className="text-xs text-slate-400">
                      {p.slug}{p.city ? ` · ${p.city}` : ''}{p.phone ? ` · ${p.phone}` : ''}
                    </p>
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">
                    {p.planName ?? '—'}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 lg:table-cell">
                    {p.periodEnd
                      ? new Date(p.periodEnd).toLocaleDateString('pt-PT')
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right tabular-nums">
                    {p.users}{p.maxUsers ? ` / ${p.maxUsers}` : ''}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-600 lg:table-cell">
                    {p.lastActivity
                      ? new Date(p.lastActivity).toLocaleDateString('pt-PT')
                      : 'nunca'}
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(p)}`}>
                      {statusLabel(p)}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => { setManaging(p); setNotice(null); }}
                      className="text-xs font-medium text-brand-700 hover:underline"
                    >
                      Gerir
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {created ? (
        <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-sm text-emerald-900">
          <h2 className="font-semibold">Farmácia {created.name} criada</h2>
          <p className="mt-2">
            Entregue ao administrador — a senha temporária só aparece agora,
            uma única vez. No primeiro login ele troca a senha e ativa o
            segundo fator (obrigatório).
          </p>
          <dl className="mt-3 grid gap-1 sm:grid-cols-3">
            <div><dt className="text-xs uppercase">Farmácia (slug)</dt><dd className="font-mono font-semibold">{created.slug}</dd></div>
            <div><dt className="text-xs uppercase">E-mail do admin</dt><dd className="font-mono font-semibold">{created.adminEmail}</dd></div>
            <div><dt className="text-xs uppercase">Senha temporária</dt><dd className="font-mono text-base font-bold">{created.temporaryPassword}</dd></div>
          </dl>
          <button
            type="button"
            onClick={() => setCreated(null)}
            className="mt-3 rounded-lg border border-emerald-300 px-3 py-1.5 text-xs font-medium hover:bg-emerald-100"
          >
            Já anotei — esconder
          </button>
        </section>
      ) : null}

      {showCreate ? (
        <form onSubmit={create} className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2">
          <h2 className="text-sm font-semibold sm:col-span-2">Nova farmácia (ao fechar a venda)</h2>
          <div>
            <label className={labelClass} htmlFor="name">Nome da farmácia *</label>
            <input id="name" name="name" required minLength={2} placeholder="Ex.: Farmácia Central" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="legalName">Nome legal</label>
            <input id="legalName" name="legalName" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="phone">Telefone</label>
            <input id="phone" name="phone" placeholder="+245 9xx xxx xxx" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="email">E-mail da farmácia</label>
            <input id="email" name="email" type="email" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="city">Cidade</label>
            <input id="city" name="city" placeholder="Ex.: Bissau" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="addressLine">Morada</label>
            <input id="addressLine" name="addressLine" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="nif">NIF</label>
            <input id="nif" name="nif" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="planId">Plano *</label>
            <select id="planId" name="planId" required className={inputClass} defaultValue={plans[0]?.id}>
              {plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name} — {Number(plan.priceXof).toLocaleString('pt-PT')} FCFA/{plan.billingPeriod === 'year' ? 'ano' : 'mês'} · até {plan.maxUsers} utilizadores
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor="validUntil">Válida até *</label>
            <input id="validUntil" name="validUntil" type="date" required defaultValue={inOneMonth()} className={inputClass} />
            <p className="mt-1 text-xs text-slate-400">Prazo pago combinado. Ao expirar, só assinala — suspender é manual.</p>
          </div>
          <div>
            <label className={labelClass} htmlFor="maxUsersOverride">Limite de utilizadores negociado</label>
            <input id="maxUsersOverride" name="maxUsersOverride" type="number" min={1} placeholder="Vazio = limite do plano" className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="adminName">Nome do administrador *</label>
            <input id="adminName" name="adminName" required minLength={2} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="adminEmail">E-mail do administrador *</label>
            <input id="adminEmail" name="adminEmail" type="email" required className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor="adminPhone">Telefone do administrador</label>
            <input id="adminPhone" name="adminPhone" className={inputClass} />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" disabled={loading} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60">
              {loading ? 'A criar…' : 'Criar farmácia'}
            </button>
            <button type="button" onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
              Cancelar
            </button>
          </div>
        </form>
      ) : null}

      {managing ? (
        <form onSubmit={manage} className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2">
          <h2 className="text-sm font-semibold sm:col-span-2">Gerir {managing.name} — {statusLabel(managing)}</h2>
          <div>
            <label className={labelClass} htmlFor="action">Operação</label>
            <select id="action" value={action} onChange={(e) => setAction(e.target.value)} className={inputClass}>
              <option value="renew">Renovar prazo (pagou)</option>
              <option value="reactivate">Reativar (pagou)</option>
              <option value="suspend">Suspender (não pagou)</option>
              <option value="change_plan">Mudar plano</option>
              <option value="set_limits">Mudar limite de utilizadores</option>
              <option value="cancel">Cancelar farmácia</option>
            </select>
          </div>
          {action === 'renew' ? (
            <div>
              <label className={labelClass} htmlFor="renewUntil">Nova validade *</label>
              <input id="renewUntil" name="validUntil" type="date" required defaultValue={inOneMonth()} className={inputClass} />
            </div>
          ) : null}
          {action === 'change_plan' ? (
            <div>
              <label className={labelClass} htmlFor="newPlan">Novo plano *</label>
              <select id="newPlan" name="planId" required className={inputClass} defaultValue={managing.planId ?? plans[0]?.id}>
                {plans.map((plan) => (
                  <option key={plan.id} value={plan.id}>
                    {plan.name} — {Number(plan.priceXof).toLocaleString('pt-PT')} FCFA/{plan.billingPeriod === 'year' ? 'ano' : 'mês'}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {action === 'set_limits' ? (
            <div>
              <label className={labelClass} htmlFor="newLimit">Limite de utilizadores</label>
              <input id="newLimit" name="maxUsersOverride" type="number" min={1} defaultValue={managing.maxUsersOverride ?? ''} placeholder="Vazio = limite do plano" className={inputClass} />
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <label className={labelClass} htmlFor="manageReason">Motivo *</label>
            <input id="manageReason" name="reason" required minLength={5} placeholder="Ex.: pagou 1 mês por Orange Money a 22/12" className={inputClass} />
          </div>
          <div className="flex items-end gap-2">
            <button type="submit" disabled={loading} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60">
              {loading ? 'A guardar…' : 'Confirmar'}
            </button>
            <button type="button" onClick={() => setManaging(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
              Cancelar
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : null}
      {notice ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>
      ) : null}
    </div>
  );
}
