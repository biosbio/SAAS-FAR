'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

type Category = { id: string; name: string };

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function ProductForm({ categories }: { categories: Category[] }) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: '',
    sku: '',
    barcode: '',
    categoryId: '',
    unit: 'cx',
    salePrice: '',
    purchasePrice: '',
    taxRate: '0',
    minStock: '5',
    requiresPrescription: false,
  });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function update<K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const response = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          sku: form.sku,
          barcode: form.barcode.trim() || null,
          categoryId: form.categoryId || null,
          unit: form.unit,
          salePrice: Number(form.salePrice.replace(',', '.')) || 0,
          purchasePrice: Number(form.purchasePrice.replace(',', '.')) || 0,
          taxRate: Number(form.taxRate.replace(',', '.')) || 0,
          minStock: Number(form.minStock.replace(',', '.')) || 0,
          requiresPrescription: form.requiresPrescription,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível criar o produto.');
        return;
      }

      router.replace('/dashboard/produtos');
      router.refresh();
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
      <div className="sm:col-span-2">
        <label htmlFor="name" className="mb-1 block text-sm font-medium text-slate-700">
          Nome
        </label>
        <input
          id="name"
          required
          value={form.name}
          onChange={(event) => update('name', event.target.value)}
          placeholder="Paracetamol 500 mg 20 comp"
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="sku" className="mb-1 block text-sm font-medium text-slate-700">
          Código interno (SKU)
        </label>
        <input
          id="sku"
          required
          value={form.sku}
          onChange={(event) => update('sku', event.target.value)}
          placeholder="PARA500-20"
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="barcode" className="mb-1 block text-sm font-medium text-slate-700">
          Código de barras
        </label>
        <input
          id="barcode"
          value={form.barcode}
          onChange={(event) => update('barcode', event.target.value)}
          placeholder="5601234500011"
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="category" className="mb-1 block text-sm font-medium text-slate-700">
          Categoria
        </label>
        <select
          id="category"
          value={form.categoryId}
          onChange={(event) => update('categoryId', event.target.value)}
          className={inputClass}
        >
          <option value="">Sem categoria</option>
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor="unit" className="mb-1 block text-sm font-medium text-slate-700">
          Unidade
        </label>
        <input
          id="unit"
          value={form.unit}
          onChange={(event) => update('unit', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="salePrice" className="mb-1 block text-sm font-medium text-slate-700">
          Preço de venda (XOF)
        </label>
        <input
          id="salePrice"
          required
          inputMode="decimal"
          value={form.salePrice}
          onChange={(event) => update('salePrice', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="purchasePrice" className="mb-1 block text-sm font-medium text-slate-700">
          Preço de compra (XOF)
        </label>
        <input
          id="purchasePrice"
          inputMode="decimal"
          value={form.purchasePrice}
          onChange={(event) => update('purchasePrice', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="taxRate" className="mb-1 block text-sm font-medium text-slate-700">
          Imposto (%)
        </label>
        <input
          id="taxRate"
          inputMode="decimal"
          value={form.taxRate}
          onChange={(event) => update('taxRate', event.target.value)}
          className={inputClass}
        />
      </div>

      <div>
        <label htmlFor="minStock" className="mb-1 block text-sm font-medium text-slate-700">
          Stock mínimo
        </label>
        <input
          id="minStock"
          inputMode="decimal"
          value={form.minStock}
          onChange={(event) => update('minStock', event.target.value)}
          className={inputClass}
        />
      </div>

      <label className="flex items-center gap-2 text-sm text-slate-700 sm:col-span-2">
        <input
          type="checkbox"
          checked={form.requiresPrescription}
          onChange={(event) =>
            update('requiresPrescription', event.target.checked)
          }
          className="h-4 w-4 rounded border-slate-300"
        />
        Exige receita médica
      </label>

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 sm:col-span-2">
          {error}
        </p>
      ) : null}

      <div className="flex gap-2 sm:col-span-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? 'A guardar…' : 'Criar produto'}
        </button>
        <button
          type="button"
          onClick={() => router.back()}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
        >
          Cancelar
        </button>
      </div>
    </form>
  );
}
