'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { ProductForEdit } from '@/lib/products';

type Category = { id: string; name: string };

const inputClass =
  'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100';

export function ProductEditForm({
  product,
  categories,
  canPrice,
}: {
  product: ProductForEdit;
  categories: Category[];
  /** Preço/compra/imposto/receita e identidade (nome/SKU/barcode) só o administrador altera. */
  canPrice: boolean;
}) {
  const router = useRouter();
  const [form, setForm] = useState({
    name: product.name,
    sku: product.sku,
    barcode: product.barcode ?? '',
    categoryId: product.category_id ?? '',
    unit: product.unit,
    requiresPrescription: product.requires_prescription,
    taxRate: product.tax_rate,
    purchasePrice: product.purchase_price,
    salePrice: product.sale_price,
    minStock: product.min_stock,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(false);
    setLoading(true);

    try {
      const response = await fetch(`/api/products/${product.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          sku: form.sku,
          barcode: form.barcode.trim() || null,
          categoryId: form.categoryId || null,
          unit: form.unit,
          requiresPrescription: form.requiresPrescription,
          taxRate: Number(form.taxRate.replace(',', '.')) || 0,
          purchasePrice: Number(form.purchasePrice.replace(',', '.')) || 0,
          salePrice: Number(form.salePrice.replace(',', '.')) || 0,
          minStock: Number(form.minStock.replace(',', '.')) || 0,
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setError(data.error ?? 'Não foi possível guardar as alterações.');
        return;
      }

      setSaved(true);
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
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="name" className="mb-1 block text-sm font-medium text-slate-700">
            Nome
          </label>
          <input
            id="name"
            required
            disabled={!canPrice}
            value={form.name}
            onChange={(event) => set('name', event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="sku" className="mb-1 block text-sm font-medium text-slate-700">
            SKU
          </label>
          <input
            id="sku"
            required
            disabled={!canPrice}
            value={form.sku}
            onChange={(event) => set('sku', event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="barcode" className="mb-1 block text-sm font-medium text-slate-700">
            Código de barras
          </label>
          <input
            id="barcode"
            disabled={!canPrice}
            value={form.barcode}
            onChange={(event) => set('barcode', event.target.value)}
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
            onChange={(event) => set('categoryId', event.target.value)}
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
            onChange={(event) => set('unit', event.target.value)}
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
            disabled={!canPrice}
            onChange={(event) => set('purchasePrice', event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="salePrice" className="mb-1 block text-sm font-medium text-slate-700">
            Preço de venda (XOF)
          </label>
          <input
            id="salePrice"
            inputMode="decimal"
            required
            value={form.salePrice}
            disabled={!canPrice}
            onChange={(event) => set('salePrice', event.target.value)}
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
            disabled={!canPrice}
            onChange={(event) => set('taxRate', event.target.value)}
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
            onChange={(event) => set('minStock', event.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input
          type="checkbox"
          checked={form.requiresPrescription}
          disabled={!canPrice}
          onChange={(event) => set('requiresPrescription', event.target.checked)}
          className="h-4 w-4 rounded border-slate-300"
        />
        Exige receita médica
      </label>

      {!canPrice ? (
        <p className="text-xs text-slate-500">
          Nome, SKU, código de barras, preços, imposto e regra de receita só o administrador altera.
        </p>
      ) : null}

      {error ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {saved ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          Alterações guardadas.
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={loading}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-60"
        >
          {loading ? 'A guardar…' : 'Guardar alterações'}
        </button>
        <button
          type="button"
          onClick={() => router.push('/dashboard/produtos')}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
        >
          Cancelar
        </button>
      </div>
    </form>
  );
}
