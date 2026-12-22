'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

const METHODS = [
  { value: 'cash', label: 'Dinheiro' },
  { value: 'orange_money', label: 'Orange Money' },
  { value: 'teletaku', label: 'Teletaku' },
  { value: 'psi_cedeao', label: 'PSI / CEDEAO' },
  { value: 'card', label: 'Cartão (máquina)' },
  { value: 'bank_transfer', label: 'Transferência bancária' },
] as const;

type Method = (typeof METHODS)[number]['value'];

// Tudo o que não é dinheiro vivo exige referência única.
const NEEDS_REFERENCE = new Set([
  'orange_money',
  'teletaku',
  'psi_cedeao',
  'card',
  'bank_transfer',
]);

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function PaymentForm({
  customerId,
  balance,
}: {
  customerId: string;
  balance: string;
}) {
  const router = useRouter();
  const [amount, setAmount] = useState(
    Number(balance) > 0 ? String(Number(balance)) : '',
  );
  const [method, setMethod] = useState<Method>('cash');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(null);

    const value = Number(amount.replace(',', '.'));

    if (!Number.isFinite(value) || value <= 0) {
      setError('Indique um valor válido.');
      return;
    }

    if (NEEDS_REFERENCE.has(method) && reference.trim() === '') {
      setError('Indique a referência do pagamento.');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch(`/api/customers/${customerId}/payments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: value,
          method,
          reference: NEEDS_REFERENCE.has(method) ? reference.trim() : null,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        payment?: { balance: string; status?: string };
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível registar o pagamento.');
        return;
      }

      setSaved(
        data.payment?.status === 'pending'
          ? 'Pagamento digital registado por validar: outro gerente/administrador confirma a referência para baixar a dívida.'
          : `Pagamento registado. Nova dívida: ${data.payment?.balance ?? '0'} XOF.`,
      );
      setAmount('');
      setReference('');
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
      className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div>
        <h2 className="text-sm font-semibold">Receber pagamento da dívida</h2>
        <p className="mt-1 text-xs text-slate-500">
          O valor é abatido à conta corrente do cliente e fica na auditoria.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="amount" className="mb-1 block text-sm font-medium text-slate-700">
            Valor (XOF)
          </label>
          <input
            id="amount"
            inputMode="decimal"
            required
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="method" className="mb-1 block text-sm font-medium text-slate-700">
            Método
          </label>
          <select
            id="method"
            value={method}
            onChange={(event) => setMethod(event.target.value as Method)}
            className={inputClass}
          >
            {METHODS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>

        {NEEDS_REFERENCE.has(method) ? (
          <div>
            <label htmlFor="reference" className="mb-1 block text-sm font-medium text-slate-700">
              Referência
            </label>
            <input
              id="reference"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              className={inputClass}
            />
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {saved ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {saved}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={loading}
        className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
      >
        {loading ? 'A registar…' : 'Registar pagamento'}
      </button>
    </form>
  );
}
