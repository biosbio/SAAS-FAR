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
  const [method, setMethod] = useState<(typeof METHODS)[number]['value']>('cash');
  const [reference, setReference] = useState('');
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{ id: string; number: string; total: string } | null>(null);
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

    if (DIGITAL.has(method) && reference.trim() === '') {
      setError('Indique a referência do pagamento digital.');
      return;
    }

    setSubmitting(true);

    const localId = crypto.randomUUID();
    const payload = {
      items: cart.map((line) => ({
        productId: line.id,
        quantity: line.quantity,
      })),
      payments: [
        {
          method,
          amount: total,
          reference: DIGITAL.has(method) ? reference.trim() : null,
        },
      ],
      discount: discountValue,
      customerId: customer?.id ?? null,
      localId,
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
        sale?: { id: string; series: string; number: string; total: string };
      };

      if (!response.ok || !data.sale) {
        setError(data.error ?? 'Não foi possível registar a venda.');
        return;
      }

      setDone({
        id: data.sale.id,
        number: `${data.sale.series}/${data.sale.number}`,
        total: data.sale.total,
      });
      setOfflineSale(null);
      setCart([]);
      setDiscount('0');
      setReference('');
      setMethod('cash');
    } catch {
      // Sem rede: guarda a venda no dispositivo e sincroniza quando voltar.
      enqueue({ localId, payload, label, createdAt: new Date().toISOString() });
      setPending(readQueue().length);
      setOfflineSale(`${label} guardada no dispositivo.`);
      setDone(null);
      setCart([]);
      setDiscount('0');
      setReference('');
      setMethod('cash');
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
            Total {money(Number(done.total))}.{' '}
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

            <div>
              <label
                htmlFor="method"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Pagamento
              </label>
              <select
                id="method"
                value={method}
                onChange={(event) =>
                  setMethod(
                    event.target.value as (typeof METHODS)[number]['value'],
                  )
                }
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              >
                {METHODS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            {DIGITAL.has(method) ? (
              <div>
                <label
                  htmlFor="reference"
                  className="mb-1 block text-sm font-medium text-slate-700"
                >
                  Referência
                </label>
                <input
                  id="reference"
                  value={reference}
                  onChange={(event) => setReference(event.target.value)}
                  placeholder="Código da transação"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
              </div>
            ) : null}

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
