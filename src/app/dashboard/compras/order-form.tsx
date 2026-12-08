'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

type Product = {
  id: string;
  name: string;
  sku: string;
  purchase_price: string;
};

type Supplier = { id: string; name: string };

type Line = {
  productId: string;
  name: string;
  quantity: string;
  unitCost: string;
  batchNumber: string;
  expiryDate: string;
};

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

const XOF = new Intl.NumberFormat('pt-PT', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

export function OrderForm({ suppliers }: { suppliers: Supplier[] }) {
  const router = useRouter();
  const [supplierId, setSupplierId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const term = query.trim();
    if (term.length === 0) {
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
  }, [query]);

  const total = lines.reduce(
    (sum, line) =>
      sum +
      (Number(line.quantity.replace(',', '.')) || 0) *
        (Number(line.unitCost.replace(',', '.')) || 0),
    0,
  );

  function addProduct(product: Product) {
    setLines((current) => {
      if (current.some((line) => line.productId === product.id)) {
        return current;
      }

      return [
        ...current,
        {
          productId: product.id,
          name: product.name,
          quantity: '1',
          unitCost: product.purchase_price ?? '0',
          batchNumber: '',
          expiryDate: '',
        },
      ];
    });
    setQuery('');
    setResults([]);
  }

  function updateLine(productId: string, patch: Partial<Line>) {
    setLines((current) =>
      current.map((line) =>
        line.productId === productId ? { ...line, ...patch } : line,
      ),
    );
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!supplierId) {
      setError('Escolha o fornecedor.');
      return;
    }
    if (lines.length === 0) {
      setError('Adicione pelo menos um produto.');
      return;
    }

    setLoading(true);

    try {
      const response = await fetch('/api/purchases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierId,
          notes: notes.trim() || null,
          items: lines.map((line) => ({
            productId: line.productId,
            quantity: Number(line.quantity.replace(',', '.')) || 0,
            unitCost: Number(line.unitCost.replace(',', '.')) || 0,
            batchNumber: line.batchNumber.trim() || null,
            expiryDate: line.expiryDate || null,
          })),
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        order?: { id: string; number: string };
      };

      if (!response.ok || !data.order) {
        setError(data.error ?? 'Não foi possível criar a encomenda.');
        return;
      }

      router.push(`/dashboard/compras/${data.order.id}`);
    } catch {
      setError('Falha de ligação ao servidor.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <h2 className="text-sm font-semibold">Nova encomenda</h2>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="supplier" className="mb-1 block text-sm font-medium text-slate-700">
            Fornecedor
          </label>
          <select
            id="supplier"
            required
            value={supplierId}
            onChange={(event) => setSupplierId(event.target.value)}
            className={inputClass}
          >
            <option value="">Escolher…</option>
            {suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>
                {supplier.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="notes" className="mb-1 block text-sm font-medium text-slate-700">
            Notas
          </label>
          <input
            id="notes"
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Ex.: reposição mensal"
            className={inputClass}
          />
        </div>
      </div>

      <div className="relative">
        <label htmlFor="product" className="mb-1 block text-sm font-medium text-slate-700">
          Adicionar produto
        </label>
        <input
          id="product"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Pesquisar por nome, SKU ou código de barras"
          className={inputClass}
        />
        {results.length > 0 ? (
          <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
            {results.map((product) => (
              <li key={product.id}>
                <button
                  type="button"
                  onClick={() => addProduct(product)}
                  className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
                >
                  <span className="min-w-0 truncate">{product.name}</span>
                  <span className="whitespace-nowrap text-xs text-slate-400">
                    {product.sku}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {lines.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 font-medium">Produto</th>
                <th className="px-3 py-2 font-medium">Qtd.</th>
                <th className="px-3 py-2 font-medium">Custo</th>
                <th className="px-3 py-2 font-medium">Lote</th>
                <th className="px-3 py-2 font-medium">Validade</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map((line) => (
                <tr key={line.productId}>
                  <td className="px-3 py-2 font-medium">{line.name}</td>
                  <td className="px-3 py-2">
                    <input
                      inputMode="decimal"
                      value={line.quantity}
                      onChange={(event) =>
                        updateLine(line.productId, { quantity: event.target.value })
                      }
                      className="w-20 rounded border border-slate-300 px-2 py-1 text-sm tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      inputMode="decimal"
                      value={line.unitCost}
                      onChange={(event) =>
                        updateLine(line.productId, { unitCost: event.target.value })
                      }
                      className="w-24 rounded border border-slate-300 px-2 py-1 text-sm tabular-nums"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      value={line.batchNumber}
                      onChange={(event) =>
                        updateLine(line.productId, {
                          batchNumber: event.target.value,
                        })
                      }
                      placeholder="opcional"
                      className="w-28 rounded border border-slate-300 px-2 py-1 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="date"
                      value={line.expiryDate}
                      onChange={(event) =>
                        updateLine(line.productId, {
                          expiryDate: event.target.value,
                        })
                      }
                      className="rounded border border-slate-300 px-2 py-1 text-sm"
                    />
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        setLines((current) =>
                          current.filter(
                            (item) => item.productId !== line.productId,
                          ),
                        )
                      }
                      className="text-xs font-medium text-slate-400 hover:text-red-600"
                    >
                      Remover
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
        <span className="text-slate-500">Total da encomenda</span>
        <span className="text-base font-semibold tabular-nums">
          {XOF.format(total)}
        </span>
      </div>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={loading}
        className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
      >
        {loading ? 'A criar…' : 'Criar encomenda'}
      </button>
    </form>
  );
}
