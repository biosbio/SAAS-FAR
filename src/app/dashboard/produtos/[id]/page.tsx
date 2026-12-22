import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { listCategories } from '@/lib/catalog';
import { getProduct } from '@/lib/products';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { ProductEditForm } from './product-edit-form';

export const dynamic = 'force-dynamic';

export default async function ProductEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard');

  const [product, categories] = await Promise.all([
    getProduct(session.user.tenantId, session.user.id, id),
    listCategories(session.user.tenantId, session.user.id),
  ]);

  if (!product) notFound();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Editar produto
          </h1>
          <p className="mt-1 text-sm text-slate-500">{product.name}</p>
        </div>
        <Link
          href="/dashboard/produtos"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar aos produtos
        </Link>
      </div>

      <ProductEditForm
        product={product}
        categories={categories}
        canPrice={can(session.user.role, 'products.price')}
      />
    </div>
  );
}
