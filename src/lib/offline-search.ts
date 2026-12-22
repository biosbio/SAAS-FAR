/**
 * Núcleo offline do POS: pesquisa local, cópias (catálogo/clientes) e fila
 * de vendas guardadas no dispositivo.
 *
 * Regras de segurança (auditoria 2026-12-19, achados 18–23, 48, 49, 63, 86):
 * - Tudo o que fica no dispositivo está ligado a farmácia (tenant) +
 *   utilizador criador. Outro utilizador/farmácia não vê, não sincroniza
 *   nem apaga vendas alheias; só administrador/gerente da mesma farmácia
 *   pode apagar uma venda recusada/expirada, com motivo registado.
 * - As cópias expiram em 24 h (aviso a partir das 12 h). Cópia expirada
 *   não serve para pesquisar nem para dispensar medicamentos com receita.
 * - Sem segredo no cliente não há HMAC possível: a integridade é básica
 *   (validação de forma/ids + soma de verificação anti-adulteração casual
 *   da fila). O servidor revalida sempre preço, stock, receita, desconto
 *   e fiado — a cópia local nunca é fonte de verdade.
 * - Sair da conta ou trocar de utilizador apaga as cópias e invalida
 *   sincronizações em voo (generation token). A fila não é apagada no
 *   logout: são vendas/dinheiro por registar; ficam ligadas ao criador,
 *   invisíveis para os outros, e só sincronizam quando ele voltar.
 *
 * Segunda ronda (reauditoria 2026-12-19):
 * - A soma de verificação é pública (sem segredo no cliente), por isso
 *   uma venda plantada no localStorage com o id do administrador passava
 *   nela. Só sincroniza automaticamente o que foi criado NESTA aba/sessão
 *   pelo utilizador atual, com marca de integridade guardada só em
 *   memória (chave efémera da aba, nunca no localStorage). Vendas
 *   herdadas de sessões anteriores — legítimas ou plantadas — exigem
 *   confirmação explícita no ecrã, com resumo, antes de enviar.
 * - Desconto/fiado nunca acima do papel registado do criador nem do
 *   papel atual de quem sincroniza.
 * - Antes de cada sincronização revalida-se quem tem sessão neste
 *   dispositivo (identidade guardada + geração): uma aba antiga não
 *   sincroniza depois de troca de utilizador/farmácia noutra aba.
 */

export type CachedProduct = {
  id: string;
  sku: string;
  barcode: string | null;
  name: string;
  unit: string;
  sale_price: string;
  tax_rate: string;
  stock: string;
  requires_prescription: boolean;
  /** Obrigatório nas linhas validadas da cópia; opcional no tipo por compatibilidade. */
  is_active?: boolean;
};

export type CachedCustomer = {
  id: string;
  name: string;
  phone: string | null;
};

export type OfflineIdentity = {
  tenantId: string;
  userId: string;
  role: string;
  email: string | null;
  fullName: string | null;
  tenantSlug: string | null;
};

export type PendingSale = {
  v: 2;
  localId: string;
  tenantId: string;
  creatorUserId: string;
  creatorName: string | null;
  /** Papel do criador ao fazer a venda. Ausente em itens anteriores. */
  creatorRole?: string | null;
  /** Hora original da venda no terminal (ISO). Imutável após criada. */
  createdAt: string;
  label: string;
  payload: Record<string, unknown>;
  /** Soma de verificação de payload+identidade+hora (anti-adulteração). */
  checksum: string;
  /** Erro permanente do servidor — nunca descartar em silêncio. */
  syncError?: string;
  refusedAt?: string;
};

/** Item da fila antiga (v1, sem dono): quarentena, nunca sincroniza. */
export type LegacyPendingSale = {
  localId: string;
  label: string;
  createdAt: string;
  syncError?: string;
};

export const QUEUE_KEY = 'saasfar.pendingSales.v2';
export const LEGACY_QUEUE_KEY = 'saasfar.pendingSales.v1';
export const CATALOG_KEY = 'saasfar.catalogCache.v2';
export const CUSTOMERS_KEY = 'saasfar.customersCache.v2';
export const IDENTITY_KEY = 'saasfar.offlineIdentity.v2';
export const GENERATION_KEY = 'saasfar.offlineGeneration.v2';
export const DELETIONS_KEY = 'saasfar.queueDeletions.v2';
const LEGACY_CACHE_KEYS = ['saasfar.catalogCache.v1', 'saasfar.customersCache.v1'];

/** Validade das cópias locais (catálogo e clientes). */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** A partir daqui a cópia é mostrada como antiga. */
export const CACHE_WARN_MS = 12 * 60 * 60 * 1000;
/** Vendas guardadas há mais tempo não sincronizam automaticamente. */
export const QUEUE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;
/** Teto de tamanho de cada cópia, para deixar espaço à fila de vendas. */
export const CACHE_MAX_BYTES = 2_500_000;

export type KVStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): KVStorage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Papéis (espelho das regras do servidor em sale-rules.ts/rbac.ts;    */
/* o servidor continua a ser quem decide)                             */
/* ------------------------------------------------------------------ */

export function canGiveDiscount(role: string): boolean {
  return role === 'pharmacy_admin';
}

export const MAX_DISCOUNT_PERCENT = 30;

export function canAuthorizeCredit(role: string): boolean {
  return role === 'pharmacy_admin' || role === 'manager' || role === 'pharmacist';
}

/** Quem pode ver/apagar vendas guardadas de outros da mesma farmácia. */
export function canManageQueue(role: string): boolean {
  return role === 'pharmacy_admin' || role === 'manager';
}

/* ------------------------------------------------------------------ */
/* Identidade e geração (invalida sincronizações em voo)              */
/* ------------------------------------------------------------------ */

export function readIdentity(storage: KVStorage | null = defaultStorage()): OfflineIdentity | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineIdentity>;
    if (
      typeof parsed.tenantId !== 'string' || parsed.tenantId === '' ||
      typeof parsed.userId !== 'string' || parsed.userId === '' ||
      typeof parsed.role !== 'string' || parsed.role === ''
    ) {
      return null;
    }
    return {
      tenantId: parsed.tenantId,
      userId: parsed.userId,
      role: parsed.role,
      email: typeof parsed.email === 'string' ? parsed.email : null,
      fullName: typeof parsed.fullName === 'string' ? parsed.fullName : null,
      tenantSlug: typeof parsed.tenantSlug === 'string' ? parsed.tenantSlug : null,
    };
  } catch {
    return null;
  }
}

export function readGeneration(storage: KVStorage | null = defaultStorage()): number {
  if (!storage) return 0;
  const value = Number(storage.getItem(GENERATION_KEY));
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export function bumpGeneration(storage: KVStorage | null = defaultStorage()): number {
  if (!storage) return 0;
  const next = readGeneration(storage) + 1;
  try {
    storage.setItem(GENERATION_KEY, String(next));
  } catch {
    // Sem escrita, as verificações de identidade continuam a proteger.
  }
  return next;
}

export function clearOfflineCaches(storage: KVStorage | null = defaultStorage()): void {
  if (!storage) return;
  for (const key of [CATALOG_KEY, CUSTOMERS_KEY, ...LEGACY_CACHE_KEYS]) {
    try {
      storage.removeItem(key);
    } catch {
      // ignorar: a leitura valida dono e validade de qualquer forma
    }
  }
}

/**
 * Regista quem está com sessão neste dispositivo. Se o utilizador ou a
 * farmácia mudou, apaga as cópias do anterior e invalida sincronizações
 * em voo. A fila fica: cada venda está ligada ao seu criador.
 */
export function noteIdentity(
  identity: OfflineIdentity,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  const previous = readIdentity(storage);
  const changed =
    !previous ||
    previous.tenantId !== identity.tenantId ||
    previous.userId !== identity.userId;
  // Cópias antigas sem dono (v1) nunca ficam neste dispositivo.
  for (const key of LEGACY_CACHE_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      // ignorar
    }
  }
  if (changed) {
    clearOfflineCaches(storage);
    bumpGeneration(storage);
    // Marcas de sessão do utilizador anterior não valem para este.
    clearSessionMarks();
  }
  try {
    storage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    // Sem identidade guardada, o POS não usa cópias nem fila (seguro).
  }
  return changed;
}

/** Logout/troca de conta: apaga cópias e identidade, invalida em-voo. */
export function clearOfflineSession(storage: KVStorage | null = defaultStorage()): void {
  clearSessionMarks();
  if (!storage) return;
  clearOfflineCaches(storage);
  bumpGeneration(storage);
  try {
    storage.removeItem(IDENTITY_KEY);
  } catch {
    // ignorar
  }
}

/**
 * Quem tem sessão NESTE dispositivo continua a ser esta identidade?
 * Uma aba antiga guarda a identidade de quando abriu; se outra aba fez
 * logout ou entrou com outra conta/farmácia, a identidade guardada muda
 * (ou desaparece) e a aba antiga tem de parar de sincronizar/guardar.
 */
export function identityStillCurrent(
  identity: OfflineIdentity,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  const stored = readIdentity(storage);
  return (
    !!stored &&
    stored.tenantId === identity.tenantId &&
    stored.userId === identity.userId &&
    stored.role === identity.role
  );
}

/** Mensagem de falha de logout: nunca apresentar como se tivesse saído. */
export function logoutFailureMessage(status: number | null): string {
  if (status === null) {
    return (
      'Sem ligação: não foi possível confirmar a saída. A sessão pode ' +
      'continuar ativa no servidor e neste dispositivo. Verifique a ' +
      'ligação e tente outra vez; não deixe o dispositivo desbloqueado.'
    );
  }
  return (
    `Não foi possível sair (o servidor respondeu HTTP ${status}). ` +
    'Continua com a sessão iniciada; tente outra vez.'
  );
}

/* ------------------------------------------------------------------ */
/* Validação de forma das linhas em cache (anti-envenenamento)        */
/* ------------------------------------------------------------------ */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function numericString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const parsed = Number(value);
  return value.trim() !== '' && Number.isFinite(parsed) ? value : null;
}

/** Devolve a linha limpa (só campos necessários) ou null se inválida. */
export function sanitizeCachedProduct(row: unknown): CachedProduct | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const salePrice = numericString(r.sale_price);
  const taxRate = numericString(r.tax_rate);
  const stock = numericString(r.stock);
  if (
    !isUuid(r.id) ||
    typeof r.sku !== 'string' || r.sku === '' || r.sku.length > 60 ||
    typeof r.name !== 'string' || r.name.trim().length < 2 || r.name.length > 200 ||
    typeof r.unit !== 'string' || r.unit === '' || r.unit.length > 10 ||
    salePrice === null || Number(salePrice) < 0 ||
    taxRate === null || Number(taxRate) < 0 ||
    stock === null ||
    typeof r.requires_prescription !== 'boolean' ||
    typeof r.is_active !== 'boolean'
  ) {
    return null;
  }
  return {
    id: r.id,
    sku: r.sku,
    barcode:
      typeof r.barcode === 'string' && r.barcode.length <= 60 ? r.barcode : null,
    name: r.name,
    unit: r.unit,
    sale_price: salePrice,
    tax_rate: taxRate,
    stock,
    requires_prescription: r.requires_prescription,
    is_active: r.is_active,
  };
}

/** Só id/nome/telefone: email, notas, limite e saldo nunca vão à cópia. */
export function sanitizeCachedCustomer(row: unknown): CachedCustomer | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (
    !isUuid(r.id) ||
    typeof r.name !== 'string' || r.name.trim().length < 2 || r.name.length > 200
  ) {
    return null;
  }
  return {
    id: r.id,
    name: r.name,
    phone: typeof r.phone === 'string' && r.phone.length <= 40 ? r.phone : null,
  };
}

/* ------------------------------------------------------------------ */
/* Cópias locais com dono e validade                                  */
/* ------------------------------------------------------------------ */

export type CacheEnvelope<T> = {
  v: 2;
  tenantId: string;
  userId: string;
  savedAt: string;
  items: T[];
  /** Soma de verificação do envelope (anti-adulteração casual). */
  checksum?: string;
};

function cacheChecksum(envelope: {
  tenantId: string;
  userId: string;
  savedAt: string;
  items: unknown[];
}): string {
  return hashText(
    JSON.stringify([
      envelope.tenantId,
      envelope.userId,
      envelope.savedAt,
      envelope.items,
    ]),
  );
}

export type CacheAge = 'fresh' | 'old' | 'expired';

export function cacheAge(savedAt: string, now: number = Date.now()): CacheAge {
  const saved = Date.parse(savedAt);
  if (Number.isNaN(saved)) return 'expired';
  const age = now - saved;
  if (age > CACHE_TTL_MS) return 'expired';
  if (age > CACHE_WARN_MS) return 'old';
  return 'fresh';
}

function readCache<T>(
  key: string,
  identity: OfflineIdentity,
  sanitize: (row: unknown) => T | null,
  storage: KVStorage | null,
): CacheEnvelope<T> | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEnvelope<unknown>>;
    if (
      parsed.v !== 2 ||
      parsed.tenantId !== identity.tenantId ||
      parsed.userId !== identity.userId ||
      typeof parsed.savedAt !== 'string' ||
      !Array.isArray(parsed.items)
    ) {
      return null;
    }
    // Cópia sem soma de verificação (antiga ou plantada) ou adulterada
    // não serve: reconstrói-se na próxima abertura com internet.
    if (
      typeof parsed.checksum !== 'string' ||
      parsed.checksum !==
        cacheChecksum({
          tenantId: identity.tenantId,
          userId: identity.userId,
          savedAt: parsed.savedAt,
          items: parsed.items,
        })
    ) {
      return null;
    }
    const items: T[] = [];
    for (const row of parsed.items) {
      const clean = sanitize(row);
      if (clean) items.push(clean);
    }
    return {
      v: 2,
      tenantId: identity.tenantId,
      userId: identity.userId,
      savedAt: parsed.savedAt,
      items,
    };
  } catch {
    return null;
  }
}

export function readCatalogCache(
  identity: OfflineIdentity,
  storage: KVStorage | null = defaultStorage(),
): CacheEnvelope<CachedProduct> | null {
  return readCache(CATALOG_KEY, identity, sanitizeCachedProduct, storage);
}

export function readCustomersCache(
  identity: OfflineIdentity,
  storage: KVStorage | null = defaultStorage(),
): CacheEnvelope<CachedCustomer> | null {
  return readCache(CUSTOMERS_KEY, identity, sanitizeCachedCustomer, storage);
}

/**
 * Escreve a cópia com dono e hora. Corta o excesso acima do teto de
 * tamanho para não roubar o espaço da fila de vendas. Devolve quantas
 * linhas ficaram guardadas (-1 se nem a cópia vazia coube).
 */
function writeCache<T>(
  key: string,
  identity: OfflineIdentity,
  items: T[],
  storage: KVStorage | null,
): number {
  if (!storage) return -1;
  let kept = items;
  for (;;) {
    const base = {
      v: 2 as const,
      tenantId: identity.tenantId,
      userId: identity.userId,
      savedAt: new Date().toISOString(),
      items: kept,
    };
    const envelope: CacheEnvelope<T> = { ...base, checksum: cacheChecksum(base) };
    const serialized = JSON.stringify(envelope);
    if (serialized.length <= CACHE_MAX_BYTES || kept.length === 0) {
      try {
        storage.setItem(key, serialized);
        return kept.length;
      } catch {
        if (kept.length === 0) return -1;
        kept = kept.slice(0, Math.floor(kept.length / 2));
        continue;
      }
    }
    kept = kept.slice(0, Math.max(1, Math.floor(kept.length * (CACHE_MAX_BYTES / serialized.length))));
  }
}

export function writeCatalogCache(
  identity: OfflineIdentity,
  rows: unknown[],
  storage: KVStorage | null = defaultStorage(),
): number {
  const items = rows
    .map(sanitizeCachedProduct)
    .filter((row): row is CachedProduct => row !== null && row.is_active === true);
  return writeCache(CATALOG_KEY, identity, items, storage);
}

export function writeCustomersCache(
  identity: OfflineIdentity,
  rows: unknown[],
  storage: KVStorage | null = defaultStorage(),
): number {
  const items = rows
    .map(sanitizeCachedCustomer)
    .filter((row): row is CachedCustomer => row !== null);
  return writeCache(CUSTOMERS_KEY, identity, items, storage);
}

/* ------------------------------------------------------------------ */
/* Fila de vendas guardadas                                           */
/* ------------------------------------------------------------------ */

/** cyrb53: deteta adulteração casual; não é assinatura (sem segredo). */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

export function queueChecksum(item: {
  tenantId: string;
  creatorUserId: string;
  creatorRole?: string | null;
  createdAt: string;
  localId: string;
  payload: Record<string, unknown>;
}): string {
  // Itens antigos sem papel registado mantêm a fórmula anterior, para
  // não perder vendas guardadas antes desta ronda; com papel, ele entra
  // na soma e não pode ser trocado sem invalidar o item.
  const parts: unknown[] = [
    item.tenantId,
    item.creatorUserId,
    item.createdAt,
    item.localId,
    item.payload,
  ];
  if (item.creatorRole !== undefined && item.creatorRole !== null) {
    parts.push(item.creatorRole);
  }
  return hashText(JSON.stringify(parts));
}

/* ------------------------------------------------------------------ */
/* Marca de integridade desta aba/sessão (só em memória)              */
/* ------------------------------------------------------------------ */

/**
 * Chave efémera gerada nesta aba e nunca guardada: quem planta uma
 * venda no localStorage (outro utilizador do dispositivo partilhado,
 * sessão anterior) não a conhece nem consegue marcar o item como
 * criado agora. Recarregar a página perde as marcas — essas vendas
 * passam a exigir confirmação explícita, como as herdadas.
 */
let sessionMarkKey: string | null = null;
const sessionMarks = new Map<string, string>();

function sessionMarkToken(item: PendingSale): string {
  if (!sessionMarkKey) {
    sessionMarkKey =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random()}`;
  }
  return hashText(
    JSON.stringify([
      sessionMarkKey,
      item.localId,
      item.tenantId,
      item.creatorUserId,
      item.checksum,
    ]),
  );
}

export function markCreatedThisSession(item: PendingSale): void {
  sessionMarks.set(item.localId, sessionMarkToken(item));
}

/** Criada nesta aba, por este utilizador, e intacta desde então? */
export function wasCreatedThisSession(item: PendingSale): boolean {
  return (
    queueChecksum(item) === item.checksum &&
    sessionMarks.get(item.localId) === sessionMarkToken(item)
  );
}

export function forgetSessionMark(localId: string): void {
  sessionMarks.delete(localId);
}

export function clearSessionMarks(): void {
  sessionMarks.clear();
  sessionMarkKey = null;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }
  return value;
}

export function makePendingSale(input: {
  identity: OfflineIdentity;
  localId: string;
  createdAt: string;
  label: string;
  payload: Record<string, unknown>;
}): PendingSale {
  const base = {
    v: 2 as const,
    localId: input.localId,
    tenantId: input.identity.tenantId,
    creatorUserId: input.identity.userId,
    creatorName: input.identity.fullName,
    creatorRole: input.identity.role,
    createdAt: input.createdAt,
    label: input.label,
    payload: deepFreeze(structuredClone(input.payload)),
  };
  return { ...base, checksum: queueChecksum(base) };
}

function parsePendingSale(row: unknown): PendingSale | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (
    r.v !== 2 ||
    typeof r.localId !== 'string' || r.localId === '' || r.localId.length > 120 ||
    typeof r.tenantId !== 'string' || r.tenantId === '' ||
    typeof r.creatorUserId !== 'string' || r.creatorUserId === '' ||
    typeof r.createdAt !== 'string' || Number.isNaN(Date.parse(r.createdAt)) ||
    typeof r.label !== 'string' || r.label.length > 200 ||
    !r.payload || typeof r.payload !== 'object' || Array.isArray(r.payload) ||
    typeof r.checksum !== 'string'
  ) {
    return null;
  }
  const payload = r.payload as Record<string, unknown>;
  if (!Array.isArray(payload.items) || !Array.isArray(payload.payments)) return null;
  // Forma mínima das linhas/pagamentos: lixo plantado não chega ao ecrã
  // de confirmação nem ao servidor como se fosse uma venda.
  const linesOk = payload.items.every((line) => {
    if (!line || typeof line !== 'object') return false;
    const l = line as Record<string, unknown>;
    return (
      isUuid(l.productId) &&
      typeof l.quantity === 'number' &&
      Number.isInteger(l.quantity) &&
      l.quantity > 0 &&
      l.quantity <= 100000
    );
  });
  const paymentsOk = payload.payments.every((payment) => {
    if (!payment || typeof payment !== 'object') return false;
    const p = payment as Record<string, unknown>;
    return (
      typeof p.method === 'string' &&
      p.method !== '' &&
      typeof p.amount === 'number' &&
      Number.isFinite(p.amount) &&
      p.amount > 0
    );
  });
  if (!linesOk || !paymentsOk || payload.items.length === 0 || payload.payments.length === 0) {
    return null;
  }
  if (
    payload.discount !== undefined &&
    payload.discount !== null &&
    (typeof payload.discount !== 'number' ||
      !Number.isFinite(payload.discount) ||
      payload.discount < 0)
  ) {
    return null;
  }
  // O payload tem de dizer o mesmo que o envelope: criador, id local e
  // hora original divergentes = item montado à mão, quarentena.
  if (
    (payload.creatorUserId !== undefined &&
      payload.creatorUserId !== null &&
      payload.creatorUserId !== r.creatorUserId) ||
    (payload.localId !== undefined &&
      payload.localId !== null &&
      payload.localId !== r.localId) ||
    (payload.terminalCreatedAt !== undefined &&
      payload.terminalCreatedAt !== null &&
      payload.terminalCreatedAt !== r.createdAt)
  ) {
    return null;
  }
  const item: PendingSale = {
    v: 2,
    localId: r.localId,
    tenantId: r.tenantId,
    creatorUserId: r.creatorUserId,
    creatorName: typeof r.creatorName === 'string' ? r.creatorName : null,
    creatorRole: typeof r.creatorRole === 'string' ? r.creatorRole : undefined,
    createdAt: r.createdAt,
    label: r.label,
    payload: deepFreeze(payload),
    checksum: r.checksum,
    syncError: typeof r.syncError === 'string' ? r.syncError : undefined,
    refusedAt: typeof r.refusedAt === 'string' ? r.refusedAt : undefined,
  };
  // Payload adulterado depois de criado não sincroniza nem se mostra.
  if (queueChecksum(item) !== item.checksum) return null;
  return item;
}

export type QueueRead = { items: PendingSale[]; invalidCount: number };

export function readQueue(storage: KVStorage | null = defaultStorage()): QueueRead {
  if (!storage) return { items: [], invalidCount: 0 };
  try {
    const raw = storage.getItem(QUEUE_KEY);
    if (!raw) return { items: [], invalidCount: 0 };
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return { items: [], invalidCount: 1 };
    const items: PendingSale[] = [];
    let invalidCount = 0;
    for (const row of parsed) {
      const item = parsePendingSale(row);
      if (item) items.push(item);
      else invalidCount += 1;
    }
    return { items, invalidCount };
  } catch {
    return { items: [], invalidCount: 1 };
  }
}

/** Itens v1 sem dono: só para quarentena (ver/apagar por gerente/admin). */
export function readLegacyQueue(
  storage: KVStorage | null = defaultStorage(),
): LegacyPendingSale[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(LEGACY_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (row): row is Record<string, unknown> =>
          !!row && typeof row === 'object' && typeof (row as { localId?: unknown }).localId === 'string',
      )
      .map((row) => ({
        localId: row.localId as string,
        label: typeof row.label === 'string' ? row.label.slice(0, 200) : 'Venda guardada',
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
        syncError: typeof row.syncError === 'string' ? row.syncError : undefined,
      }));
  } catch {
    return [];
  }
}

function readInvalidRawEntries(storage: KVStorage): unknown[] {
  try {
    const raw = storage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [parsed];
    return parsed.filter((row) => parsePendingSale(row) === null);
  } catch {
    // Blob ilegível: preserva-se como registo em quarentena.
    try {
      const raw = storage.getItem(QUEUE_KEY);
      return raw ? [raw] : [];
    } catch {
      return [];
    }
  }
}

/**
 * Apaga só os registos ilegíveis/adulterados em quarentena. Quem chama
 * (gerente/administrador, com motivo) regista o apagamento à parte.
 * Devolve quantos foram apagados (-1 se não conseguiu escrever).
 */
export function purgeInvalidQueueItems(
  storage: KVStorage | null = defaultStorage(),
): number {
  if (!storage) return -1;
  const { items, invalidCount } = readQueue(storage);
  if (invalidCount === 0) return 0;
  try {
    storage.setItem(QUEUE_KEY, JSON.stringify(items));
  } catch {
    return -1;
  }
  return readQueue(storage).invalidCount === 0 ? invalidCount : -1;
}

/**
 * Escreve a fila e confirma por leitura de volta. Em falta de espaço,
 * apaga primeiro as cópias (catálogo/clientes) e tenta outra vez.
 * Devolve false se a venda NÃO ficou guardada — quem chama tem de
 * avisar e manter o carrinho.
 */
export function writeQueue(
  items: PendingSale[],
  storage: KVStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  // Registos ilegíveis/adulterados em quarentena NÃO desaparecem em
  // silêncio quando outra venda entra/sai da fila: ficam até um
  // gerente/administrador os apagar com motivo (purgeInvalidQueueItems).
  const invalidRaw = readInvalidRawEntries(storage);
  const serialized = JSON.stringify([...items, ...invalidRaw]);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      storage.setItem(QUEUE_KEY, serialized);
    } catch {
      if (attempt === 0) {
        clearOfflineCaches(storage);
        continue;
      }
      return false;
    }
    // Leitura de volta: só confirmar guardada se estiver mesmo lá.
    try {
      const back = storage.getItem(QUEUE_KEY);
      if (back === serialized) return true;
      const parsed = back ? (JSON.parse(back) as unknown) : null;
      return (
        Array.isArray(parsed) &&
        parsed.length === items.length + invalidRaw.length
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function enqueueSale(
  item: PendingSale,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  const { items } = readQueue(storage);
  if (items.some((existing) => existing.localId === item.localId)) return true;
  const saved = writeQueue([...items, item], storage);
  // Só o que entra na fila por esta via, nesta aba, ganha a marca que
  // permite sincronização automática. Itens lidos do armazenamento
  // (herdados/plantados) nunca a têm.
  if (saved) markCreatedThisSession(item);
  return saved;
}

export function removeQueuedSale(
  localId: string,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  const { items } = readQueue(storage);
  const removed = writeQueue(
    items.filter((item) => item.localId !== localId),
    storage,
  );
  if (removed) forgetSessionMark(localId);
  return removed;
}

export function markQueuedRefused(
  localId: string,
  syncError: string,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  const { items } = readQueue(storage);
  return writeQueue(
    items.map((item) =>
      item.localId === localId
        ? { ...item, syncError, refusedAt: new Date().toISOString() }
        : item,
    ),
    storage,
  );
}

export function clearQueuedRefusal(
  localId: string,
  storage: KVStorage | null = defaultStorage(),
): boolean {
  const { items } = readQueue(storage);
  return writeQueue(
    items.map((item) =>
      item.localId === localId
        ? { ...item, syncError: undefined, refusedAt: undefined }
        : item,
    ),
    storage,
  );
}

export function removeLegacyQueuedSale(
  localId: string,
  storage: KVStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(LEGACY_QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const kept = Array.isArray(parsed)
      ? parsed.filter(
          (row) =>
            !row ||
            typeof row !== 'object' ||
            (row as { localId?: unknown }).localId !== localId,
        )
      : [];
    if (kept.length === 0) storage.removeItem(LEGACY_QUEUE_KEY);
    else storage.setItem(LEGACY_QUEUE_KEY, JSON.stringify(kept));
  } catch {
    // ignorar
  }
}

/** Registo local de apagamentos da fila (quem, quando, porquê). */
export function recordQueueDeletion(
  entry: {
    localId: string;
    label: string;
    createdAt: string;
    deletedByUserId: string;
    deletedByName: string | null;
    tenantId: string;
    reason: string;
  },
  storage: KVStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    const raw = storage.getItem(DELETIONS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(parsed) ? parsed : [];
    list.push({ ...entry, deletedAt: new Date().toISOString() });
    storage.setItem(DELETIONS_KEY, JSON.stringify(list.slice(-200)));
  } catch {
    // O apagamento já aconteceu; o registo é melhor-esforço local.
  }
}

/* ------------------------------------------------------------------ */
/* Quem vê / sincroniza / apaga o quê                                 */
/* ------------------------------------------------------------------ */

export function isOwnSale(item: PendingSale, identity: OfflineIdentity): boolean {
  return item.tenantId === identity.tenantId && item.creatorUserId === identity.userId;
}

export function isQueueItemExpired(item: PendingSale, now: number = Date.now()): boolean {
  const created = Date.parse(item.createdAt);
  return Number.isNaN(created) || now - created > QUEUE_EXPIRY_MS;
}

/** Só o criador sincroniza (automático ou manual) as suas vendas. */
export function canSyncSale(item: PendingSale, identity: OfflineIdentity): boolean {
  return isOwnSale(item, identity);
}

/**
 * Automático: próprias, criadas NESTA aba/sessão (marca em memória),
 * não recusadas, dentro dos 7 dias e sem privilégio acima do criador.
 * Herdadas/plantadas nunca sincronizam sozinhas: confirmação no ecrã.
 */
export function autoSyncEligible(
  item: PendingSale,
  identity: OfflineIdentity,
  now: number = Date.now(),
): boolean {
  return (
    isOwnSale(item, identity) &&
    wasCreatedThisSession(item) &&
    !item.syncError &&
    !isQueueItemExpired(item, now) &&
    queuedSalePrivilegeIssue(item, identity) === null
  );
}

/* ------------------------------------------------------------------ */
/* Resumo e teto de autoridade de uma venda guardada                  */
/* ------------------------------------------------------------------ */

export type QueuedSaleSummary = {
  lines: { productId: string; quantity: number }[];
  unitCount: number;
  payments: { method: string; amount: number; reference: string | null }[];
  totalPaid: number;
  discount: number;
  change: number;
  hasCredit: boolean;
  hasPrescription: boolean;
  customerId: string | null;
};

/** Resumo para a confirmação explícita de vendas herdadas/plantadas. */
export function summarizeQueuedSale(item: PendingSale): QueuedSaleSummary {
  const payload = item.payload;
  const lines = (Array.isArray(payload.items) ? payload.items : [])
    .filter(
      (line): line is Record<string, unknown> =>
        !!line && typeof line === 'object',
    )
    .map((line) => ({
      productId: typeof line.productId === 'string' ? line.productId : '',
      quantity: typeof line.quantity === 'number' ? line.quantity : 0,
    }));
  const payments = (Array.isArray(payload.payments) ? payload.payments : [])
    .filter(
      (payment): payment is Record<string, unknown> =>
        !!payment && typeof payment === 'object',
    )
    .map((payment) => ({
      method: typeof payment.method === 'string' ? payment.method : '',
      amount: typeof payment.amount === 'number' ? payment.amount : 0,
      reference:
        typeof payment.reference === 'string' ? payment.reference : null,
    }));
  const number = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return {
    lines,
    unitCount: lines.reduce((sum, line) => sum + line.quantity, 0),
    payments,
    totalPaid: payments.reduce((sum, payment) => sum + payment.amount, 0),
    discount: number(payload.discount),
    change: number(payload.change),
    hasCredit: payments.some((payment) => payment.method === 'credit'),
    hasPrescription: !!payload.prescription,
    customerId:
      typeof payload.customerId === 'string' ? payload.customerId : null,
  };
}

/**
 * A venda pede autoridade acima do papel registado do criador?
 * (Desconto só admin; fiado só admin/gerente/farmacêutico.) Sem papel
 * registado (item antigo) não se conclui — vale a confirmação no ecrã
 * e o papel atual, ver queuedSalePrivilegeIssue.
 */
export function queuedSaleExceedsCreatorRole(item: PendingSale): boolean {
  if (!item.creatorRole) return false;
  const summary = summarizeQueuedSale(item);
  if (summary.discount > 0 && !canGiveDiscount(item.creatorRole)) return true;
  if (summary.hasCredit && !canAuthorizeCredit(item.creatorRole)) return true;
  return false;
}

/**
 * Motivo para NÃO sincronizar: desconto/fiado acima do papel registado
 * do criador ou do papel atual de quem sincroniza. Nunca herda
 * autoridade acima de nenhum dos dois.
 */
export function queuedSalePrivilegeIssue(
  item: PendingSale,
  identity: OfflineIdentity,
): string | null {
  const summary = summarizeQueuedSale(item);
  if (summary.discount > 0) {
    if (item.creatorRole && !canGiveDiscount(item.creatorRole)) {
      return 'Esta venda tem desconto, mas o papel registado de quem a criou não pode dar desconto. Não será sincronizada; avise o gerente/administrador.';
    }
    if (!canGiveDiscount(identity.role)) {
      return 'Esta venda tem desconto e o seu papel atual não pode dar desconto. Não será sincronizada com a sua conta; avise o gerente/administrador.';
    }
  }
  if (summary.hasCredit) {
    if (item.creatorRole && !canAuthorizeCredit(item.creatorRole)) {
      return 'Esta venda tem fiado, mas o papel registado de quem a criou não pode autorizar fiado. Não será sincronizada; avise o gerente/administrador.';
    }
    if (!canAuthorizeCredit(identity.role)) {
      return 'Esta venda tem fiado e o seu papel atual não pode autorizar fiado. Não será sincronizada com a sua conta; avise o gerente/administrador.';
    }
  }
  return null;
}

/**
 * Visível: as próprias; administrador/gerente da mesma farmácia também
 * vê as dos outros (para resolver recusadas). Outra farmácia: nada.
 */
export function visibleQueueItems(
  items: PendingSale[],
  identity: OfflineIdentity,
): PendingSale[] {
  return items.filter(
    (item) =>
      item.tenantId === identity.tenantId &&
      (item.creatorUserId === identity.userId || canManageQueue(identity.role)),
  );
}

/** Contagem (sem detalhes) de vendas de outros da mesma farmácia. */
export function otherUsersQueueCount(
  items: PendingSale[],
  identity: OfflineIdentity,
): number {
  if (canManageQueue(identity.role)) return 0;
  return items.filter(
    (item) => item.tenantId === identity.tenantId && item.creatorUserId !== identity.userId,
  ).length;
}

/**
 * Apagar: só administrador/gerente da mesma farmácia, e só vendas
 * recusadas pelo servidor, expiradas ou com privilégio acima do papel
 * registado do criador (essas nunca sincronizam; sem esta saída ficavam
 * presas para sempre). Quem vende nunca apaga a própria venda guardada.
 */
export function canDeleteQueuedSale(
  item: PendingSale,
  identity: OfflineIdentity,
  now: number = Date.now(),
): boolean {
  return (
    item.tenantId === identity.tenantId &&
    canManageQueue(identity.role) &&
    (!!item.syncError ||
      isQueueItemExpired(item, now) ||
      queuedSaleExceedsCreatorRole(item))
  );
}

/* ------------------------------------------------------------------ */
/* Classificação da resposta de sincronização                         */
/* ------------------------------------------------------------------ */

export type SyncOutcome = 'ok' | 'transient' | 'permanent';

/**
 * Transitório (sessão expirada, servidor em baixo, limite) não é recusa:
 * a venda fica intacta e tenta-se depois. Recusa permanente (validação)
 * marca a venda e a sincronização continua com as seguintes.
 */
export function classifySyncStatus(status: number): SyncOutcome {
  if (status >= 200 && status < 300) return 'ok';
  if ([401, 403, 408, 409, 423, 429].includes(status) || status >= 500) {
    return 'transient';
  }
  return 'permanent';
}

/* ------------------------------------------------------------------ */
/* Pesquisa local                                                     */
/* ------------------------------------------------------------------ */

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export function searchCachedProducts(
  products: CachedProduct[],
  term: string,
  limit = 20,
): CachedProduct[] {
  const needle = normalize(term);
  if (!needle) return [];

  const active = products.filter((product) => product.is_active !== false);
  const exactBarcode = active.filter(
    (product) => product.barcode === term.trim(),
  );
  if (exactBarcode.length > 0) return exactBarcode.slice(0, limit);

  return active
    .filter(
      (product) =>
        normalize(product.name).includes(needle) ||
        normalize(product.sku).includes(needle) ||
        (product.barcode ?? '').includes(term.trim()),
    )
    .slice(0, limit);
}

export function searchCachedCustomers(
  customers: CachedCustomer[],
  term: string,
  limit = 20,
): CachedCustomer[] {
  const needle = normalize(term);
  if (needle.length < 2) return [];

  return customers
    .filter(
      (customer) =>
        normalize(customer.name).includes(needle) ||
        (customer.phone ?? '').replace(/\s+/g, '').includes(needle.replace(/\s+/g, '')),
    )
    .slice(0, limit);
}
