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

export type UpdateProductInput = {
  tenantId: string;
  userId: string;
  productId: string;
  name: string;
  sku: string;
  barcode?: string | null;
  categoryId?: string | null;
  unit?: string;
  requiresPrescription?: boolean;
  taxRate?: number;
  purchasePrice?: number;
  salePrice: number;
  minStock?: number;
};

export async function updateProduct(
  input: UpdateProductInput,
): Promise<void> {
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

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      const current = await client.query<{
        sku: string;
        barcode: string | null;
        sale_price: string;
      }>(
        `SELECT sku, barcode, sale_price::text
           FROM products WHERE id = $1`,
        [input.productId],
      );

      if (current.rowCount === 0) {
        throw new ProductError('Produto inexistente.', 404);
      }

      if (input.categoryId) {
        const category = await client.query(
          'SELECT 1 FROM product_categories WHERE id = $1',
          [input.categoryId],
        );
        if (category.rowCount === 0) {
          throw new ProductError('Categoria inexistente.', 404);
        }
      }

      const duplicateSku = await client.query(
        'SELECT 1 FROM products WHERE sku = $1 AND id <> $2',
        [sku, input.productId],
      );
      if (duplicateSku.rowCount !== 0) {
        throw new ProductError('Já existe um produto com este SKU.', 409);
      }

      if (barcode) {
        const duplicateBarcode = await client.query(
          'SELECT 1 FROM products WHERE barcode = $1 AND id <> $2',
          [barcode, input.productId],
        );
        if (duplicateBarcode.rowCount !== 0) {
          throw new ProductError(
            'Já existe um produto com este código de barras.',
            409,
          );
        }
      }

      await client.query(
        `UPDATE products
            SET sku = $2, barcode = $3, name = $4, category_id = $5,
                unit = $6, requires_prescription = $7, tax_rate = $8,
                purchase_price = $9, sale_price = $10, min_stock = $11,
                updated_at = now()
          WHERE id = $1`,
        [
          input.productId,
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
    },
  );

  await writeAudit({
    tenantId: input.tenantId,
    actorUserId: input.userId,
    action: 'product.updated',
    entity: 'product',
    entityId: input.productId,
    after: {
      name,
      sku,
      barcode,
      salePrice: input.salePrice,
      minStock: input.minStock ?? 0,
    },
  });
}

export type ProductForEdit = {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  category_id: string | null;
  unit: string;
  requires_prescription: boolean;
  tax_rate: string;
  purchase_price: string;
  sale_price: string;
  min_stock: string;
  is_active: boolean;
};

export async function getProduct(
  tenantId: string,
  userId: string,
  productId: string,
): Promise<ProductForEdit | null> {
  return withTenant({ tenantId, userId }, async (client) => {
    const { rows } = await client.query<ProductForEdit>(
      `SELECT id, sku, barcode, name, category_id, unit,
              requires_prescription, tax_rate::text, purchase_price::text,
              sale_price::text, min_stock::text, is_active
         FROM products
        WHERE id = $1`,
      [productId],
    );

    return rows[0] ?? null;
  });
}
