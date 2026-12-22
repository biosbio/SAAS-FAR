import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { formatDateTime, formatXof } from '@/lib/format';
import { can } from '@/lib/rbac';
import { getSale } from '@/lib/sales';
import { getSession } from '@/lib/session';
import { getTenantSettings } from '@/lib/settings';
import { getTenantBranding } from '@/lib/branding';
import { PrintButton } from './print-button';
import { VoidForm } from './void-form';
import { ValidatePaymentButton } from '../../caixa/validate-payment-button';

export const dynamic = 'force-dynamic';

const METHOD_LABEL: Record<string, string> = {
  cash: 'Dinheiro',
  orange_money: 'Orange Money',
  teletaku: 'Teletaku',
  psi_cedeao: 'PSI / CEDEAO',
  card: 'Cartão',
  bank_transfer: 'Transferência',
  credit: 'Fiado',
};

export default async function SaleDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await getSession();

  if (!session) redirect('/login');
  if (!session.user.tenantId) redirect('/login');

  const detail = await getSale(
    session.user.tenantId,
    session.user.id,
    id,
    session.user.role,
  );

  if (!detail) notFound();

  const settings = await getTenantSettings(
    session.user.tenantId,
    session.user.id,
  );

  const branding = await getTenantBranding(
    session.user.tenantId,
    session.user.id,
  ).catch(() => null);
  const { sale, items, payments } = detail;
  const voided = sale.status === 'voided';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Venda {sale.series}/{sale.number}
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            {formatDateTime(sale.created_at)}
            {sale.cashier ? ` · ${sale.cashier}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <PrintButton />
          <Link
            href="/dashboard/vendas"
            className="text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            ← Voltar às vendas
          </Link>
        </div>
      </div>

      <header
        className="hidden border-b-2 pb-3 print:block"
        style={{ borderColor: branding?.palette.shades['600'] }}
      >
        <div className="flex items-center gap-3">
          {branding?.hasLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/api/branding/logo?v=${branding.logoVersion ?? 0}`}
              alt="Logo da farmácia"
              className="h-12 w-12 object-contain"
            />
          ) : (
            <span
              className="flex h-10 w-10 items-center justify-center rounded-xl text-sm font-bold text-white"
              style={{ backgroundColor: branding?.palette.shades['600'] }}
            >
              SF
            </span>
          )}
          <p className="text-lg font-bold">{settings?.name ?? 'Farmácia'}</p>
        </div>
        <p className="text-xs text-slate-600">
          {settings?.legal_name ? `${settings.legal_name} · ` : ''}
          {settings?.nif ? `NIF ${settings.nif} · ` : ''}
          {settings?.address_line ?? ''}
          {settings?.city ? `, ${settings.city}` : ''}
        </p>
        <p className="text-xs text-slate-600">
          {settings?.phone ?? ''}
          {settings?.email ? ` · ${settings.email}` : ''}
        </p>
        <p className="mt-2 text-sm font-semibold">
          Fatura {sale.series}/{sale.number} · {formatDateTime(sale.created_at)}
        </p>
        <p className="text-xs text-slate-600">
          Cliente: {sale.customer ?? 'Consumidor final'} · Operador:{' '}
          {sale.cashier ?? '—'}
        </p>
      </header>

      {voided ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p className="font-semibold">Venda anulada</p>
          <p className="mt-1">{sale.void_reason}</p>
          {sale.refund_amount && Number(sale.refund_amount) > 0 ? (
            <p className="mt-1">
              Reembolso registado: {formatXof(sale.refund_amount)}
              {sale.refund_method
                ? ` · ${METHOD_LABEL[sale.refund_method] ?? sale.refund_method}`
                : ''}
              {sale.refund_reference ? ` · ${sale.refund_reference}` : ''}
            </p>
          ) : null}
        </div>
      ) : null}

      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">Artigo</th>
              <th className="hidden px-4 py-2.5 font-medium sm:table-cell">
                Lote
              </th>
              <th className="px-4 py-2.5 text-right font-medium">Qtd.</th>
              <th className="px-4 py-2.5 text-right font-medium">Preço</th>
              <th className="px-4 py-2.5 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((item) => (
              <tr key={item.id}>
                <td className="px-4 py-2.5 font-medium">{item.description}</td>
                <td className="hidden px-4 py-2.5 text-slate-500 sm:table-cell">
                  {item.batch_number ?? '—'}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums">
                  {Number(item.quantity)}
                </td>
                <td className="px-4 py-2.5 text-right tabular-nums text-slate-600">
                  {formatXof(item.unit_price)}
                </td>
                <td className="px-4 py-2.5 text-right font-medium tabular-nums">
                  {formatXof(item.line_total)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="space-y-1.5 border-t border-slate-100 px-4 py-3 text-sm">
          <div className="flex justify-between">
            <span className="text-slate-600">Subtotal</span>
            <span className="tabular-nums">{formatXof(sale.subtotal)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-600">Desconto</span>
            <span className="tabular-nums">{formatXof(sale.discount)}</span>
          </div>
          <div className="flex justify-between border-t border-slate-100 pt-1.5 text-base font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatXof(sale.total)}</span>
          </div>
          {Number(sale.change) > 0 ? (
            <div className="flex justify-between text-emerald-700">
              <span>Troco</span>
              <span className="tabular-nums">{formatXof(sale.change)}</span>
            </div>
          ) : null}
        </div>
      </section>

      {sale.prescription_presentation !== 'not_required' ? (
        <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <h2 className="font-semibold">Receita médica</h2>
          {sale.prescription_presentation === 'not_presented' ? (
            <p className="mt-1">
              Vendido sem receita apresentada (cliente indicou o remédio).
            </p>
          ) : sale.prescription_presentation === 'photo' ? (
            <p className="mt-1">Cliente apresentou foto da receita.</p>
          ) : null}
          {sale.doctor_name || sale.doctor_license ? (
            <p className="mt-1">
              Prescritor: {sale.doctor_name ?? '—'}
              {sale.doctor_license ? ` · ${sale.doctor_license}` : ''}
            </p>
          ) : null}
          {sale.prescription_issued_at ? (
            <p className="mt-1 text-xs text-amber-800">
              Emitida em {sale.prescription_issued_at}
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold">Pagamentos</h2>
          <ul className="mt-3 space-y-2">
            {payments.map((payment) => (
              <li
                key={payment.id}
                className="flex items-center justify-between gap-2 text-sm"
              >
                <span className="text-slate-600">
                  {METHOD_LABEL[payment.method] ?? payment.method}
                  {payment.reference ? ` · ${payment.reference}` : ''}
                  {payment.status === 'pending' ? (
                    <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                      por validar
                    </span>
                  ) : payment.status === 'rejected' ? (
                    <span className="ml-2 rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">
                      rejeitado
                      {sale.customer_id
                        ? ' · virou fiado'
                        : ' · valor por cobrar'}
                    </span>
                  ) : payment.confirmed_by_name ? (
                    <span className="text-xs text-slate-400">
                      {' '}
                      · validado por {payment.confirmed_by_name}
                    </span>
                  ) : null}
                  {payment.status === 'rejected' ? (
                    <span className="block text-xs text-red-700">
                      {payment.rejected_by_name
                        ? `Rejeitado por ${payment.rejected_by_name}`
                        : 'Rejeitado'}
                      {payment.rejection_reason
                        ? `: ${payment.rejection_reason}`
                        : ''}
                      {sale.customer_id
                        ? ' — valor por cobrar ao cliente (fiado).'
                        : ' — valor por cobrar/perda, sinalizado nos Relatórios.'}
                    </span>
                  ) : null}
                  {payment.method === 'credit' && payment.notes ? (
                    <span className="block text-xs text-slate-400">
                      {payment.notes}
                    </span>
                  ) : null}
                </span>
                <span className="flex items-center gap-2">
                  {payment.status === 'pending' &&
                  !voided &&
                  can(session.user.role, 'payments.validate') &&
                  sale.cashier_id !== session.user.id ? (
                    <ValidatePaymentButton
                      kind="sale"
                      ownerId={sale.id}
                      paymentId={payment.id}
                    />
                  ) : null}
                  <span className="font-medium tabular-nums">
                    {formatXof(payment.amount)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        {!voided && can(session.user.role, 'sales.void') ? (
          <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
            <h2 className="text-sm font-semibold">Anular venda</h2>
            <p className="mt-1 text-xs text-slate-500">
              A venda fica registada, o stock é reposto e o reembolso ao
              cliente sai da caixa aberta. Quem fez a venda não pode
              anulá-la. A operação fica na auditoria.
            </p>
            <VoidForm saleId={sale.id} />
          </section>
        ) : null}
      </div>

      <footer className="hidden border-t border-slate-300 pt-2 text-xs text-slate-600 print:block">
        <p>{settings?.invoice_footer ?? 'Obrigado pela preferência.'}</p>
        <p className="mt-1">
          Documento emitido por SAAS-FAR · {formatDateTime(sale.created_at)}
        </p>
      </footer>
    </div>
  );
}
