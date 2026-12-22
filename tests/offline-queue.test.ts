import { describe, expect, it } from 'vitest';
import {
  autoSyncEligible,
  cacheAge,
  canDeleteQueuedSale,
  classifySyncStatus,
  clearOfflineSession,
  enqueueSale,
  makePendingSale,
  noteIdentity,
  otherUsersQueueCount,
  readCatalogCache,
  readCustomersCache,
  readGeneration,
  readIdentity,
  readLegacyQueue,
  readQueue,
  sanitizeCachedCustomer,
  sanitizeCachedProduct,
  visibleQueueItems,
  writeCatalogCache,
  writeCustomersCache,
  writeQueue,
  CATALOG_KEY,
  QUEUE_KEY,
  type KVStorage,
  type OfflineIdentity,
} from '../src/lib/offline-search';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

function fakeStorage(quotaBytes = Infinity): KVStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      const total =
        [...map.entries()]
          .filter(([k]) => k !== key)
          .reduce((sum, [, v]) => sum + v.length, 0) + value.length;
      if (total > quotaBytes) {
        const error = new Error('quota');
        error.name = 'QuotaExceededError';
        throw error;
      }
      map.set(key, value);
    },
  };
}

const tech: OfflineIdentity = {
  tenantId: 'tenant-a',
  userId: 'user-tech',
  role: 'technician',
  email: 'tech@a.example',
  fullName: 'Técnico A',
  tenantSlug: 'farmacia-a',
};
const admin: OfflineIdentity = {
  ...tech,
  userId: 'user-admin',
  role: 'pharmacy_admin',
  email: 'admin@a.example',
  fullName: 'Admin A',
};
const otherTenant: OfflineIdentity = {
  ...tech,
  tenantId: 'tenant-b',
  userId: 'user-b',
  tenantSlug: 'farmacia-b',
};

function sale(identity: OfflineIdentity, createdAt = new Date().toISOString()) {
  const localId = crypto.randomUUID();
  return makePendingSale({
    identity,
    localId,
    createdAt,
    label: '1 linha(s) · 350 XOF',
    payload: {
      items: [{ productId: UUID, quantity: 1 }],
      payments: [{ method: 'cash', amount: 350, reference: null }],
      localId,
      terminalCreatedAt: createdAt,
      creatorUserId: identity.userId,
    },
  });
}

describe('fila ligada ao criador (achados 18, 63)', () => {
  it('outro utilizador não vê nem sincroniza; admin da mesma farmácia vê', () => {
    const item = sale(tech);
    expect(visibleQueueItems([item], tech)).toHaveLength(1);
    expect(visibleQueueItems([item], { ...tech, userId: 'outro' })).toHaveLength(0);
    expect(visibleQueueItems([item], admin)).toHaveLength(1);
    expect(visibleQueueItems([item], otherTenant)).toHaveLength(0);
    // Sem marca desta sessão (herdada/plantada) nunca sincroniza sozinha.
    expect(autoSyncEligible(item, tech)).toBe(false);
    expect(autoSyncEligible(item, admin)).toBe(false);
    expect(otherUsersQueueCount([item], { ...tech, userId: 'outro' })).toBe(1);
    expect(otherUsersQueueCount([item], otherTenant)).toBe(0);
  });

  it('apagar: só gerente/admin da mesma farmácia, só recusada ou expirada', () => {
    const item = sale(tech);
    expect(canDeleteQueuedSale(item, tech)).toBe(false);
    expect(canDeleteQueuedSale(item, admin)).toBe(false);
    const refused = { ...item, syncError: 'recusada' };
    expect(canDeleteQueuedSale(refused, tech)).toBe(false);
    expect(canDeleteQueuedSale(refused, admin)).toBe(true);
    expect(canDeleteQueuedSale(refused, { ...admin, tenantId: 'tenant-b' })).toBe(false);
    const old = sale(tech, new Date(Date.now() - 8 * 86400000).toISOString());
    expect(canDeleteQueuedSale(old, admin)).toBe(true);
    expect(autoSyncEligible(old, tech)).toBe(false);
  });

  it('payload adulterado não entra na fila lida', () => {
    const storage = fakeStorage();
    const item = sale(tech);
    expect(enqueueSale(item, storage)).toBe(true);
    const raw = JSON.parse(storage.map.get(QUEUE_KEY)!) as Array<Record<string, unknown>>;
    (raw[0].payload as Record<string, unknown>).discount = 99999;
    storage.map.set(QUEUE_KEY, JSON.stringify(raw));
    const read = readQueue(storage);
    expect(read.items).toHaveLength(0);
    expect(read.invalidCount).toBe(1);
  });

  it('fila antiga sem dono fica em quarentena legível só como resumo', () => {
    const storage = fakeStorage();
    storage.map.set(
      'saasfar.pendingSales.v1',
      JSON.stringify([
        { localId: 'old-1', label: '2 linha(s)', createdAt: '2026-12-01T10:00:00Z', payload: { prescription: {} } },
      ]),
    );
    const legacy = readLegacyQueue(storage);
    expect(legacy).toHaveLength(1);
    expect(legacy[0]).not.toHaveProperty('payload');
  });
});

describe('classificação de sincronização (achado 20)', () => {
  it('transitório não é recusa permanente', () => {
    for (const status of [401, 403, 408, 409, 423, 429, 500, 502, 503]) {
      expect(classifySyncStatus(status)).toBe('transient');
    }
    for (const status of [400, 404, 422]) {
      expect(classifySyncStatus(status)).toBe('permanent');
    }
    expect(classifySyncStatus(201)).toBe('ok');
  });
});

describe('armazenamento cheio (achado 21)', () => {
  it('enqueue confirma por leitura de volta e falha sem confirmar', () => {
    const item = sale(tech);
    const roomy = fakeStorage();
    expect(enqueueSale(item, roomy)).toBe(true);
    expect(readQueue(roomy).items).toHaveLength(1);

    const full = fakeStorage(10);
    expect(enqueueSale(item, full)).toBe(false);
    expect(readQueue(full).items).toHaveLength(0);
  });

  it('em falta de espaço apaga as cópias antes de desistir da fila', () => {
    const storage = fakeStorage(4000);
    noteIdentity(tech, storage);
    writeCatalogCache(
      tech,
      Array.from({ length: 20 }, (_, i) => ({
        id: UUID,
        sku: `SKU-${i}`,
        barcode: null,
        name: `Produto de teste número ${i} com nome comprido`,
        unit: 'cx',
        sale_price: '350',
        tax_rate: '0',
        stock: '10',
        requires_prescription: false,
        is_active: true,
      })),
      storage,
    );
    expect(storage.map.has(CATALOG_KEY)).toBe(true);
    expect(enqueueSale(sale(tech), storage)).toBe(true);
    expect(readQueue(storage).items).toHaveLength(1);
  });

  it('writeQueue devolve false quando nem a fila cabe', () => {
    expect(writeQueue([sale(tech)], fakeStorage(5))).toBe(false);
  });
});

describe('cópias com dono, validade e forma (achados 19, 23, 48, 49, 86)', () => {
  it('cópia de outro utilizador/farmácia não é lida', () => {
    const storage = fakeStorage();
    writeCustomersCache(tech, [{ id: UUID, name: 'Maria José', phone: '955' }], storage);
    expect(readCustomersCache(tech, storage)?.items).toHaveLength(1);
    expect(readCustomersCache(admin, storage)).toBeNull();
    expect(readCustomersCache(otherTenant, storage)).toBeNull();
  });

  it('resultado vazio substitui a cópia anterior de clientes', () => {
    const storage = fakeStorage();
    writeCustomersCache(tech, [{ id: UUID, name: 'Maria José', phone: '955' }], storage);
    writeCustomersCache(tech, [], storage);
    expect(readCustomersCache(tech, storage)?.items).toHaveLength(0);
  });

  it('campos sensíveis do cliente nunca vão para a cópia', () => {
    const clean = sanitizeCachedCustomer({
      id: UUID,
      name: 'Maria José',
      phone: '955 123 456',
      email: 'maria@example.com',
      notes: 'nota privada',
      credit_limit: '50000',
      balance: '12000',
      total_spent: '99000',
    });
    expect(clean).toEqual({ id: UUID, name: 'Maria José', phone: '955 123 456' });
  });

  it('linha envenenada (id inválido, preço negativo, receita não-booleana) é rejeitada', () => {
    const base = {
      id: UUID,
      sku: 'PARA500',
      barcode: null,
      name: 'Paracetamol 500 mg',
      unit: 'cx',
      sale_price: '350',
      tax_rate: '0',
      stock: '10',
      requires_prescription: false,
      is_active: true,
    };
    expect(sanitizeCachedProduct(base)).not.toBeNull();
    expect(sanitizeCachedProduct({ ...base, id: 'nao-uuid' })).toBeNull();
    expect(sanitizeCachedProduct({ ...base, sale_price: '-1' })).toBeNull();
    expect(sanitizeCachedProduct({ ...base, requires_prescription: 'false' })).toBeNull();
    expect(sanitizeCachedCustomer({ id: UUID2, name: 'X', phone: null })).toBeNull();
  });

  it('produto desativado não fica na cópia', () => {
    const storage = fakeStorage();
    const stored = writeCatalogCache(
      tech,
      [
        {
          id: UUID, sku: 'A', barcode: null, name: 'Produto ativo', unit: 'cx',
          sale_price: '100', tax_rate: '0', stock: '5',
          requires_prescription: false, is_active: true,
        },
        {
          id: UUID2, sku: 'B', barcode: null, name: 'Produto desativado', unit: 'cx',
          sale_price: '100', tax_rate: '0', stock: '5',
          requires_prescription: true, is_active: false,
        },
      ],
      storage,
    );
    expect(stored).toBe(1);
    expect(readCatalogCache(tech, storage)?.items[0]?.name).toBe('Produto ativo');
  });

  it('validade: fresca, antiga após 12 h, expirada após 24 h', () => {
    const now = Date.now();
    expect(cacheAge(new Date(now - 3600000).toISOString(), now)).toBe('fresh');
    expect(cacheAge(new Date(now - 13 * 3600000).toISOString(), now)).toBe('old');
    expect(cacheAge(new Date(now - 25 * 3600000).toISOString(), now)).toBe('expired');
    expect(cacheAge('lixo', now)).toBe('expired');
  });

  it('troca de conta apaga cópias e muda a geração; logout idem, fila fica', () => {
    const storage = fakeStorage();
    noteIdentity(tech, storage);
    writeCustomersCache(tech, [{ id: UUID, name: 'Maria José', phone: '955' }], storage);
    enqueueSale(sale(tech), storage);
    const generation = readGeneration(storage);

    noteIdentity(admin, storage);
    expect(readCustomersCache(admin, storage)).toBeNull();
    expect(storage.map.has('saasfar.customersCache.v2')).toBe(false);
    expect(readGeneration(storage)).toBeGreaterThan(generation);
    // A venda do técnico continua guardada, ligada a ele.
    expect(readQueue(storage).items).toHaveLength(1);
    expect(visibleQueueItems(readQueue(storage).items, { ...tech, userId: 'outro' })).toHaveLength(0);

    clearOfflineSession(storage);
    expect(readIdentity(storage)).toBeNull();
    expect(readQueue(storage).items).toHaveLength(1);
  });
});
