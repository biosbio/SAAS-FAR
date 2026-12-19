'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';

type Product = {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  unit: string;
  sale_price: string;
  tax_rate: string;
  stock: string;
  requires_prescription: boolean;
};

type CartLine = Product & { quantity: number };

type Customer = { id: string; name: string; phone: string | null };

const METHODS = [
  { value: 'cash', label: 'Dinheiro' },
  { value: 'orange_money', label: 'Orange Money' },
  { value: 'teletaku', label: 'Teletaku' },
  { value: 'psi_cedeao', label: 'PSI / CEDEAO' },
  { value: 'card', label: 'Cartão (máquina)' },
  { value: 'bank_transfer', label: 'Transferência bancária' },
  { value: 'credit', label: 'Fiado' },
] as const;

const DIGITAL = new Set(['orange_money', 'teletaku', 'psi_cedeao']);

type Method = (typeof METHODS)[number]['value'];

type PaymentLine = {
  id: string;
  method: Method;
  amount: string;
  reference: string;
};

const XOF = new Intl.NumberFormat('pt-PT', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

function money(value: number): string {
  return XOF.format(Number.isFinite(value) ? value : 0);
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function methodLabel(value: string): string {
  return METHODS.find((option) => option.value === value)?.label ?? value;
}

const QUEUE_KEY = 'saasfar.pendingSales.v1';

type PendingSale = {
  localId: string;
  payload: Record<string, unknown>;
  label: string;
  createdAt: string;
};

function readQueue(): PendingSale[] {
  if (typeof window === 'undefined') return [];

  try {
    const raw = window.localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as PendingSale[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(items: PendingSale[]): void {
  try {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    // Armazenamento cheio ou bloqueado: a venda fica apenas em memória.
  }
}

function enqueue(item: PendingSale): void {
  writeQueue([...readQueue(), item]);
}

function dequeue(localId: string): void {
  writeQueue(readQueue().filter((item) => item.localId !== localId));
}

export function Pos() {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discount, setDiscount] = useState('0');
  const [payments, setPayments] = useState<PaymentLine[]>([]);
  const [payMethod, setPayMethod] = useState<Method>('cash');
  const [payAmount, setPayAmount] = useState('');
  const [payReference, setPayReference] = useState('');
  const [prescription, setPrescription] = useState({
    doctorName: '',
    doctorLicense: '',
    issuedAt: '',
    notes: '',
  });
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{
    id: string;
    number: string;
    total: string;
    change: string;
  } | null>(null);
  const [pending, setPending] = useState(0);
  const [online, setOnline] = useState(true);
  const [offlineSale, setOfflineSale] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setOnline(navigator.onLine);
    setPending(readQueue().length);

    const sync = async () => {
      const items = readQueue();

      for (const item of items) {
        try {
          const response = await fetch('/api/sales', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item.payload),
          });

          // 2xx: gravada (ou já existia). 4xx: nunca vai passar, descarta.
          if (response.ok || (response.status >= 400 && response.status < 500)) {
            dequeue(item.localId);
          } else {
            break;
          }
        } catch {
          break;
        }
      }

      const remaining = readQueue().length;
      setPending(remaining);
      if (remaining === 0) setOfflineSale(null);
    };

    const handleOnline = () => {
      setOnline(true);
      void sync();
    };
    const handleOffline = () => setOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    if (navigator.onLine) void sync();

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (term.length === 0) {
      setResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/products?q=${encodeURIComponent(term)}&limit=20`,
        );
        const data = (await response.json().catch(() => ({}))) as {
          items?: Product[];
        };
        if (!cancelled) setResults(data.items ?? []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    const term = customerQuery.trim();
    if (term.length < 2 || customer) {
      setCustomerResults([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      const response = await fetch(
        `/api/customers?q=${encodeURIComponent(term)}`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        items?: Customer[];
      };
      if (!cancelled) setCustomerResults(data.items ?? []);
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [customerQuery, customer]);

  const subtotal = useMemo(
    () =>
      round2(
        cart.reduce(
          (sum, line) => sum + Number(line.sale_price) * line.quantity,
          0,
        ),
      ),
    [cart],
  );

  const discountValue = Math.max(0, Number(discount.replace(',', '.')) || 0);
  const total = round2(Math.max(subtotal - discountValue, 0));
  const stockOf = (product: Product) => Number(product.stock);

  const needsPrescription = cart.some((line) => line.requires_prescription);

  const paid = round2(
    payments.reduce(
      (sum, payment) => sum + (Number(payment.amount.replace(',', '.')) || 0),
      0,
    ),
  );
  const cashPaid = round2(
    payments
      .filter((payment) => payment.method === 'cash')
      .reduce(
        (sum, payment) =>
          sum + (Number(payment.amount.replace(',', '.')) || 0),
        0,
      ),
  );
  const change = round2(Math.max(paid - total, 0));
  const missing = round2(Math.max(total - paid, 0));
  const hasCredit = payments.some((payment) => payment.method === 'credit');

  function addPayment() {
    setError(null);

    const raw = payAmount.trim() === '' ? missing : Number(payAmount.replace(',', '.'));
    const amount = round2(Number.isFinite(raw) ? raw : 0);

    if (amount <= 0) {
      setError('Indique o valor do pagamento.');
      return;
    }

    if (DIGITAL.has(payMethod) && payReference.trim() === '') {
      setError('Indique a referência do pagamento digital.');
      return;
    }

    setPayments((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        method: payMethod,
        amount: String(amount),
        reference: DIGITAL.has(payMethod) ? payReference.trim() : '',
      },
    ]);
    setPayAmount('');
    setPayReference('');
  }

  function removePayment(id: string) {
    setPayments((current) => current.filter((payment) => payment.id !== id));
  }

  function add(product: Product) {
    setError(null);
    setDone(null);

    if (stockOf(product) <= 0) {
      setError(`"${product.name}" está sem stock.`);
      return;
    }

    setCart((current) => {
      const existing = current.find((line) => line.id === product.id);

      if (existing) {
        if (existing.quantity + 1 > stockOf(product)) {
          setError(`Stock insuficiente para "${product.name}".`);
          return current;
        }
        return current.map((line) =>
          line.id === product.id
            ? { ...line, quantity: line.quantity + 1 }
            : line,
        );
      }

      return [...current, { ...product, quantity: 1 }];
    });

    setQuery('');
    setResults([]);
    searchRef.current?.focus();
  }

  function changeQuantity(id: string, delta: number) {
    setCart((current) =>
      current
        .map((line) => {
          if (line.id !== id) return line;
          const next = line.quantity + delta;
          if (next > stockOf(line)) {
            setError(`Stock insuficiente para "${line.name}".`);
            return line;
          }
          return { ...line, quantity: next };
        })
        .filter((line) => line.quantity > 0),
    );
  }

  async function submit() {
    setError(null);

    if (cart.length === 0) {
      setError('Adicione pelo menos um produto.');
      return;
    }

    if (payments.length === 0) {
      setError('Adicione pelo menos um pagamento.');
      return;
    }

    if (Math.abs(paid - change - total) > 0.01) {
      setError(
        `Faltam ${money(missing)} para completar o total de ${money(total)}.`,
      );
      return;
    }

    if (change > cashPaid + 0.001) {
      setError('O troco só pode sair da parte paga em dinheiro.');
      return;
    }

    if (needsPrescription && prescription.doctorName.trim().length < 3) {
      setError('Indique o médico prescritor da receita.');
      return;
    }

    if (hasCredit && !customer) {
      setError('O fiado exige um cliente identificado.');
      return;
    }

    setSubmitting(true);

    const localId = crypto.randomUUID();
    const payload = {
      items: cart.map((line) => ({
        productId: line.id,
        quantity: line.quantity,
      })),
      payments: payments.map((payment) => ({
        method: payment.method,
        amount: Number(payment.amount.replace(',', '.')) || 0,
        reference: DIGITAL.has(payment.method)
          ? payment.reference.trim()
          : null,
      })),
      discount: discountValue,
      change,
      customerId: customer?.id ?? null,
      localId,
      prescription: needsPrescription
        ? {
            doctorName: prescription.doctorName.trim(),
            doctorLicense: prescription.doctorLicense.trim() || null,
            issuedAt: prescription.issuedAt || null,
            notes: prescription.notes.trim() || null,
          }
        : null,
    };

    const label = `${cart.length} linha(s) · ${money(total)}`;

    try {
      const response = await fetch('/api/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        sale?: {
          id: string;
          series: string;
          number: string;
          total: string;
          change?: string;
        };
      };

      if (!response.ok || !data.sale) {
        setError(data.error ?? 'Não foi possível registar a venda.');
        return;
      }

      setDone({
        id: data.sale.id,
        number: `${data.sale.series}/${data.sale.number}`,
        total: data.sale.total,
        change: data.sale.change ?? '0',
      });
      setOfflineSale(null);
      setCart([]);
      setDiscount('0');
      setPayments([]);
      setPayAmount('');
      setPayReference('');
      setPayMethod('cash');
      setPrescription({
        doctorName: '',
        doctorLicense: '',
        issuedAt: '',
        notes: '',
      });
    } catch {
      // Sem rede: guarda a venda no dispositivo e sincroniza quando voltar.
      enqueue({ localId, payload, label, createdAt: new Date().toISOString() });
      setPending(readQueue().length);
      setOfflineSale(`${label} guardada no dispositivo.`);
      setDone(null);
      setCart([]);
      setDiscount('0');
      setPayments([]);
      setPayAmount('');
      setPayReference('');
      setPayMethod('cash');
      setPrescription({
        doctorName: '',
        doctorLicense: '',
        issuedAt: '',
        notes: '',
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Nova venda</h1>
          <p className="mt-1 text-sm text-slate-500">
            Pesquise por nome, código ou código de barras.
          </p>
        </div>
        <Link
          href="/dashboard/vendas"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar às vendas
        </Link>
      </div>

      {!online || pending > 0 ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">
            {online ? 'A sincronizar vendas…' : 'Sem ligação à internet'}
          </p>
          <p className="mt-1 text-xs">
            {pending > 0
              ? `${pending} venda(s) guardada(s) neste dispositivo. Serão enviadas automaticamente quando a ligação voltar.`
              : 'As vendas ficam guardadas no dispositivo até a ligação voltar.'}
          </p>
        </div>
      ) : null}

      {offlineSale ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
          <p className="font-semibold">Venda guardada localmente.</p>
          <p className="mt-1">
            {offlineSale} O recibo é emitido quando sincronizar.
          </p>
        </div>
      ) : null}

      {done ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <p className="font-semibold">Venda {done.number} registada.</p>
          <p className="mt-1">
            Total {money(Number(done.total))}.
            {Number(done.change) > 0
              ? ` Troco ${money(Number(done.change))}.`
              : ''}{' '}
            <Link
              href={`/dashboard/vendas/${done.id}`}
              className="font-medium underline"
            >
              Ver recibo
            </Link>
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <section className="space-y-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <label
              htmlFor="search"
              className="mb-1 block text-sm font-medium text-slate-700"
            >
              Produto
            </label>
            <input
              ref={searchRef}
              id="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Ex.: paracetamol, 500 mg, 1234567890123"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />

            {query.trim() !== '' ? (
              <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-slate-100">
                {searching ? (
                  <p className="px-3 py-4 text-sm text-slate-400">A procurar…</p>
                ) : results.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-slate-400">
                    Sem resultados.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {results.map((product) => {
                      const stock = stockOf(product);
                      return (
                        <li key={product.id}>
                          <button
                            type="button"
                            onClick={() => add(product)}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-50"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium">
                                {product.name}
                              </span>
                              <span className="block text-xs text-slate-400">
                                {product.sku} · {product.unit} ·{' '}
                                {stock > 0 ? `${stock} em stock` : 'sem stock'}
                                {product.requires_prescription
                                  ? ' · receita'
                                  : ''}
                              </span>
                            </span>
                            <span className="whitespace-nowrap text-sm font-semibold tabular-nums">
                              {money(Number(product.sale_price))}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {error}
            </p>
          ) : null}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Carrinho</h2>
            <span className="text-xs text-slate-400">
              {cart.length} linha(s)
            </span>
          </header>

          {cart.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-400">
              O carrinho está vazio.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {cart.map((line) => (
                <li key={line.id} className="px-4 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">
                      {line.name}
                    </p>
                    <p className="text-sm font-semibold tabular-nums">
                      {money(Number(line.sale_price) * line.quantity)}
                    </p>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => changeQuantity(line.id, -1)}
                      className="h-7 w-7 rounded-md border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-100"
                      aria-label={`Diminuir ${line.name}`}
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-sm tabular-nums">
                      {line.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => changeQuantity(line.id, 1)}
                      className="h-7 w-7 rounded-md border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-100"
                      aria-label={`Aumentar ${line.name}`}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCart((current) =>
                          current.filter((item) => item.id !== line.id),
                        )
                      }
                      className="ml-auto text-xs font-medium text-slate-400 hover:text-red-600"
                    >
                      Remover
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-3 border-t border-slate-100 p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-slate-600">Subtotal</span>
              <span className="font-medium tabular-nums">{money(subtotal)}</span>
            </div>

            <div className="flex items-center justify-between gap-3 text-sm">
              <label htmlFor="discount" className="text-slate-600">
                Desconto (XOF)
              </label>
              <input
                id="discount"
                inputMode="decimal"
                value={discount}
                onChange={(event) => setDiscount(event.target.value)}
                className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-right text-sm tabular-nums outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              />
            </div>

            <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-base">
              <span className="font-semibold">Total</span>
              <span className="font-semibold tabular-nums">{money(total)}</span>
            </div>

            <div>
              <label
                htmlFor="customer"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Cliente (opcional)
              </label>

              {customer ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">{customer.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomer(null);
                      setCustomerQuery('');
                    }}
                    className="text-xs font-medium text-slate-400 hover:text-red-600"
                  >
                    Remover
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    id="customer"
                    value={customerQuery}
                    onChange={(event) => setCustomerQuery(event.target.value)}
                    placeholder="Nome ou telefone"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                  {customerResults.length > 0 ? (
                    <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                      {customerResults.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setCustomer(item);
                              setCustomerResults([]);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50"
                          >
                            <span className="min-w-0 truncate">{item.name}</span>
                            <span className="text-xs text-slate-400">
                              {item.phone ?? ''}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </div>

            {needsPrescription ? (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-semibold text-amber-900">
                  Receita médica
                </p>
                <p className="text-xs text-amber-800">
                  A venda inclui medicamentos sujeitos a receita. O registo é
                  obrigatório.
                </p>
                <input
                  value={prescription.doctorName}
                  onChange={(event) =>
                    setPrescription((current) => ({
                      ...current,
                      doctorName: event.target.value,
                    }))
                  }
                  placeholder="Médico prescritor *"
                  className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={prescription.doctorLicense}
                    onChange={(event) =>
                      setPrescription((current) => ({
                        ...current,
                        doctorLicense: event.target.value,
                      }))
                    }
                    placeholder="Nº da ordem / licença"
                    className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                  <input
                    type="date"
                    value={prescription.issuedAt}
                    onChange={(event) =>
                      setPrescription((current) => ({
                        ...current,
                        issuedAt: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                </div>
                <input
                  value={prescription.notes}
                  onChange={(event) =>
                    setPrescription((current) => ({
                      ...current,
                      notes: event.target.value,
                    }))
                  }
                  placeholder="Notas da receita (opcional)"
                  className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                />
              </div>
            ) : null}

            <div className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-700">Pagamento</p>
                <span className="text-xs text-slate-400">
                  {payments.length} linha(s)
                </span>
              </div>

              {payments.length > 0 ? (
                <ul className="divide-y divide-slate-100">
                  {payments.map((payment) => (
                    <li
                      key={payment.id}
                      className="flex items-center justify-between gap-2 py-1.5 text-sm"
                    >
                      <span className="min-w-0">
                        <span className="block truncate">
                          {methodLabel(payment.method)}
                        </span>
                        {payment.reference ? (
                          <span className="block truncate text-xs text-slate-400">
                            {payment.reference}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="tabular-nums">
                          {money(Number(payment.amount))}
                        </span>
                        <button
                          type="button"
                          onClick={() => removePayment(payment.id)}
                          className="text-xs font-medium text-slate-400 hover:text-red-600"
                        >
                          Remover
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-400">
                  Ainda não há pagamentos.
                </p>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  value={payMethod}
                  onChange={(event) =>
                    setPayMethod(event.target.value as Method)
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                >
                  {METHODS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(event) => setPayAmount(event.target.value)}
                    placeholder={missing > 0 ? money(missing) : 'Valor'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                  <button
                    type="button"
                    onClick={() => setPayAmount(String(missing))}
                    disabled={missing <= 0}
                    className="whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                  >
                    Resto
                  </button>
                </div>
              </div>

              {DIGITAL.has(payMethod) ? (
                <input
                  value={payReference}
                  onChange={(event) => setPayReference(event.target.value)}
                  placeholder="Referência da transação"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
              ) : null}

              <button
                type="button"
                onClick={addPayment}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Adicionar pagamento
              </button>

              <div className="space-y-1 border-t border-slate-100 pt-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Pago</span>
                  <span className="tabular-nums">{money(paid)}</span>
                </div>
                {missing > 0 ? (
                  <div className="flex items-center justify-between text-amber-700">
                    <span>Falta</span>
                    <span className="tabular-nums">{money(missing)}</span>
                  </div>
                ) : null}
                {change > 0 ? (
                  <div className="flex items-center justify-between font-medium text-emerald-700">
                    <span>Troco</span>
                    <span className="tabular-nums">{money(change)}</span>
                  </div>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              onClick={submit}
              disabled={submitting || cart.length === 0}
              className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? 'A registar…' : `Receber ${money(total)}`}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
