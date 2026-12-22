import { redirect } from 'next/navigation';
import { can } from '@/lib/rbac';
import { getSession } from '@/lib/session';
import { listSupplierDetails } from '@/lib/suppliers';
import { SupplierForm } from './supplier-form';

export const dynamic = 'force-dynamic';

export default async function SuppliersPage() {
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');
  // Detalhes de fornecedores (NIF/contactos) só com stock.manage (60).
  if (!can(session.user.role, 'stock.manage')) redirect('/dashboard');

  const suppliers = await listSupplierDetails(
    session.user.tenantId,
    session.user.id,
    session.user.role,
  );

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Fornecedores</h1>
        <p className="mt-1 text-sm text-slate-500">
          {suppliers.length} fornecedor(es) registado(s).
        </p>
      </div>

      <section className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        {suppliers.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-slate-400">
            Ainda não há fornecedores.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Nome</th>
                <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                  NIF
                </th>
                <th className="px-4 py-2.5 font-medium">Contacto</th>
                <th className="hidden px-4 py-2.5 font-medium md:table-cell">
                  Endereço
                </th>
                <th className="px-4 py-2.5 font-medium">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {suppliers.map((supplier) => (
                <tr key={supplier.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-medium">{supplier.name}</td>
                  <td className="hidden px-4 py-2.5 text-slate-600 sm:table-cell">
                    {supplier.nif ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {supplier.phone ?? supplier.email ?? '—'}
                  </td>
                  <td className="hidden px-4 py-2.5 text-slate-500 md:table-cell">
                    {supplier.address_line ?? '—'}
                  </td>
                  <td className="px-4 py-2.5">
                    <span
                      className={
                        supplier.is_active
                          ? 'rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700'
                          : 'rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500'
                      }
                    >
                      {supplier.is_active ? 'ativo' : 'inativo'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {can(session.user.role, 'stock.manage') ? <SupplierForm /> : null}
    </div>
  );
}
