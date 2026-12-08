'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';

type Product = {
  id: string;
  name: string;
  sku: string;
  unit: string;
  purchase_price: string;
  stock: string;
};

type Supplier = { id: string; name: string };

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function ReceiptForm({ suppliers }: { suppliers: Supplier[] }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [product, setProduct] = useState<Product | null>(null);
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [quantity, setQuantity] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const term = query.trim();
    if (term.length === 0 || product) {
      setResults([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      const response = await fetch(
        `/api/products?q=${encodeURIComponent(term)}&limit=10`,
      );
      const data = (await response.json().catch(() => ({}))) as {
        items?: Product[];
      };
      if (!cancelled) setResults(data.items ?? []);
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, product]);

  function selectProduct(item: Product) {
    setProduct(item);
    setQuery(item.name);
    setResults([]);
    setCostPrice(item.purchase_price);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setDone(null);

    if (!product) {
      setError('Escolha um produto da lista.');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/stock/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: product.id,
          batchNumber,
          expiryDate: expiryDate || null,
          quantity: Number(quantity.replace(',', '.')) || 0,
          costPrice: Number(costPrice.replace(',', '.')) || 0,
          supplierId: supplierId || null,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        batch?: { productName: string; batchNumber: string; quantityAvailable: string };
      };

      if (!response.ok || !data.batch) {
        setError(data.error ?? 'Não foi possível registar a entrada.');
        return;
      }

      setDone(
        `${data.batch.productName} · lote ${data.batch.batchNumber} · ${Number(data.batch.quantityAvailable)} em stock`,
      );
      setProduct(null);
      setQuery('');
      setBatchNumber('');
      setExpiryDate('');
      setQuantity('');
      setCostPrice('');
      searchRef.current?.focus();
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:grid-cols-2"
    >
      <div className="relative sm:col-span-2">
        <label htmlFor="product" className="mb-1 block text-sm font-medium text-slate-700">
          Produto
        </label>
        <input
          ref={searchRef}
          id="product"
          required
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setProduct(null);
          }}
          placeholder="Pesquisar por nome, SKU ou código de barras"
          className={inputClass}
        />
        {results.length > 0 ? (
          <ul className="absolute z-10 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
            {results.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => selectProduct(item)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
                >
                  <span className="min-w-0 truncate">{item.name}</span>
                  <span className="whitespace-nowrap text-xs text-slate-400">
                    {item.sku} · {Number(item.stock)} em stock
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <div>
        <label htmlFor="batch" className="mb-1 block text-sm font-medium text-slate-700">
          Número do lote
        </label>
        <input
          id="batch"
          required
          value={batchNumber}
          onChange={(event) => setBatchNumber(event.target.value)}
          placeholder="L2026C"
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="expiry" className="mb-1 block text-sm font-medium text-slate-700">
          Validade
        </label>
        <input
          id="expiry"
          type="date"
          value={expiryDate}
          onChange={(event) => setExpiryDate(event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="quantity" className="mb-1 block text-sm font-medium text-slate-700">
          Quantidade recebida
        </label>
        <input
          id="quantity"
          required
          inputMode="decimal"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="cost" className="mb-1 block text-sm font-medium text-slate-700">
          Custo unitário (XOF)
        </label>
        <input
          id="cost"
          required
          inputMode="decimal"
          value={costPrice}
          onChange={(event) => setCostPrice(event.target.value)}
          className={inputClass}
        />
      </div>

      <div className="sm:col-span-2">
        <label htmlFor="supplier" className="mb-1 block text-sm font-medium text-slate-700">
          Fornecedor
        </label>
        <select
          id="supplier"
          value={supplierId}
          onChange={(event) => setSupplierId(event.target.value)}
          className={inputClass}
        >
          <option value="">Sem fornecedor</option>
          {suppliers.map((supplier) => (
            <option key={supplier.id} value={supplier.id}>
              {supplier.name}
            </option>
          ))}
        </select>
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
          {error}
        </p>
      ) : null}

      {done ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 sm:col-span-2">
          Entrada registada: {done}.
        </p>
      ) : null}

      <div className="sm:col-span-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? 'A registar…' : 'Registar entrada'}
        </button>
      </div>
    </form>
  );
}
