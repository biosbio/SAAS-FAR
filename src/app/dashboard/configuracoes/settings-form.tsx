'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

type Settings = {
  slug: string;
  name: string;
  legal_name: string | null;
  nif: string | null;
  phone: string | null;
  email: string | null;
  address_line: string | null;
  city: string | null;
  region: string | null;
  locale: string;
  primary_color: string;
  invoice_footer: string | null;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function SettingsForm({ settings }: { settings: Settings }) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: settings.name,
    legalName: settings.legal_name ?? '',
    nif: settings.nif ?? '',
    phone: settings.phone ?? '',
    email: settings.email ?? '',
    addressLine: settings.address_line ?? '',
    city: settings.city ?? '',
    region: settings.region ?? '',
    locale: settings.locale,
    primaryColor: settings.primary_color,
    invoiceFooter: settings.invoice_footer ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function update<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);

    try {
      const response = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível guardar.');
        return;
      }

      setNotice('Configurações guardadas.');
      router.refresh();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
    >
      <div>
        <label className="mb-1 block text-sm font-medium text-slate-700">
          Identificador
        </label>
        <input
          value={settings.slug}
          readOnly
          className={`${inputClass} bg-slate-50 text-slate-500`}
        />
      </div>

      <div>
        <label htmlFor="name" className="mb-1 block text-sm font-medium text-slate-700">
          Nome comercial
        </label>
        <input
          id="name"
          required
          value={form.name}
          onChange={(event) => update('name', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="legalName" className="mb-1 block text-sm font-medium text-slate-700">
          Designação legal
        </label>
        <input
          id="legalName"
          value={form.legalName}
          onChange={(event) => update('legalName', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="nif" className="mb-1 block text-sm font-medium text-slate-700">
          NIF
        </label>
        <input
          id="nif"
          value={form.nif}
          onChange={(event) => update('nif', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="phone" className="mb-1 block text-sm font-medium text-slate-700">
          Telefone
        </label>
        <input
          id="phone"
          value={form.phone}
          onChange={(event) => update('phone', event.target.value)}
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
          value={form.email}
          onChange={(event) => update('email', event.target.value)}
          className={inputClass}
        />
      </div>

      <div className="sm:col-span-2">
        <label htmlFor="address" className="mb-1 block text-sm font-medium text-slate-700">
          Endereço
        </label>
        <input
          id="address"
          value={form.addressLine}
          onChange={(event) => update('addressLine', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="city" className="mb-1 block text-sm font-medium text-slate-700">
          Cidade
        </label>
        <input
          id="city"
          value={form.city}
          onChange={(event) => update('city', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="region" className="mb-1 block text-sm font-medium text-slate-700">
          Região
        </label>
        <input
          id="region"
          value={form.region}
          onChange={(event) => update('region', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="locale" className="mb-1 block text-sm font-medium text-slate-700">
          Idioma
        </label>
        <select
          id="locale"
          value={form.locale}
          onChange={(event) => update('locale', event.target.value)}
          className={inputClass}
        >
          <option value="pt">Português</option>
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
      </div>

      <div>
        <label htmlFor="color" className="mb-1 block text-sm font-medium text-slate-700">
          Cor principal
        </label>
        <div className="flex items-center gap-2">
          <input
            id="color"
            type="color"
            value={form.primaryColor}
            onChange={(event) => update('primaryColor', event.target.value)}
            className="h-9 w-12 rounded border border-slate-300"
          />
          <input
            value={form.primaryColor}
            onChange={(event) => update('primaryColor', event.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      <div className="sm:col-span-2">
        <label htmlFor="footer" className="mb-1 block text-sm font-medium text-slate-700">
          Rodapé dos documentos
        </label>
        <textarea
          id="footer"
          rows={2}
          value={form.invoiceFooter}
          onChange={(event) => update('invoiceFooter', event.target.value)}
          placeholder="Ex.: Obrigado pela preferência. Medicamentos não são devolvidos."
          className={inputClass}
        />
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
          {error}
        </p>
      ) : null}

      {notice ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 sm:col-span-2">
          {notice}
        </p>
      ) : null}

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading ? 'A guardar…' : 'Guardar configurações'}
        </button>
      </div>
    </form>
  );
}
