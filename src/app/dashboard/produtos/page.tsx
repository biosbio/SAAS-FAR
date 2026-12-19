import Link from 'next/link';
import { redirect } from 'next/navigation';
import { listProducts } from '@/lib/catalog';
import { formatNumber, formatXof } from '@/lib/format';
import { getSession } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function ProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; low?: string }>;
}) {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const params = await searchParams;
  const search = params.q ?? '';
  const lowStock = params.low === '1';

  const data = await listProducts(
    session.user.tenantId,
    session.user.id,
    { search, lowStock, limit: 200 },
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Produtos</h1>
        <p className="mt-1 text-sm text-slate-500">
          {data.total} produto(s){lowStock ? ' abaixo do stock mínimo' : ''}.
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-2" action="/dashboard/produtos">
        <div className="min-w-0 flex-1">
          <label
            htmlFor="q"
            className="mb-1 block text-sm font-medium text-slate-700"
          >
            Pesquisar
          </label>
          <input
            id="q"
            name="q"
            defaultValue={search}
            placeholder="Nome, SKU ou código de barras"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
          />
        </div>

        <label className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
          <input
            type="checkbox"
            name="low"
            value="1"
            defaultChecked={lowStock}
            className="h-4 w-4 rounded border-slate-300"
          />
          Só stock baixo
        </label>

        <button
          type="submit"
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
        >
          Filtrar
        </button>
      </form>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {data.items.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Nenhum produto encontrado.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Produto</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                  Categoria
                </th>
                <th className="px-4 py-2.5 text-right font-medium">Stock</th>
                <th className="hidden px-4 py-2.5 text-right font-medium sm:table-cell">
                  Mínimo
                </th>
                <th className="px-4 py-2.5 text-right font-medium">Preço</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((product) => {
                const stock = Number(product.stock);
                const min = Number(product.min_stock);
                const low = stock <= min;

                return (
                  <tr key={product.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <p className="font-medium">{product.name}</p>
                      <p className="text-xs text-slate-400">
                        {product.sku}
                        {product.barcode ? ` · ${product.barcode}` : ''}
                        {product.requires_prescription ? ' · receita' : ''}
                      </p>
                    </td>
                    <td className="hidden px-4 py-2.5 text-slate-600 md:table-cell">
                      {product.category ?? '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <span
                        className={
                          low
                            ? 'rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800'
                            : 'tabular-nums text-slate-700'
                        }
                      >
                        {formatNumber(stock)}
                      </span>
                    </td>
                    <td className="hidden px-4 py-2.5 text-right tabular-nums text-slate-500 sm:table-cell">
                      {formatNumber(min)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                      {formatXof(product.sale_price)}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link
                        href={`/dashboard/produtos/${product.id}`}
                        className="text-xs font-medium text-brand-700 hover:underline"
                      >
                        Editar
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
