import { beforeEach, describe, expect, it } from 'vitest';
import {
  autoSyncEligible,
  canDeleteQueuedSale,
  clearOfflineSession,
  clearSessionMarks,
  enqueueSale,
  identityStillCurrent,
  logoutFailureMessage,
  makePendingSale,
  noteIdentity,
  purgeInvalidQueueItems,
  removeQueuedSale,
  queuedSalePrivilegeIssue,
  readCatalogCache,
  readQueue,
  summarizeQueuedSale,
  wasCreatedThisSession,
  writeCatalogCache,
  CATALOG_KEY,
  QUEUE_KEY,
  type KVStorage,
  type OfflineIdentity,
  type PendingSale,
} from '../src/lib/offline-search';

const UUID = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

function fakeStorage(): KVStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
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

function sale(
  identity: OfflineIdentity,
  payloadExtra: Record<string, unknown> = {},
  createdAt = new Date().toISOString(),
): PendingSale {
  const localId = crypto.randomUUID();
  return makePendingSale({
    identity,
    localId,
    createdAt,
    label: '1 linha(s) · 350 XOF',
    payload: {
      items: [{ productId: UUID, quantity: 2 }],
      payments: [{ method: 'cash', amount: 350, reference: null }],
      discount: 0,
      change: 0,
      customerId: null,
      localId,
      terminalCreatedAt: createdAt,
      creatorUserId: identity.userId,
      ...payloadExtra,
    },
  });
}

beforeEach(() => {
  clearSessionMarks();
});

describe('venda plantada/herdada não sincroniza sozinha (reauditoria, médio novo)', () => {
  it('plantada no localStorage com id do admin e soma certa: sem auto-sync', () => {
    const storage = fakeStorage();
    // Atacante com acesso ao dispositivo monta a venda como se fosse do
    // admin (conhece o algoritmo da soma e o id guardado na identidade).
    const planted = sale(admin, { discount: 300, discountReason: 'plantado' });
    storage.map.set(QUEUE_KEY, JSON.stringify([planted]));

    const read = readQueue(storage);
    expect(read.items).toHaveLength(1); // passa na soma pública…
    expect(wasCreatedThisSession(read.items[0])).toBe(false); // …mas sem marca da aba
    expect(autoSyncEligible(read.items[0], admin)).toBe(false);
  });

  it('criada nesta sessão pelo utilizador atual sincroniza automaticamente', () => {
    const storage = fakeStorage();
    const item = sale(tech);
    expect(enqueueSale(item, storage)).toBe(true);
    const read = readQueue(storage).items[0];
    expect(wasCreatedThisSession(read)).toBe(true);
    expect(autoSyncEligible(read, tech)).toBe(true);
    expect(autoSyncEligible(read, admin)).toBe(false);
  });

  it('recarregar/logout perde a marca: passa a exigir confirmação', () => {
    const storage = fakeStorage();
    const item = sale(tech);
    enqueueSale(item, storage);
    expect(autoSyncEligible(readQueue(storage).items[0], tech)).toBe(true);

    clearSessionMarks(); // nova aba/recarregamento
    expect(autoSyncEligible(readQueue(storage).items[0], tech)).toBe(false);

    enqueueSale(sale(tech), storage);
    clearOfflineSession(storage); // logout confirmado
    for (const queued of readQueue(storage).items) {
      expect(wasCreatedThisSession(queued)).toBe(false);
    }
  });

  it('adulterar depois de criada invalida marca e item', () => {
    const storage = fakeStorage();
    const item = sale(tech);
    enqueueSale(item, storage);
    const raw = JSON.parse(storage.map.get(QUEUE_KEY)!) as Array<
      Record<string, unknown>
    >;
    (raw[0].payload as Record<string, unknown>).discount = 999;
    storage.map.set(QUEUE_KEY, JSON.stringify(raw));
    const read = readQueue(storage);
    expect(read.items).toHaveLength(0);
    expect(read.invalidCount).toBe(1);
  });

  it('payload divergente do envelope (criador/id/hora) fica em quarentena', () => {
    const storage = fakeStorage();
    const item = sale(admin);
    const divergente = {
      ...item,
      payload: { ...item.payload, creatorUserId: tech.userId },
    };
    storage.map.set(QUEUE_KEY, JSON.stringify([divergente]));
    expect(readQueue(storage).items).toHaveLength(0);
    expect(readQueue(storage).invalidCount).toBe(1);
  });

  it('linhas/pagamentos malformados ficam em quarentena', () => {
    const storage = fakeStorage();
    const semQuantidade = sale(tech, {
      items: [{ productId: UUID, quantity: -3 }],
    });
    const pagamentoNegativo = sale(tech, {
      payments: [{ method: 'cash', amount: -50, reference: null }],
    });
    storage.map.set(
      QUEUE_KEY,
      JSON.stringify([semQuantidade, pagamentoNegativo]),
    );
    const read = readQueue(storage);
    expect(read.items).toHaveLength(0);
    expect(read.invalidCount).toBe(2);
  });
});

describe('teto de autoridade do criador registado', () => {
  it('desconto de técnico não sincroniza nem com confirmação', () => {
    const item = sale(tech, { discount: 100 });
    expect(queuedSalePrivilegeIssue(item, tech)).toMatch(/desconto/);
    expect(autoSyncEligible(item, tech)).toBe(false);
    // Gerente/admin pode apagar com motivo (não fica presa para sempre).
    expect(canDeleteQueuedSale(item, admin)).toBe(true);
    expect(canDeleteQueuedSale(item, tech)).toBe(false);
  });

  it('fiado de técnico não sincroniza; fiado de farmacêutico sim', () => {
    const credit = {
      payments: [{ method: 'credit', amount: 350, reference: null }],
      customerId: UUID2,
    };
    expect(queuedSalePrivilegeIssue(sale(tech, credit), tech)).toMatch(/fiado/);
    const pharmacist = { ...tech, role: 'pharmacist' };
    expect(queuedSalePrivilegeIssue(sale(pharmacist, credit), pharmacist)).toBeNull();
  });

  it('papel atual despromovido não herda o desconto de quando era admin', () => {
    const item = sale(admin, { discount: 100 });
    const demoted = { ...admin, role: 'technician' };
    expect(queuedSalePrivilegeIssue(item, demoted)).toMatch(/papel atual/);
    expect(queuedSalePrivilegeIssue(item, admin)).toBeNull();
  });

  it('trocar o papel registado invalida a soma do item', () => {
    const storage = fakeStorage();
    const item = sale(tech, { discount: 100 });
    storage.map.set(
      QUEUE_KEY,
      JSON.stringify([{ ...item, creatorRole: 'pharmacy_admin' }]),
    );
    expect(readQueue(storage).items).toHaveLength(0);
  });
});

describe('resumo para confirmação explícita', () => {
  it('total, linhas, desconto, fiado e receita', () => {
    const item = sale(admin, {
      discount: 50,
      change: 20,
      customerId: UUID2,
      prescription: { doctorName: 'Dr. Exemplo' },
      payments: [
        { method: 'orange_money', amount: 200, reference: 'OM-123' },
        { method: 'credit', amount: 150, reference: null },
      ],
    });
    const summary = summarizeQueuedSale(item);
    expect(summary.totalPaid).toBe(350);
    expect(summary.unitCount).toBe(2);
    expect(summary.discount).toBe(50);
    expect(summary.change).toBe(20);
    expect(summary.hasCredit).toBe(true);
    expect(summary.hasPrescription).toBe(true);
    expect(summary.customerId).toBe(UUID2);
    expect(summary.payments[0].reference).toBe('OM-123');
  });
});

describe('aba antiga não sincroniza em nome de outro (F-17aead1183)', () => {
  it('identidade guardada trocada/apagada deixa de ser a atual', () => {
    const storage = fakeStorage();
    noteIdentity(tech, storage);
    expect(identityStillCurrent(tech, storage)).toBe(true);

    // Outra aba entra como admin da mesma farmácia.
    noteIdentity(admin, storage);
    expect(identityStillCurrent(tech, storage)).toBe(false);
    expect(identityStillCurrent(admin, storage)).toBe(true);

    // Outra farmácia também não confere.
    noteIdentity({ ...tech, tenantId: 'tenant-b' }, storage);
    expect(identityStillCurrent(tech, storage)).toBe(false);

    // Logout noutra aba apaga a identidade.
    clearOfflineSession(storage);
    expect(identityStillCurrent(tech, storage)).toBe(false);
  });

  it('troca de utilizador apaga as marcas de sessão do anterior', () => {
    const storage = fakeStorage();
    noteIdentity(tech, storage);
    const item = sale(tech);
    enqueueSale(item, storage);
    expect(wasCreatedThisSession(item)).toBe(true);
    noteIdentity(admin, storage);
    expect(wasCreatedThisSession(item)).toBe(false);
    // Nem voltando o técnico nesta aba a venda volta a ser automática.
    noteIdentity(tech, storage);
    expect(autoSyncEligible(readQueue(storage).items[0], tech)).toBe(false);
  });
});

describe('integridade das cópias locais', () => {
  it('cópia adulterada ou sem soma de verificação não é lida', () => {
    const storage = fakeStorage();
    writeCatalogCache(
      tech,
      [
        {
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
        },
      ],
      storage,
    );
    expect(readCatalogCache(tech, storage)?.items).toHaveLength(1);

    const raw = JSON.parse(storage.map.get(CATALOG_KEY)!) as {
      items: Array<Record<string, unknown>>;
      checksum?: string;
    };
    raw.items[0].sale_price = '1';
    storage.map.set(CATALOG_KEY, JSON.stringify(raw));
    expect(readCatalogCache(tech, storage)).toBeNull();

    delete raw.checksum;
    raw.items[0].sale_price = '350';
    storage.map.set(CATALOG_KEY, JSON.stringify(raw));
    expect(readCatalogCache(tech, storage)).toBeNull();
  });
});

describe('logout com falha não apresenta como saiu', () => {
  it('falha de rede avisa que a sessão pode continuar ativa', () => {
    expect(logoutFailureMessage(null)).toMatch(/continuar ativa no servidor/);
  });

  it('recusa do servidor mantém a sessão visível', () => {
    expect(logoutFailureMessage(500)).toMatch(/Continua com a sessão iniciada/);
    expect(logoutFailureMessage(403)).toMatch(/HTTP 403/);
  });
});

describe('quarentena não desaparece em silêncio', () => {
  it('escritas da fila preservam registos ilegíveis até purga com motivo', () => {
    const storage = fakeStorage();
    storage.map.set(QUEUE_KEY, JSON.stringify([{ lixo: true }, 'blob']));
    expect(readQueue(storage).invalidCount).toBe(2);

    const item = sale(tech);
    expect(enqueueSale(item, storage)).toBe(true);
    expect(readQueue(storage).items).toHaveLength(1);
    expect(readQueue(storage).invalidCount).toBe(2);

    expect(removeQueuedSale(item.localId, storage)).toBe(true);
    expect(readQueue(storage).invalidCount).toBe(2);

    expect(purgeInvalidQueueItems(storage)).toBe(2);
    expect(readQueue(storage).invalidCount).toBe(0);
    expect(purgeInvalidQueueItems(storage)).toBe(0);
  });
});
