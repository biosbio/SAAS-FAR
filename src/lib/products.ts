import { insertAudit } from './audit';
import { withTenant } from './db';
import { can } from './rbac';

export class ProductError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'ProductError';
    this.status = status;
  }
}

export type SensitiveProductFields = {
  salePrice: number;
  purchasePrice: number;
  taxRate: number;
  requiresPrescription: boolean;
  /** Identidade do produto (reauditoria): trocar barcode/SKU/nome aponta
   *  o código de um produto barato para um caro (ou o contrário) e
   *  contorna preço/receita só-admin sem tocar no preço. */
  name?: string;
  sku?: string;
  barcode?: string | null;
};

/** Campos cuja alteração é preço/política/identidade: só products.price. */
export function sensitiveProductChanges(
  before: SensitiveProductFields,
  after: SensitiveProductFields,
): string[] {
  const changes: string[] = [];
  if (
    after.name !== undefined &&
    before.name !== undefined &&
    before.name.trim() !== after.name.trim()
  ) {
    changes.push('nome');
  }
  if (
    after.sku !== undefined &&
    before.sku !== undefined &&
    before.sku.trim() !== after.sku.trim()
  ) {
    changes.push('SKU');
  }
  if (
    after.barcode !== undefined &&
    (before.barcode?.trim() || null) !== (after.barcode?.trim() || null)
  ) {
    changes.push('código de barras');
  }
  if (Math.abs(before.salePrice - after.salePrice) > 0.0001) {
    changes.push('preço de venda');
  }
  if (Math.abs(before.purchasePrice - after.purchasePrice) > 0.0001) {
    changes.push('preço de compra');
  }
  if (Math.abs(before.taxRate - after.taxRate) > 0.0001) {
    changes.push('taxa de imposto');
  }
  if (before.requiresPrescription !== after.requiresPrescription) {
    changes.push('sujeito a receita');
  }
  return changes;
}

export type CreateProductInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem cria — definir preço/receita exige products.price. */
  role: string;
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
  // Criar produto já define preço e flag de receita: sem isto, quem não
  // pode alterar preço criava um produto gémeo barato e vendia-o (34).
  if (!can(input.role, 'products.price')) {
    throw new ProductError(
      'Só o administrador pode criar produtos com preço e regra de receita. Peça ao administrador.',
      403,
    );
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

      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'product.created',
        entity: 'product',
        entityId: rows[0].id,
        after: {
          name: rows[0].name,
          sku: rows[0].sku,
          barcode,
          salePrice: input.salePrice,
          purchasePrice: input.purchasePrice ?? 0,
          taxRate: input.taxRate ?? 0,
          requiresPrescription: input.requiresPrescription ?? false,
          minStock: input.minStock ?? 0,
        },
      });
      return rows[0];
    },
  );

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
      const current = await client.query<{ is_active: boolean }>(
        'SELECT is_active FROM products WHERE id = $1 FOR UPDATE',
        [input.productId],
      );
      if (current.rowCount === 0) {
        throw new ProductError('Produto inexistente.', 404);
      }
      await client.query('UPDATE products SET is_active = $2 WHERE id = $1', [
        input.productId,
        input.isActive,
      ]);
      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: input.isActive ? 'product.activated' : 'product.deactivated',
        entity: 'product',
        entityId: input.productId,
        before: { isActive: current.rows[0].is_active },
        after: { isActive: input.isActive },
      });
      return current.rows[0].is_active;
    },
  );
}

export type UpdateProductInput = {
  tenantId: string;
  userId: string;
  /** Papel de quem edita — preço/receita/taxa só com products.price. */
  role: string;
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

  const after = {
    name,
    sku,
    barcode,
    categoryId: input.categoryId ?? null,
    unit: input.unit?.trim() || 'un',
    requiresPrescription: input.requiresPrescription ?? false,
    taxRate: input.taxRate ?? 0,
    purchasePrice: input.purchasePrice ?? 0,
    salePrice: input.salePrice,
    minStock: input.minStock ?? 0,
  };

  await withTenant(
    { tenantId: input.tenantId, userId: input.userId },
    async (client) => {
      // FOR UPDATE: a comparação preço/receita e a escrita são atómicas
      // face a vendas (FOR SHARE) e a outra edição simultânea (90).
      const current = await client.query<{
        name: string;
        sku: string;
        barcode: string | null;
        category_id: string | null;
        unit: string;
        requires_prescription: boolean;
        tax_rate: string;
        purchase_price: string;
        sale_price: string;
        min_stock: string;
      }>(
        `SELECT name, sku, barcode, category_id, unit,
                requires_prescription, tax_rate::text,
                purchase_price::text, sale_price::text, min_stock::text
           FROM products WHERE id = $1 FOR UPDATE`,
        [input.productId],
      );

      if (current.rowCount === 0) {
        throw new ProductError('Produto inexistente.', 404);
      }
      const row = current.rows[0];
      const beforeSnapshot = {
        name: row.name,
        sku: row.sku,
        barcode: row.barcode,
        categoryId: row.category_id,
        unit: row.unit,
        requiresPrescription: row.requires_prescription,
        taxRate: Number(row.tax_rate),
        purchasePrice: Number(row.purchase_price),
        salePrice: Number(row.sale_price),
        minStock: Number(row.min_stock),
      };

      const sensitive = sensitiveProductChanges(beforeSnapshot, after);
      if (sensitive.length > 0 && !can(input.role, 'products.price')) {
        throw new ProductError(
          `Só o administrador pode alterar ${sensitive.join(', ')} (preço, receita e identidade do produto). Os restantes dados podem ser editados sem mexer nestes campos.`,
          403,
        );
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
          after.sku,
          after.barcode,
          after.name,
          after.categoryId,
          after.unit,
          after.requiresPrescription,
          after.taxRate,
          after.purchasePrice,
          after.salePrice,
          after.minStock,
        ],
      );

      // Antes/depois completos na MESMA transação, incluindo
      // identidade (nome/SKU/barcode), receita, custo e taxa.
      await insertAudit(client, {
        tenantId: input.tenantId,
        actorUserId: input.userId,
        actorRole: input.role,
        action: 'product.updated',
        entity: 'product',
        entityId: input.productId,
        before: beforeSnapshot,
        after,
      });
      return beforeSnapshot;
    },
  );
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
