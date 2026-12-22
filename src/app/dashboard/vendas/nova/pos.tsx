'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  autoSyncEligible,
  cacheAge,
  canAuthorizeCredit,
  canDeleteQueuedSale,
  canGiveDiscount,
  canManageQueue,
  classifySyncStatus,
  clearQueuedRefusal,
  clearSessionMarks,
  enqueueSale,
  identityStillCurrent,
  isOwnSale,
  isQueueItemExpired,
  makePendingSale,
  markQueuedRefused,
  MAX_DISCOUNT_PERCENT,
  otherUsersQueueCount,
  purgeInvalidQueueItems,
  queuedSalePrivilegeIssue,
  readCatalogCache,
  readCustomersCache,
  readGeneration,
  readIdentity,
  readLegacyQueue,
  readQueue,
  recordQueueDeletion,
  removeLegacyQueuedSale,
  removeQueuedSale,
  sanitizeCachedProduct,
  searchCachedCustomers,
  summarizeQueuedSale,
  wasCreatedThisSession,
  searchCachedProducts,
  visibleQueueItems,
  writeCatalogCache,
  writeCustomersCache,
  type CachedCustomer,
  type CachedProduct,
  type LegacyPendingSale,
  type OfflineIdentity,
  type PendingSale,
} from '@/lib/offline-search';

type Product = CachedProduct;

type CartLine = Product & {
  quantity: number;
  /** Veio da cópia local e quando essa cópia foi guardada. */
  cacheSavedAt?: string;
};

type Customer = CachedCustomer;

const METHODS = [
  { value: 'cash', label: 'Dinheiro' },
  { value: 'orange_money', label: 'Orange Money' },
  { value: 'teletaku', label: 'Teletaku' },
  { value: 'psi_cedeao', label: 'PSI / CEDEAO' },
  { value: 'card', label: 'Cartão (máquina)' },
  { value: 'bank_transfer', label: 'Transferência bancária' },
  { value: 'credit', label: 'Fiado' },
] as const;

const DIGITAL = new Set(['orange_money', 'teletaku', 'psi_cedeao']);

type Method = (typeof METHODS)[number]['value'];

type PaymentLine = {
  id: string;
  method: Method;
  amount: string;
  reference: string;
};

const XOF = new Intl.NumberFormat('pt-PT', {
  style: 'currency',
  currency: 'XOF',
  maximumFractionDigits: 0,
});

const DATE_TIME = new Intl.DateTimeFormat('pt-PT', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function money(value: number): string {
  return XOF.format(Number.isFinite(value) ? value : 0);
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function methodLabel(value: string): string {
  return METHODS.find((option) => option.value === value)?.label ?? value;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : DATE_TIME.format(date);
}

function ageLabel(iso: string): string {
  const created = Date.parse(iso);
  if (Number.isNaN(created)) return '';
  const hours = Math.floor((Date.now() - created) / 3_600_000);
  if (hours < 1) return 'há menos de 1 hora';
  if (hours < 24) return `há ${hours} hora(s)`;
  return `há ${Math.floor(hours / 24)} dia(s)`;
}

/**
 * Descarrega catálogo e clientes para pesquisar sem internet. A cópia
 * fica ligada a este utilizador/farmácia, só com os campos necessários,
 * e uma sincronização em voo é abandonada se a conta mudar entretanto
 * (generation token + AbortController) — nunca escreve dados da
 * farmácia anterior depois do logout/troca de conta.
 */
async function syncOfflineCache(
  identity: OfflineIdentity,
  signal: AbortSignal,
): Promise<{ products: number; savedAt: string } | null> {
  const generation = readGeneration();
  const stillCurrent = () =>
    !signal.aborted &&
    readGeneration() === generation &&
    readIdentity()?.userId === identity.userId &&
    readIdentity()?.tenantId === identity.tenantId;

  const products: unknown[] = [];
  for (let offset = 0; offset < 10000; offset += 200) {
    const response = await fetch(`/api/products?limit=200&offset=${offset}`, {
      signal,
    });
    if (!response.ok) throw new Error('catalog');
    const data = (await response.json()) as { items?: unknown[]; total?: number };
    products.push(...(data.items ?? []));
    if (products.length >= (data.total ?? products.length)) break;
  }
  if (!stillCurrent()) return null;
  const storedProducts = writeCatalogCache(identity, products);

  const customers: unknown[] = [];
  let customersComplete = true;
  for (let offset = 0; offset < 10000; offset += 200) {
    const response = await fetch(`/api/customers?limit=200&offset=${offset}`, {
      signal,
    });
    if (!response.ok) {
      customersComplete = false;
      break;
    }
    const data = (await response.json()) as { items?: unknown[] };
    const page = data.items ?? [];
    customers.push(...page);
    if (page.length < 200) break;
  }
  // Resultado vazio também substitui a cópia antiga (não fica a anterior).
  if (customersComplete && stillCurrent()) {
    writeCustomersCache(identity, customers);
  }

  return { products: Math.max(storedProducts, 0), savedAt: new Date().toISOString() };
}

export function Pos() {
  const [identity, setIdentity] = useState<OfflineIdentity | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [discount, setDiscount] = useState('0');
  const [discountReason, setDiscountReason] = useState('');
  const [payments, setPayments] = useState<PaymentLine[]>([]);
  const [payMethod, setPayMethod] = useState<Method>('cash');
  const [payAmount, setPayAmount] = useState('');
  const [payReference, setPayReference] = useState('');
  const [prescription, setPrescription] = useState({
    doctorName: '',
    doctorLicense: '',
    issuedAt: '',
    notes: '',
    photoPresented: false,
  });
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerFromCache, setCustomerFromCache] = useState(false);
  const [customerResultsFromCache, setCustomerResultsFromCache] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{
    id: string;
    number: string;
    total: string;
    change: string;
  } | null>(null);
  const [queueItems, setQueueItems] = useState<PendingSale[]>([]);
  const [otherCount, setOtherCount] = useState(0);
  const [legacyItems, setLegacyItems] = useState<LegacyPendingSale[]>([]);
  const [invalidCount, setInvalidCount] = useState(0);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [offlineSale, setOfflineSale] = useState<string | null>(null);
  const [cacheInfo, setCacheInfo] = useState<{
    products: number;
    savedAt: string | null;
  }>({ products: 0, savedAt: null });
  const [usingCache, setUsingCache] = useState(false);
  const [sessionChanged, setSessionChanged] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const identityRef = useRef<OfflineIdentity | null>(null);
  const syncingRef = useRef(false);
  const cacheAbortRef = useRef<AbortController | null>(null);
  const generationRef = useRef<number | null>(null);

  const refreshQueue = useCallback((who: OfflineIdentity | null) => {
    const { items, invalidCount: invalid } = readQueue();
    setInvalidCount(invalid);
    if (!who) {
      setQueueItems([]);
      setOtherCount(0);
      setLegacyItems([]);
      return items;
    }
    setQueueItems(visibleQueueItems(items, who));
    setOtherCount(otherUsersQueueCount(items, who));
    setLegacyItems(canManageQueue(who.role) ? readLegacyQueue() : []);
    return items;
  }, []);

  const refreshCacheInfo = useCallback((who: OfflineIdentity | null) => {
    if (!who) {
      setCacheInfo({ products: 0, savedAt: null });
      return;
    }
    const cache = readCatalogCache(who);
    setCacheInfo({
      products: cache?.items.length ?? 0,
      savedAt: cache?.savedAt ?? null,
    });
  }, []);

  /**
   * A sessão deste dispositivo continua a ser a desta página? Uma aba
   * antiga (aberta antes de logout/troca de conta noutra aba) tem a
   * identidade e a geração desatualizadas: para de sincronizar, de
   * guardar vendas e de submeter em nome de outro.
   */
  const sessionStillCurrent = useCallback((): boolean => {
    const who = identityRef.current;
    if (!who) return false;
    const current =
      identityStillCurrent(who) &&
      (generationRef.current === null ||
        readGeneration() === generationRef.current);
    if (!current) {
      clearSessionMarks();
      setSessionChanged(true);
    }
    return current;
  }, []);

  /** Envia uma venda guardada. Só o criador sincroniza as suas. */
  const syncOne = useCallback(
    async (item: PendingSale): Promise<'ok' | 'transient' | 'permanent' | 'skipped'> => {
      const who = identityRef.current;
      if (!who || !isOwnSale(item, who)) return 'skipped';
      // Revalidar identidade/farmácia imediatamente antes de enviar:
      // quem está com sessão agora tem de ser o criador registado.
      if (!sessionStillCurrent()) return 'skipped';
      if (queuedSalePrivilegeIssue(item, who)) return 'skipped';
      const generation = readGeneration();

      let response: Response;
      try {
        response = await fetch('/api/sales', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Payload imutável desde a criação: inclui localId, hora
          // original (terminalCreatedAt) e criador (creatorUserId).
          body: JSON.stringify(item.payload),
        });
      } catch {
        return 'transient';
      }

      // Conta mudou durante o envio: não mexer na fila do anterior.
      if (readGeneration() !== generation || !identityStillCurrent(who)) {
        setSessionChanged(true);
        return 'skipped';
      }

      const outcome = classifySyncStatus(response.status);
      if (outcome === 'ok') {
        removeQueuedSale(item.localId);
        return 'ok';
      }
      if (outcome === 'permanent') {
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        markQueuedRefused(
          item.localId,
          data.error ?? `Servidor recusou (HTTP ${response.status}).`,
        );
        return 'permanent';
      }
      // Transitório (401/403/5xx/rede): não é recusa, fica intacta.
      return 'transient';
    },
    [sessionStillCurrent],
  );

  const syncQueue = useCallback(async () => {
    const who = identityRef.current;
    if (!who || syncingRef.current) return;
    if (!sessionStillCurrent()) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      const { items } = readQueue();
      let transient = false;
      for (const item of items) {
        // Só as criadas nesta aba sincronizam sozinhas; herdadas ou
        // plantadas aguardam confirmação explícita no ecrã.
        if (!autoSyncEligible(item, who)) continue;
        if (!sessionStillCurrent()) break;
        const outcome = await syncOne(item);
        if (outcome === 'transient') {
          transient = true;
          break;
        }
        // Recusada fica marcada e a sincronização continua com as
        // seguintes — uma venda recusada não bloqueia as outras.
      }
      setSyncNotice(
        transient
          ? 'Sincronização interrompida (sessão expirada ou servidor indisponível). As vendas continuam guardadas; tente outra vez.'
          : null,
      );
      const remaining = refreshQueue(who);
      if (!remaining.some((item) => isOwnSale(item, who))) {
        setOfflineSale(null);
      }
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }, [refreshQueue, sessionStillCurrent, syncOne]);

  const refreshCache = useCallback(async () => {
    const who = identityRef.current;
    if (!who || !sessionStillCurrent()) return;
    cacheAbortRef.current?.abort();
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    try {
      const result = await syncOfflineCache(who, controller.signal);
      if (result && identityRef.current?.userId === who.userId) {
        setCacheInfo({ products: result.products, savedAt: result.savedAt });
      }
    } catch {
      // Sem ligação ou sessão inválida: fica a cópia anterior do mesmo
      // utilizador, dentro da validade de 24 h.
    }
  }, [sessionStillCurrent]);

  useEffect(() => {
    const who = readIdentity();
    identityRef.current = who;
    generationRef.current = readGeneration();
    setIdentity(who);
    setOnline(navigator.onLine);
    refreshQueue(who);
    refreshCacheInfo(who);

    const handleOnline = () => {
      setOnline(true);
      void syncQueue();
      void refreshCache();
    };
    const handleOffline = () => setOnline(false);

    const handleSessionCheck = () => {
      if (identityRef.current) sessionStillCurrent();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    // Logout/troca de conta noutra aba muda identidade/geração no
    // armazenamento: esta aba antiga deteta e para de sincronizar.
    window.addEventListener('storage', handleSessionCheck);
    window.addEventListener('focus', handleSessionCheck);
    document.addEventListener('visibilitychange', handleSessionCheck);

    if (navigator.onLine) {
      void syncQueue();
      void refreshCache();
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('storage', handleSessionCheck);
      window.removeEventListener('focus', handleSessionCheck);
      document.removeEventListener('visibilitychange', handleSessionCheck);
      cacheAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (term.length === 0) {
      setResults([]);
      setSearching(false);
      setSearchNotice(null);
      return;
    }

    let cancelled = false;
    setSearching(true);

    const fromCache = () => {
      const who = identityRef.current;
      const cache = who ? readCatalogCache(who) : null;
      if (!cache || cacheAge(cache.savedAt) === 'expired') {
        setResults([]);
        setUsingCache(false);
        setSearchNotice(
          'Sem internet e a cópia do catálogo neste dispositivo expirou (mais de 24 horas) ou não existe. Ligue à internet para atualizar.',
        );
        return;
      }
      setResults(searchCachedProducts(cache.items, term));
      setUsingCache(true);
      setSearchNotice(
        cacheAge(cache.savedAt) === 'old'
          ? `Cópia antiga (guardada ${formatWhen(cache.savedAt)}): preço, stock e receita podem ter mudado. O servidor confirma ao sincronizar.`
          : null,
      );
    };

    const timer = setTimeout(async () => {
      if (!navigator.onLine) {
        if (!cancelled) {
          fromCache();
          setSearching(false);
        }
        return;
      }
      try {
        const response = await fetch(
          `/api/products?q=${encodeURIComponent(term)}&limit=20`,
        );
        if (!response.ok) {
          // Erro do servidor/sessão não é falta de internet: não servir
          // a cópia antiga como se fosse atual.
          if (!cancelled) {
            setResults([]);
            setUsingCache(false);
            setSearchNotice(
              response.status === 401 || response.status === 403
                ? 'Sessão expirada. Entre outra vez para pesquisar produtos.'
                : 'O servidor não respondeu à pesquisa. Tente outra vez.',
            );
          }
          return;
        }
        const data = (await response.json().catch(() => ({}))) as {
          items?: unknown[];
        };
        if (!cancelled) {
          setResults(
            (data.items ?? [])
              .map(sanitizeCachedProduct)
              .filter(
                (product): product is Product =>
                  product !== null && product.is_active !== false,
              ),
          );
          setUsingCache(false);
          setSearchNotice(null);
        }
      } catch {
        // Falha de rede: pesquisa na cópia guardada deste utilizador.
        if (!cancelled) fromCache();
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    const term = customerQuery.trim();
    if (term.length < 2 || customer) {
      setCustomerResults([]);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      const fromCache = () => {
        const who = identityRef.current;
        const cache = who ? readCustomersCache(who) : null;
        if (!cache || cacheAge(cache.savedAt) === 'expired') {
          setCustomerResults([]);
          setCustomerResultsFromCache(false);
          return;
        }
        setCustomerResultsFromCache(true);
        setCustomerResults(searchCachedCustomers(cache.items, term));
      };

      if (!navigator.onLine) {
        if (!cancelled) fromCache();
        return;
      }
      try {
        const response = await fetch(
          `/api/customers?q=${encodeURIComponent(term)}`,
        );
        if (!response.ok) {
          if (!cancelled) setCustomerResults([]);
          return;
        }
        const data = (await response.json().catch(() => ({}))) as {
          items?: Customer[];
        };
        if (!cancelled) {
          setCustomerResultsFromCache(false);
          setCustomerResults(
            (data.items ?? []).map((item) => ({
              id: item.id,
              name: item.name,
              phone: item.phone ?? null,
            })),
          );
        }
      } catch {
        if (!cancelled) fromCache();
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [customerQuery, customer]);

  const subtotal = useMemo(
    () =>
      round2(
        cart.reduce(
          (sum, line) => sum + Number(line.sale_price) * line.quantity,
          0,
        ),
      ),
    [cart],
  );

  const discountValue = Math.max(0, Number(discount.replace(',', '.')) || 0);
  const total = round2(Math.max(subtotal - discountValue, 0));
  const stockOf = (product: Product) => Number(product.stock);

  const needsPrescription = cart.some((line) => line.requires_prescription);

  const paid = round2(
    payments.reduce(
      (sum, payment) => sum + (Number(payment.amount.replace(',', '.')) || 0),
      0,
    ),
  );
  const cashPaid = round2(
    payments
      .filter((payment) => payment.method === 'cash')
      .reduce(
        (sum, payment) =>
          sum + (Number(payment.amount.replace(',', '.')) || 0),
        0,
      ),
  );
  const change = round2(Math.max(paid - total, 0));
  const missing = round2(Math.max(total - paid, 0));
  const hasCredit = payments.some((payment) => payment.method === 'credit');

  function addPayment() {
    setError(null);

    const raw = payAmount.trim() === '' ? missing : Number(payAmount.replace(',', '.'));
    const amount = round2(Number.isFinite(raw) ? raw : 0);

    if (amount <= 0) {
      setError('Indique o valor do pagamento.');
      return;
    }

    if (DIGITAL.has(payMethod) && payReference.trim() === '') {
      setError('Indique a referência do pagamento digital.');
      return;
    }

    if (
      payMethod === 'credit' &&
      identity &&
      !canAuthorizeCredit(identity.role)
    ) {
      setError(
        'Este perfil não pode autorizar fiado. Peça a um farmacêutico, gerente ou administrador.',
      );
      return;
    }

    setPayments((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        method: payMethod,
        amount: String(amount),
        reference: DIGITAL.has(payMethod) ? payReference.trim() : '',
      },
    ]);
    setPayAmount('');
    setPayReference('');
  }

  function removePayment(id: string) {
    setPayments((current) => current.filter((payment) => payment.id !== id));
  }

  function add(product: Product) {
    setError(null);
    setDone(null);

    if (product.is_active === false) {
      setError(`"${product.name}" está desativado e não pode ser vendido.`);
      return;
    }

    if (stockOf(product) <= 0) {
      setError(`"${product.name}" está sem stock.`);
      return;
    }

    const cacheSavedAt = usingCache
      ? (identity ? readCatalogCache(identity)?.savedAt : undefined)
      : undefined;

    setCart((current) => {
      const existing = current.find((line) => line.id === product.id);

      if (existing) {
        if (existing.quantity + 1 > stockOf(product)) {
          setError(`Stock insuficiente para "${product.name}".`);
          return current;
        }
        return current.map((line) =>
          line.id === product.id
            ? { ...line, quantity: line.quantity + 1 }
            : line,
        );
      }

      return [...current, { ...product, quantity: 1, cacheSavedAt }];
    });

    setQuery('');
    setResults([]);
    searchRef.current?.focus();
  }

  function changeQuantity(id: string, delta: number) {
    setCart((current) =>
      current
        .map((line) => {
          if (line.id !== id) return line;
          const next = line.quantity + delta;
          if (next > stockOf(line)) {
            setError(`Stock insuficiente para "${line.name}".`);
            return line;
          }
          return { ...line, quantity: next };
        })
        .filter((line) => line.quantity > 0),
    );
  }

  function clearSaleForm() {
    setCart([]);
    setDiscount('0');
    setDiscountReason('');
    setPayments([]);
    setPayAmount('');
    setPayReference('');
    setPayMethod('cash');
    setCustomer(null);
    setCustomerQuery('');
    setCustomerFromCache(false);
    setPrescription({
      doctorName: '',
      doctorLicense: '',
      issuedAt: '',
      notes: '',
      photoPresented: false,
    });
  }

  async function submit() {
    setError(null);

    if (identity && !sessionStillCurrent()) {
      setError(
        'A sessão mudou noutra aba/janela (logout ou outra conta). Esta página já não regista vendas; recarregue a página. O carrinho ficou como está.',
      );
      return;
    }

    if (cart.length === 0) {
      setError('Adicione pelo menos um produto.');
      return;
    }

    if (payments.length === 0) {
      setError('Adicione pelo menos um pagamento.');
      return;
    }

    if (Math.abs(paid - change - total) > 0.01) {
      setError(
        `Faltam ${money(missing)} para completar o total de ${money(total)}.`,
      );
      return;
    }

    if (change > cashPaid + 0.001) {
      setError('O troco só pode sair da parte paga em dinheiro.');
      return;
    }

    // Espelho das regras do servidor: quem não pode dar desconto/fiado
    // também não o deixa guardado offline para sincronizar depois.
    if (discountValue > 0 && identity && !canGiveDiscount(identity.role)) {
      setError(
        'Este perfil não pode dar desconto. Peça a um gerente ou administrador.',
      );
      return;
    }

    if (
      discountValue > 0 &&
      discountValue > (subtotal * MAX_DISCOUNT_PERCENT) / 100 + 0.001
    ) {
      setError(
        `Desconto acima do limite deste perfil (${MAX_DISCOUNT_PERCENT}% do subtotal).`,
      );
      return;
    }

    if (discountValue > 0 && discountReason.trim().length < 5) {
      setError('Indique o motivo do desconto (mínimo 5 caracteres).');
      return;
    }

    // Receita opcional: sem receita apresentada a venda conclui na mesma
    // (fica registado). Só se avisa se o nome preenchido for curto demais.
    if (
      prescription.doctorName.trim() &&
      prescription.doctorName.trim().length < 3
    ) {
      setError(
        'Nome do médico demasiado curto — complete ou deixe o campo vazio.',
      );
      return;
    }

    if (hasCredit && !customer) {
      setError('O fiado exige um cliente identificado.');
      return;
    }

    if (hasCredit && identity && !canAuthorizeCredit(identity.role)) {
      setError(
        'Este perfil não pode autorizar fiado. Peça a um farmacêutico, gerente ou administrador.',
      );
      return;
    }

    // Cliente vindo da cópia local: confirmar nome+telefone antes de
    // lançar fiado, para a dívida não ir para a pessoa errada. O
    // servidor revalida limite e perfil ao registar/sincronizar.
    if (hasCredit && customer && customerFromCache) {
      const confirmed = window.confirm(
        `Confirmar fiado para ${customer.name}` +
          `${customer.phone ? ` (${customer.phone})` : ''}? ` +
          'Este cliente veio da cópia guardada neste dispositivo.',
      );
      if (!confirmed) return;
    }

    setSubmitting(true);

    const localId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const payload = {
      items: cart.map((line) => ({
        productId: line.id,
        quantity: line.quantity,
      })),
      payments: payments.map((payment) => ({
        method: payment.method,
        amount: Number(payment.amount.replace(',', '.')) || 0,
        reference: DIGITAL.has(payment.method)
          ? payment.reference.trim()
          : null,
      })),
      discount: discountValue,
      discountReason: discountValue > 0 ? discountReason.trim() : null,
      change,
      customerId: customer?.id ?? null,
      localId,
      // Hora original e criador: o servidor atual ignora campos extra;
      // quando passar a usá-los, a venda offline mantém a sua hora e
      // quem a fez, mesmo sincronizando mais tarde.
      terminalCreatedAt: createdAt,
      creatorUserId: identity?.userId ?? null,
      catalogCacheSavedAt:
        cart
          .map((line) => line.cacheSavedAt)
          .filter((value): value is string => !!value)
          .sort()[0] ?? null,
      prescription: needsPrescription
        ? {
            doctorName: prescription.doctorName.trim() || null,
            doctorLicense: prescription.doctorLicense.trim() || null,
            issuedAt: prescription.issuedAt || null,
            notes: prescription.notes.trim() || null,
            photoPresented: prescription.photoPresented,
          }
        : null,
    };

    const label = `${cart.length} linha(s) · ${money(total)}`;

    try {
      const response = await fetch('/api/sales', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        sale?: {
          id: string;
          series: string;
          number: string;
          total: string;
          change?: string;
        };
      };

      if (!response.ok || !data.sale) {
        setError(
          classifySyncStatus(response.status) === 'transient'
            ? `Servidor indisponível ou sessão expirada (HTTP ${response.status}). A venda NÃO foi registada; o carrinho ficou como está, tente outra vez.`
            : (data.error ?? 'Não foi possível registar a venda.'),
        );
        return;
      }

      setDone({
        id: data.sale.id,
        number: `${data.sale.series}/${data.sale.number}`,
        total: data.sale.total,
        change: data.sale.change ?? '0',
      });
      setOfflineSale(null);
      clearSaleForm();
    } catch {
      // Sem rede: guardar no dispositivo, ligada a quem fez a venda.
      if (identity && !sessionStillCurrent()) {
        setError(
          'A sessão mudou noutra aba/janela enquanto a venda era enviada: a venda NÃO foi guardada nesta conta. Recarregue a página; o carrinho ficou como está.',
        );
        return;
      }
      if (!identity) {
        setError(
          'Sem internet e sem utilizador identificado neste dispositivo: a venda NÃO foi guardada. Entre outra vez e tente de novo; o carrinho ficou como está.',
        );
        return;
      }

      const item = makePendingSale({
        identity,
        localId,
        createdAt,
        label,
        payload,
      });

      if (!enqueueSale(item)) {
        // Armazenamento cheio/bloqueado: nunca confirmar guardada.
        setError(
          'ATENÇÃO: não foi possível guardar a venda neste dispositivo (armazenamento cheio ou bloqueado). A venda NÃO ficou registada. Não entregue o medicamento nem feche esta página; liberte espaço ou ligue à internet e tente outra vez. O carrinho ficou como está.',
        );
        return;
      }

      refreshQueue(identity);
      refreshCacheInfo(identity);
      setOfflineSale(`${label} guardada no dispositivo.`);
      setDone(null);
      clearSaleForm();
    } finally {
      setSubmitting(false);
    }
  }

  async function retryQueued(item: PendingSale) {
    if (!identity || !isOwnSale(item, identity)) return;
    if (!sessionStillCurrent()) return;
    if (queuedSalePrivilegeIssue(item, identity)) return;
    // Herdada de outra sessão (ou plantada): nunca sincroniza por este
    // atalho — abre a confirmação com resumo.
    if (!wasCreatedThisSession(item)) {
      setConfirmingId(item.localId);
      return;
    }
    if (isQueueItemExpired(item)) {
      const confirmed = window.confirm(
        `Esta venda foi feita em ${formatWhen(item.createdAt)} (${ageLabel(item.createdAt)}), ` +
          'há mais de 7 dias. Sincronizar agora pode lançá-la fora do dia/caixa original. Continuar?',
      );
      if (!confirmed) return;
    }
    setSyncing(true);
    try {
      if (item.syncError) clearQueuedRefusal(item.localId);
      const outcome = await syncOne({ ...item, syncError: undefined });
      setSyncNotice(
        outcome === 'transient'
          ? 'Não foi possível sincronizar agora (sessão expirada ou servidor indisponível). A venda continua guardada.'
          : null,
      );
      refreshQueue(identity);
    } finally {
      setSyncing(false);
    }
  }

  async function confirmInheritedAndSync(item: PendingSale) {
    if (!identity || !isOwnSale(item, identity)) return;
    if (!sessionStillCurrent()) return;
    if (queuedSalePrivilegeIssue(item, identity)) return;
    setSyncing(true);
    try {
      if (item.syncError) clearQueuedRefusal(item.localId);
      const outcome = await syncOne({ ...item, syncError: undefined });
      setSyncNotice(
        outcome === 'transient'
          ? 'Não foi possível sincronizar agora (sessão expirada ou servidor indisponível). A venda continua guardada.'
          : outcome === 'skipped'
            ? 'A venda não foi enviada (sessão ou privilégio não confere). Continua guardada.'
            : null,
      );
      if (outcome === 'ok' || outcome === 'permanent') setConfirmingId(null);
      refreshQueue(identity);
    } finally {
      setSyncing(false);
    }
  }

  function deleteQueued(item: PendingSale) {
    if (!identity || !canDeleteQueuedSale(item, identity)) return;
    const reason = window.prompt(
      `Apagar a venda guardada "${item.label}" de ${formatWhen(item.createdAt)}` +
        `${item.creatorName ? `, feita por ${item.creatorName}` : ''}? ` +
        'Ela nunca chegou ao servidor. Indique o motivo (mínimo 5 caracteres):',
    );
    if (!reason || reason.trim().length < 5) return;
    recordQueueDeletion({
      localId: item.localId,
      label: item.label,
      createdAt: item.createdAt,
      deletedByUserId: identity.userId,
      deletedByName: identity.fullName,
      tenantId: identity.tenantId,
      reason: reason.trim(),
    });
    removeQueuedSale(item.localId);
    refreshQueue(identity);
  }

  function purgeInvalid() {
    if (!identity || !canManageQueue(identity.role)) return;
    const reason = window.prompt(
      `${invalidCount} registo(s) guardado(s) ilegível(is) ou adulterado(s) ` +
        'serão apagados deste dispositivo sem sincronizar. Indique o motivo (mínimo 5 caracteres):',
    );
    if (!reason || reason.trim().length < 5) return;
    const purged = purgeInvalidQueueItems();
    if (purged > 0) {
      recordQueueDeletion({
        localId: `invalidos-${Date.now()}`,
        label: `${purged} registo(s) ilegível(is)/adulterado(s)`,
        createdAt: '',
        deletedByUserId: identity.userId,
        deletedByName: identity.fullName,
        tenantId: identity.tenantId,
        reason: reason.trim(),
      });
    }
    refreshQueue(identity);
  }

  function deleteLegacy(item: LegacyPendingSale) {
    if (!identity || !canManageQueue(identity.role)) return;
    const reason = window.prompt(
      `Apagar a venda antiga sem dono "${item.label}"? Ela nunca chegou ao servidor ` +
        'e não pode sincronizar. Indique o motivo (mínimo 5 caracteres):',
    );
    if (!reason || reason.trim().length < 5) return;
    recordQueueDeletion({
      localId: item.localId,
      label: item.label,
      createdAt: item.createdAt,
      deletedByUserId: identity.userId,
      deletedByName: identity.fullName,
      tenantId: identity.tenantId,
      reason: reason.trim(),
    });
    removeLegacyQueuedSale(item.localId);
    refreshQueue(identity);
  }

  const ownPending = identity
    ? queueItems.filter((item) => isOwnSale(item, identity)).length
    : 0;
  const autoPending = identity
    ? queueItems.filter((item) => autoSyncEligible(item, identity)).length
    : 0;
  const inheritedPending = identity
    ? queueItems.filter(
        (item) => isOwnSale(item, identity) && !wasCreatedThisSession(item),
      ).length
    : 0;
  const catalogById = useMemo(() => {
    const map = new Map<string, string>();
    if (identity && confirmingId) {
      for (const product of readCatalogCache(identity)?.items ?? []) {
        map.set(product.id, product.name);
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity, confirmingId, cacheInfo.savedAt]);
  const cacheAgeState = cacheInfo.savedAt ? cacheAge(cacheInfo.savedAt) : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Nova venda</h1>
          <p className="mt-1 text-sm text-slate-500">
            Pesquise por nome, código ou código de barras.
          </p>
        </div>
        <Link
          href="/dashboard/vendas"
          className="text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          ← Voltar às vendas
        </Link>
      </div>

      {sessionChanged ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          <p className="font-semibold">A sessão mudou noutra aba/janela.</p>
          <p className="mt-1">
            Houve logout ou entrada com outra conta/farmácia neste
            dispositivo. Esta página antiga já não sincroniza nem regista
            vendas, para nada ser lançado em nome de outro utilizador.
            Recarregue a página para continuar.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-2 rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-800 hover:bg-red-100"
          >
            Recarregar a página
          </button>
        </div>
      ) : null}

      {!identity ? (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
          Utilizador não identificado neste dispositivo: vendas offline e
          cópias locais estão desativadas. Saia e entre outra vez.
        </div>
      ) : null}

      {!online || queueItems.length > 0 || otherCount > 0 || legacyItems.length > 0 || invalidCount > 0 ? (
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-semibold">
              {online
                ? syncing
                  ? 'A sincronizar vendas guardadas…'
                  : 'Vendas guardadas neste dispositivo'
                : 'Sem ligação à internet — a pesquisar no catálogo guardado'}
            </p>
            {online && autoPending > 0 && !sessionChanged ? (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void syncQueue()}
                className="rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              >
                Sincronizar agora
              </button>
            ) : null}
          </div>
          <p className="mt-1 text-xs">
            {ownPending > 0
              ? `${ownPending} venda(s) sua(s) por sincronizar. Só sincronizam com a sua conta; as feitas nesta sessão sincronizam sozinhas quando houver internet.`
              : 'As vendas feitas sem internet ficam guardadas, ligadas à sua conta, até sincronizar.'}
            {inheritedPending > 0
              ? ` ${inheritedPending} venda(s) guardada(s) antes desta sessão: reveja o resumo de cada uma e confirme antes de sincronizar — nunca sincronizam sozinhas.`
              : ''}
            {cacheInfo.savedAt
              ? ` Cópia do catálogo: ${cacheInfo.products} produtos, guardada ${formatWhen(cacheInfo.savedAt)}${cacheAgeState === 'expired' ? ' — EXPIRADA (mais de 24 horas), ligue à internet para atualizar' : cacheAgeState === 'old' ? ' — antiga, ligue à internet para atualizar' : ''}.`
              : ' Ainda não há cópia do catálogo neste dispositivo.'}
          </p>
          {syncNotice ? (
            <p className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs">
              {syncNotice}
            </p>
          ) : null}
          {otherCount > 0 ? (
            <p className="mt-2 text-xs">
              Há {otherCount} venda(s) de outro utilizador desta farmácia
              por sincronizar neste dispositivo. Só quem as fez as pode
              sincronizar; um gerente/administrador pode resolver as
              recusadas.
            </p>
          ) : null}
          {invalidCount > 0 ? (
            <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {invalidCount} registo(s) guardado(s) ilegível(is) ou
              adulterado(s) neste dispositivo: não serão sincronizados.
              Avise o gerente/administrador.
              {identity && canManageQueue(identity.role) ? (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={purgeInvalid}
                    className="font-semibold text-red-700 hover:underline"
                  >
                    Apagar registos ilegíveis com motivo
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          {queueItems.map((item) => {
            const own = identity ? isOwnSale(item, identity) : false;
            const expired = isQueueItemExpired(item);
            const inherited = own && !wasCreatedThisSession(item);
            const privilegeIssue =
              own && identity ? queuedSalePrivilegeIssue(item, identity) : null;
            const summary = summarizeQueuedSale(item);
            const confirming = confirmingId === item.localId;
            return (
              <div
                key={item.localId}
                className={`mt-2 rounded-lg border px-3 py-2 text-xs ${
                  item.syncError || privilegeIssue
                    ? 'border-red-200 bg-red-50 text-red-800'
                    : inherited
                      ? 'border-amber-300 bg-amber-100 text-amber-900'
                      : 'border-amber-200 bg-white text-amber-900'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>{item.label}</strong> · {formatWhen(item.createdAt)}{' '}
                    ({ageLabel(item.createdAt)})
                    {!own && item.creatorName
                      ? ` · feita por ${item.creatorName}`
                      : ''}
                    {privilegeIssue
                      ? ` — ${privilegeIssue}`
                      : item.syncError
                        ? ` — recusada pelo servidor: ${item.syncError} Continua guardada; só gerente/administrador a pode apagar, com motivo.`
                        : expired
                          ? ' — com mais de 7 dias: não sincroniza automaticamente.'
                          : inherited
                            ? ' — guardada antes desta sessão: não sincroniza sozinha; reveja e confirme.'
                            : ' — a aguardar sincronização.'}
                  </span>
                  <span className="flex gap-3">
                    {own && online && !sessionChanged && !privilegeIssue ? (
                      inherited ? (
                        <button
                          type="button"
                          disabled={syncing}
                          onClick={() =>
                            setConfirmingId(confirming ? null : item.localId)
                          }
                          className="font-semibold hover:underline disabled:opacity-50"
                        >
                          {confirming ? 'Fechar resumo' : 'Rever e confirmar'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={syncing}
                          onClick={() => void retryQueued(item)}
                          className="font-semibold hover:underline disabled:opacity-50"
                        >
                          {item.syncError || expired
                            ? 'Tentar sincronizar'
                            : 'Sincronizar'}
                        </button>
                      )
                    ) : null}
                    {identity && canDeleteQueuedSale(item, identity) ? (
                      <button
                        type="button"
                        onClick={() => deleteQueued(item)}
                        className="font-semibold text-red-700 hover:underline"
                      >
                        Apagar com motivo
                      </button>
                    ) : null}
                  </span>
                </div>
                {confirming && inherited ? (
                  <div className="mt-2 rounded-lg border border-amber-300 bg-white p-3 text-amber-950">
                    <p className="font-semibold">
                      Confirmar venda guardada antes de sincronizar
                    </p>
                    <p className="mt-1">
                      Esta venda não foi feita nesta sessão. Confirme que a
                      reconhece — se não a fez, não sincronize e avise o
                      gerente/administrador.
                    </p>
                    <ul className="mt-2 list-disc space-y-0.5 pl-5">
                      <li>
                        Feita em {formatWhen(item.createdAt)} (
                        {ageLabel(item.createdAt)})
                        {item.creatorName
                          ? ` por ${item.creatorName}`
                          : ' pela sua conta'}
                        {item.creatorRole
                          ? ` (papel registado: ${item.creatorRole})`
                          : ''}
                        .
                      </li>
                      <li>
                        {summary.lines.length} linha(s), {summary.unitCount}{' '}
                        unidade(s):{' '}
                        {summary.lines
                          .map(
                            (line) =>
                              `${line.quantity}× ${catalogById.get(line.productId) ?? `produto ${line.productId.slice(0, 8)}…`}`,
                          )
                          .join('; ')}
                        .
                      </li>
                      <li>
                        Pagamentos: {money(summary.totalPaid)} (
                        {summary.payments
                          .map(
                            (payment) =>
                              `${methodLabel(payment.method)} ${money(payment.amount)}${payment.reference ? ` ref. ${payment.reference}` : ''}`,
                          )
                          .join('; ')}
                        )
                        {summary.change > 0
                          ? `; troco ${money(summary.change)}`
                          : ''}
                        .
                      </li>
                      {summary.discount > 0 ? (
                        <li>
                          <strong>Desconto de {money(summary.discount)}.</strong>
                        </li>
                      ) : null}
                      {summary.hasCredit ? (
                        <li>
                          <strong>Tem fiado</strong>
                          {summary.customerId
                            ? ` para o cliente ${summary.customerId.slice(0, 8)}…`
                            : ''}
                          .
                        </li>
                      ) : summary.customerId ? (
                        <li>Cliente {summary.customerId.slice(0, 8)}…</li>
                      ) : null}
                      {summary.hasPrescription ? (
                        <li>Inclui registo de receita médica.</li>
                      ) : null}
                      {expired ? (
                        <li>
                          <strong>Com mais de 7 dias:</strong> pode cair fora
                          do dia/caixa original.
                        </li>
                      ) : null}
                      {item.syncError ? (
                        <li>Recusada antes pelo servidor: {item.syncError}</li>
                      ) : null}
                    </ul>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={syncing || sessionChanged}
                        onClick={() => void confirmInheritedAndSync(item)}
                        className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        Reconheço esta venda — sincronizar
                      </button>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirmingId(null)}
                        className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        Não sincronizar agora
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
          {legacyItems.map((item) => (
            <div
              key={item.localId}
              className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
            >
              <span>
                <strong>{item.label}</strong> — venda antiga guardada sem
                dono identificado
                {item.createdAt ? ` (${formatWhen(item.createdAt)})` : ''}.
                Não pode sincronizar; confirme no caixa/stock e apague com
                motivo.
              </span>
              <button
                type="button"
                onClick={() => deleteLegacy(item)}
                className="font-semibold text-red-700 hover:underline"
              >
                Apagar com motivo
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {offlineSale ? (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
          <p className="font-semibold">Venda guardada localmente.</p>
          <p className="mt-1">
            {offlineSale} O recibo é emitido quando sincronizar.
          </p>
        </div>
      ) : null}

      {done ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">
          <p className="font-semibold">Venda {done.number} registada.</p>
          <p className="mt-1">
            Total {money(Number(done.total))}.
            {Number(done.change) > 0
              ? ` Troco ${money(Number(done.change))}.`
              : ''}{' '}
            <Link
              href={`/dashboard/vendas/${done.id}`}
              className="font-medium underline"
            >
              Ver recibo
            </Link>
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <section className="space-y-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <label
              htmlFor="search"
              className="mb-1 block text-sm font-medium text-slate-700"
            >
              Produto
            </label>
            <input
              ref={searchRef}
              id="search"
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Ex.: paracetamol, 500 mg, 1234567890123"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
            />
            {usingCache ? (
              <p className="mt-1 text-xs text-amber-700">
                Sem internet: resultados do catálogo guardado neste
                dispositivo ({cacheInfo.products} produtos
                {cacheInfo.savedAt
                  ? `, guardado ${formatWhen(cacheInfo.savedAt)}`
                  : ''}
                ). Preço, stock e receita são confirmados pelo servidor ao
                sincronizar.
              </p>
            ) : null}
            {searchNotice ? (
              <p className="mt-1 text-xs font-medium text-amber-800">
                {searchNotice}
              </p>
            ) : null}

            {query.trim() !== '' ? (
              <div className="mt-2 max-h-80 overflow-y-auto rounded-lg border border-slate-100">
                {searching ? (
                  <p className="px-3 py-4 text-sm text-slate-400">A procurar…</p>
                ) : results.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-slate-400">
                    Sem resultados.
                  </p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {results.map((product) => {
                      const stock = stockOf(product);
                      return (
                        <li key={product.id}>
                          <button
                            type="button"
                            onClick={() => add(product)}
                            className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-50"
                          >
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium">
                                {product.name}
                              </span>
                              <span className="block text-xs text-slate-400">
                                {product.sku} · {product.unit} ·{' '}
                                {stock > 0 ? `${stock} em stock` : 'sem stock'}
                                {product.requires_prescription
                                  ? ' · receita'
                                  : ''}
                              </span>
                            </span>
                            <span className="whitespace-nowrap text-sm font-semibold tabular-nums">
                              {money(Number(product.sale_price))}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {error}
            </p>
          ) : null}
        </section>

        <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <h2 className="text-sm font-semibold">Carrinho</h2>
            <span className="text-xs text-slate-400">
              {cart.length} linha(s)
            </span>
          </header>

          {cart.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-slate-400">
              O carrinho está vazio.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {cart.map((line) => (
                <li key={line.id} className="px-4 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 truncate text-sm font-medium">
                      {line.name}
                    </p>
                    <p className="text-sm font-semibold tabular-nums">
                      {money(Number(line.sale_price) * line.quantity)}
                    </p>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => changeQuantity(line.id, -1)}
                      className="h-7 w-7 rounded-md border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-100"
                      aria-label={`Diminuir ${line.name}`}
                    >
                      −
                    </button>
                    <span className="w-8 text-center text-sm tabular-nums">
                      {line.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => changeQuantity(line.id, 1)}
                      className="h-7 w-7 rounded-md border border-slate-300 text-sm font-semibold text-slate-600 hover:bg-slate-100"
                      aria-label={`Aumentar ${line.name}`}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setCart((current) =>
                          current.filter((item) => item.id !== line.id),
                        )
                      }
                      className="ml-auto text-xs font-medium text-slate-400 hover:text-red-600"
                    >
                      Remover
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="space-y-3 border-t border-slate-100 p-4">
            <div className="flex items-center justify-between text-sm">
              <span className="text-slate-600">Subtotal</span>
              <span className="font-medium tabular-nums">{money(subtotal)}</span>
            </div>

            <div className="flex items-center justify-between gap-3 text-sm">
              <label htmlFor="discount" className="text-slate-600">
                Desconto (XOF)
              </label>
              <input
                id="discount"
                inputMode="decimal"
                value={discount}
                onChange={(event) => setDiscount(event.target.value)}
                className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-right text-sm tabular-nums outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              />
            </div>

            {discountValue > 0 ? (
              <input
                value={discountReason}
                onChange={(event) => setDiscountReason(event.target.value)}
                placeholder="Motivo do desconto (obrigatório)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
              />
            ) : null}

            <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-base">
              <span className="font-semibold">Total</span>
              <span className="font-semibold tabular-nums">{money(total)}</span>
            </div>

            <div>
              <label
                htmlFor="customer"
                className="mb-1 block text-sm font-medium text-slate-700"
              >
                Cliente (opcional)
              </label>

              {customer ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate">
                    {customer.name}
                    {customer.phone ? (
                      <span className="text-xs text-slate-400">
                        {' '}
                        · {customer.phone}
                      </span>
                    ) : null}
                    {customerFromCache ? (
                      <span className="text-xs font-medium text-amber-700">
                        {' '}
                        · da cópia local
                      </span>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCustomer(null);
                      setCustomerQuery('');
                      setCustomerFromCache(false);
                    }}
                    className="text-xs font-medium text-slate-400 hover:text-red-600"
                  >
                    Remover
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <input
                    id="customer"
                    value={customerQuery}
                    onChange={(event) => setCustomerQuery(event.target.value)}
                    placeholder="Nome ou telefone"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                  {customerResults.length > 0 ? (
                    <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
                      {customerResults.map((item) => (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setCustomer(item);
                              setCustomerFromCache(customerResultsFromCache);
                              setCustomerResults([]);
                            }}
                            className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50"
                          >
                            <span className="min-w-0 truncate">{item.name}</span>
                            <span className="text-xs text-slate-400">
                              {item.phone ?? ''}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </div>

            {needsPrescription ? (
              <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
                <p className="text-sm font-semibold text-amber-900">
                  Receita médica (opcional)
                </p>
                <p className="text-xs text-amber-800">
                  A venda inclui medicamentos sujeitos a receita. Se o cliente
                  disser o nome do remédio, a quantidade e os miligramas
                  exatos, pode vender sem receita — fica registado que foi
                  sem receita apresentada. Se houver receita ou foto,
                  registe aqui.
                </p>
                <input
                  value={prescription.doctorName}
                  onChange={(event) =>
                    setPrescription((current) => ({
                      ...current,
                      doctorName: event.target.value,
                    }))
                  }
                  placeholder="Médico prescritor (opcional)"
                  className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={prescription.doctorLicense}
                    onChange={(event) =>
                      setPrescription((current) => ({
                        ...current,
                        doctorLicense: event.target.value,
                      }))
                    }
                    placeholder="Nº da ordem / licença (opcional)"
                    className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                  <input
                    type="date"
                    value={prescription.issuedAt}
                    onChange={(event) =>
                      setPrescription((current) => ({
                        ...current,
                        issuedAt: event.target.value,
                      }))
                    }
                    className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                  />
                </div>
                <input
                  value={prescription.notes}
                  onChange={(event) =>
                    setPrescription((current) => ({
                      ...current,
                      notes: event.target.value,
                    }))
                  }
                  placeholder="Notas da receita (opcional)"
                  className="w-full rounded-lg border border-amber-300 px-3 py-2 text-sm outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-100"
                />
                <label className="flex items-center gap-2 text-sm text-amber-900">
                  <input
                    type="checkbox"
                    checked={prescription.photoPresented}
                    onChange={(event) =>
                      setPrescription((current) => ({
                        ...current,
                        photoPresented: event.target.checked,
                      }))
                    }
                    className="h-4 w-4 rounded border-amber-300"
                  />
                  Cliente apresentou foto da receita
                </label>
              </div>
            ) : null}

            <div className="space-y-2 rounded-lg border border-slate-200 p-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-700">Pagamento</p>
                <span className="text-xs text-slate-400">
                  {payments.length} linha(s)
                </span>
              </div>

              {payments.length > 0 ? (
                <ul className="divide-y divide-slate-100">
                  {payments.map((payment) => (
                    <li
                      key={payment.id}
                      className="flex items-center justify-between gap-2 py-1.5 text-sm"
                    >
                      <span className="min-w-0">
                        <span className="block truncate">
                          {methodLabel(payment.method)}
                        </span>
                        {payment.reference ? (
                          <span className="block truncate text-xs text-slate-400">
                            {payment.reference}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="tabular-nums">
                          {money(Number(payment.amount))}
                        </span>
                        <button
                          type="button"
                          onClick={() => removePayment(payment.id)}
                          className="text-xs font-medium text-slate-400 hover:text-red-600"
                        >
                          Remover
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-400">
                  Ainda não há pagamentos.
                </p>
              )}

              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  value={payMethod}
                  onChange={(event) =>
                    setPayMethod(event.target.value as Method)
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                >
                  {METHODS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <input
                    inputMode="decimal"
                    value={payAmount}
                    onChange={(event) => setPayAmount(event.target.value)}
                    placeholder={missing > 0 ? money(missing) : 'Valor'}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                  />
                  <button
                    type="button"
                    onClick={() => setPayAmount(String(missing))}
                    disabled={missing <= 0}
                    className="whitespace-nowrap rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
                  >
                    Resto
                  </button>
                </div>
              </div>

              {DIGITAL.has(payMethod) ? (
                <input
                  value={payReference}
                  onChange={(event) => setPayReference(event.target.value)}
                  placeholder="Referência da transação"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-100"
                />
              ) : null}

              <button
                type="button"
                onClick={addPayment}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
              >
                Adicionar pagamento
              </button>

              <div className="space-y-1 border-t border-slate-100 pt-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Pago</span>
                  <span className="tabular-nums">{money(paid)}</span>
                </div>
                {missing > 0 ? (
                  <div className="flex items-center justify-between text-amber-700">
                    <span>Falta</span>
                    <span className="tabular-nums">{money(missing)}</span>
                  </div>
                ) : null}
                {change > 0 ? (
                  <div className="flex items-center justify-between font-medium text-emerald-700">
                    <span>Troco</span>
                    <span className="tabular-nums">{money(change)}</span>
                  </div>
                ) : null}
              </div>
            </div>

            <button
              type="button"
              onClick={submit}
              disabled={submitting || cart.length === 0 || sessionChanged}
              className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? 'A registar…' : `Receber ${money(total)}`}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
