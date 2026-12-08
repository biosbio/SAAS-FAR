import { writeAudit } from './audit';
import { withTenant } from './db';

export class ProductError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ProductError';
    this.status = status;
  }
}

export type CreateProductInput = {
  tenantId: string;
  userId: string;
  sku: string;
  barcode?: string | null;
  name: string;
  categoryId?: string | null;
  unit?: string;
  requiresPrescription?: boolean;
  taxRate?: number;
  purchasePrice?: number;
  salePrice: number;
  minStock?: number;
};

export type CreatedProduct = { id: string; name: string; sku: string };

export async function createProduct(
  input: CreateProductInput,
): Promise<CreatedProduct> {
  const name = input.name.trim();
  const sku = input.sku.trim();
  const barcode = input.barcode?.trim() || null;

  if (name.length < 2) {
    throw new ProductError('O nome do produto é demasiado curto.', 400);
  }
  if (sku === '') {
    throw new ProductError('Indique o código interno (SKU).', 400);
  }
  if (!Number.isFinite(input.salePrice) || input.salePrice < 0) {
    throw new ProductError('Preço de venda inválido.', 400);
  }
  if (input.taxRate !== undefined && (input.taxRate < 0 || input.taxRate > 100)) {
    throw new ProductError('Taxa de imposto inválida.', 400);
  }

  const product = await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      if (input.categoryId) {
        const category = await client.query(
          'SELECT 1 FROM product_categories WHERE id = $1',
          [input.categoryId],
        );
        if (category.rowCount === 0) {
          throw new ProductError('Categoria inexistente.', 404);
        }
      }

      const existing = await client.query(
        'SELECT 1 FROM products WHERE sku = $1',
        [sku],
      );
      if (existing.rowCount !== 0) {
        throw new ProductError('Já existe um produto com este SKU.', 409);
      }

      if (barcode) {
        const duplicate = await client.query(
          'SELECT 1 FROM products WHERE barcode = $1',
          [barcode],
        );
        if (duplicate.rowCount !== 0) {
          throw new ProductError('Já existe um produto com este código de barras.', 409);
        }
      }

      const { rows } = await client.query<CreatedProduct>(
        `INSERT INTO products
           (tenant_id, sku, barcode, name, category_id, unit,
            requires_prescription, tax_rate, purchase_price, sale_price,
            min_stock)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id, name, sku`,
        [
          input.tenantId,
          sku,
          barcode,
          name,
          input.categoryId ?? null,
          input.unit?.trim() || 'un',
          input.requiresPrescription ?? false,
          input.taxRate ?? 0,
          input.purchasePrice ?? 0,
          input.salePrice,
          input.minStock ?? 0,
        ],
      );

      return rows[0];
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'product.created',
    entity: 'product',
    entityId: product.id,
    after: { name: product.name, sku: product.sku },
  });

  return product;
}

export type ToggleProductInput = {
  tenantId: string;
  userId: string;
  productId: string;
  isActive: boolean;
};

export async function setProductActive(
  input: ToggleProductInput,
): Promise<void> {
  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const result = await client.query(
        'UPDATE products SET is_active = $2 WHERE id = $1',
        [input.productId, input.isActive],
      );
      if (result.rowCount === 0) {
        throw new ProductError('Produto inexistente.', 404);
      }
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: input.isActive ? 'product.activated' : 'product.deactivated',
    entity: 'product',
    entityId: input.productId,
  });
}
