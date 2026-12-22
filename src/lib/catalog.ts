import { withTenant } from './db';
import { can } from './rbac';

export type ProductRow = {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category: string | null;
  unit: string;
  sale_price: string;
  tax_rate: string;
  min_stock: string;
  stock: string;
  requires_prescription: boolean;
  is_active: boolean;
};

export type ProductList = {
  items: ProductRow[];
  total: number;
};

export type ProductQuery = {
  search?: string;
  onlyActive?: boolean;
  lowStock?: boolean;
  limit?: number;
  offset?: number;
};

export async function listProducts(
  tenantId: string,
  userId: string,
  query: ProductQuery = {},
): Promise<ProductList> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const offset = Math.max(query.offset ?? 0, 0);
  const search = query.search?.trim() ?? '';

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<{
      id: string;
      sku: string;
      barcode: string | null;
      name: string;
      category: string | null;
      unit: string;
      sale_price: string;
      tax_rate: string;
      min_stock: string;
      stock: string;
      requires_prescription: boolean;
      is_active: boolean;
      total: string;
    }>(
      `SELECT p.id,
              p.sku,
              p.barcode,
              p.name,
              c.name AS category,
              p.unit,
              p.sale_price::text,
              p.tax_rate::text,
              p.min_stock::text,
              coalesce(b.stock, 0)::text AS stock,
              p.requires_prescription,
              p.is_active,
              (count(*) OVER ())::text AS total
         FROM products p
         LEFT JOIN product_categories c ON c.id = p.category_id
         LEFT JOIN (
           SELECT product_id, sum(quantity_available) AS stock
             FROM product_batches
            WHERE expiry_date IS NULL OR expiry_date >= current_date
            GROUP BY product_id
         ) b ON b.product_id = p.id
        WHERE ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%'
               OR p.barcode = $1)
          AND ($2::boolean IS FALSE OR p.is_active)
          AND ($3::boolean IS FALSE OR coalesce(b.stock, 0) <= p.min_stock)
        ORDER BY p.name ASC
        LIMIT $4 OFFSET $5`,
      [
        search,
        query.onlyActive ?? false,
        query.lowStock ?? false,
        limit,
        offset,
      ],
    );

    return {
      items: rows.map(({ total, ...row }) => row),
      total: Number(rows[0]?.total ?? 0),
    };
  });
}

export type BatchRow = {
  id: string;
  product_id: string;
  product_name: string;
  batch_number: string;
  expiry_date: string | null;
  quantity_available: string;
  cost_price: string;
};

export async function listBatches(
  tenantId: string,
  userId: string,
  options: { expiringDays?: number; limit?: number; role?: string } = {},
): Promise<BatchRow[]> {
  // Custos de lote só com stock.manage (61), mesmo se a página falhar.
  if (!options.role || !can(options.role, 'stock.manage')) return [];
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const days = options.expiringDays ?? null;

  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<BatchRow>(
      `SELECT b.id,
              b.product_id,
              p.name AS product_name,
              b.batch_number,
              b.expiry_date::text,
              b.quantity_available::text,
              b.cost_price::text
         FROM product_batches b
         JOIN products p ON p.id = b.product_id
        WHERE b.quantity_available > 0
          AND ($1::int IS NULL OR (b.expiry_date IS NOT NULL
               AND b.expiry_date <= current_date + $1::int))
        ORDER BY b.expiry_date ASC NULLS LAST, p.name ASC
        LIMIT $2`,
      [days, limit],
    );

    return rows;
  });
}

export type CategoryRow = { id: string; name: string };

export async function listCategories(
  tenantId: string,
  userId: string,
): Promise<CategoryRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<CategoryRow>(
      'SELECT id, name FROM product_categories ORDER BY name ASC',
    );
    return rows;
  });
}

export type SupplierRow = { id: string; name: string };

export async function listSuppliers(
  tenantId: string,
  userId: string,
): Promise<SupplierRow[]> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<SupplierRow>(
      'SELECT id, name FROM suppliers WHERE is_active ORDER BY name ASC',
    );
    return rows;
  });
}
