'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function CustomerForm() {
  const router = useRouter();
  const [form, setForm] = useState({ name: '', phone: '', email: '', notes: '', creditLimit: '0' });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const response = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, creditLimit: Number(form.creditLimit.replace(',', '.')) || 0 }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível guardar o cliente.');
        return;
      }

      setForm({ name: '', phone: '', email: '', notes: '', creditLimit: '0' });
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
      className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
    >
      <h2 className="text-sm font-semibold sm:col-span-2">Novo cliente</h2>

      <input
        required
        value={form.name}
        onChange={(event) =>
          setForm((current) => ({ ...current, name: event.target.value }))
        }
        placeholder="Nome"
        className={inputClass}
      />
      <input
        value={form.phone}
        onChange={(event) =>
          setForm((current) => ({ ...current, phone: event.target.value }))
        }
        placeholder="Telefone"
        className={inputClass}
      />
      <input
        type="email"
        value={form.email}
        onChange={(event) =>
          setForm((current) => ({ ...current, email: event.target.value }))
        }
        placeholder="E-mail (opcional)"
        className={inputClass}
      />
      <input
        value={form.notes}
        onChange={(event) =>
          setForm((current) => ({ ...current, notes: event.target.value }))
        }
        placeholder="Notas (opcional)"
        className={inputClass}
      />

      <label className="text-xs text-slate-500 sm:col-span-2">
        Limite de fiado autorizado (XOF) — 0 = sem fiado. Só gerente ou
        administrador pode autorizar.
        <input
          inputMode="decimal"
          value={form.creditLimit}
          onChange={(event) =>
            setForm((current) => ({ ...current, creditLimit: event.target.value }))
          }
          placeholder="Ex.: 10000"
          className={`${inputClass} mt-1`}
        />
      </label>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
          {error}
        </p>
      ) : null}

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading ? 'A guardar…' : 'Guardar cliente'}
        </button>
      </div>
    </form>
  );
}
