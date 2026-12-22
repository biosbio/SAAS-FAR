import { withTenant } from './db';

export type PrescriptionRow = {
  id: string;
  doctor_name: string | null;
  doctor_license: string | null;
  issued_at: string | null;
  created_at: string;
  customer: string | null;
  created_by_name: string | null;
  sale_id: string | null;
  sale_number: string | null;
};

export async function listPrescriptions(
  tenantId: string,
  userId: string,
  options: { limit?: number; search?: string } = {},
): Promise<PrescriptionRow[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const search = options.search?.trim() ?? '';

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<PrescriptionRow>(
      `SELECT p.id, p.doctor_name, p.doctor_license,
              to_char(p.issued_at, 'YYYY-MM-DD') AS issued_at,
              p.created_at,
              c.name AS customer,
              u.full_name AS created_by_name,
              s.id AS sale_id,
              s.series || '/' || s.number AS sale_number
         FROM prescriptions p
         LEFT JOIN customers c ON c.id = p.customer_id
         LEFT JOIN users u ON u.id = p.created_by
         LEFT JOIN sales s ON s.prescription_id = p.id
        WHERE ($2 = '' OR p.doctor_name ILIKE '%' || $2 || '%'
               OR c.name ILIKE '%' || $2 || '%')
        ORDER BY p.created_at DESC
        LIMIT $1`,
      [limit, search],
    );

    return rows;
  });
}
