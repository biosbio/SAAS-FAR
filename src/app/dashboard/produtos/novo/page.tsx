import { redirect } from 'next/navigation';
import { listCategories } from '@/lib/catalog';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { ProductForm } from './product-form';

export const dynamic = 'force-dynamic';

export default async function NewProductPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  // Criar produto define preço/receita: só administrador (products.price).
  if (!can(session.user.role, 'products.price')) redirect('/dashboard/produtos');

  const categories = await listCategories(
    session.user.tenantId,
    session.user.id,
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Novo produto</h1>
        <p className="mt-1 text-sm text-slate-500">
          O stock entra depois, na receção de lotes.
        </p>
      </div>

      <ProductForm categories={categories} />
    </div>
  );
}
