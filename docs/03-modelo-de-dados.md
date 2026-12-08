# 03 — Modelo de Dados

Esquema implementado em `db/01-schema.sql` (tabelas, índices, gatilhos),
`db/02-partitions.sql` (partições mensais) e `db/03-rls.sql` (políticas).

## 1. Diagrama de relações

```
plans ──< subscriptions >── tenants
                              │
        ┌─────────────────────┼───────────────────────────┐
        │                     │                           │
   branding_assets        users                     terminals
                              │                           │
   ┌──────────────────────────┼──────────────┐            │
   │                          │              │            │
customers                 sessions      support_access     │
   │                                                     │
   │  ┌──────────────┐                                   │
   └──│ sales        │──< sale_items >── products ──< product_batches
      │ (partição)   │──< payments          │              │
      └──────────────┘                      │              │
             │                              └──< stock_movements (partição)
             └──< sale_sync_keys                 │
                                                 │
product_categories ──< products                  │
suppliers ──< purchase_orders ──< purchase_order_items
suppliers ──< product_batches
cash_sessions · sync_batches · audit_log (partição)
document_sequences · login_attempts
```

## 2. Domínio: plataforma e tenancy

| Tabela | Papel | Notas |
|---|---|---|
| `plans` | Planos comerciais | Limites de utilizadores/terminais, `features jsonb` |
| `tenants` | Farmácia (tenant) | Dados fiscais, identidade visual, estado, plano |
| `subscriptions` | Subscrição da farmácia | Um registo ativo por tenant (índice parcial) |

`tenants.status`: `trial` → `active` → `suspended` → `cancelled`.
Suspensão bloqueia escrita, mantém leitura e exportação.

## 3. Domínio: identidade e acesso

| Tabela | Papel | Notas |
|---|---|---|
| `users` | Utilizadores | `role`, `tenant_id` (NULL só para suporte), hash Argon2id, 2FA |
| `sessions` | Sessões ativas | Token guardado em hash, `mfa_verified`, expiração |
| `login_attempts` | Tentativas de login | Base para rate limit e deteção de força bruta |
| `support_access` | Concessões temporárias | `expires_at` obrigatório, `revoked_at` opcional |

Invariantes:

- `support_operator` ⇔ `tenant_id IS NULL`; restantes perfis ⇔ `tenant_id NOT NULL`.
- E-mail único por tenant (case-insensitive) e único globalmente para suporte.
- `mfa_enforced = true` para `pharmacy_admin`.

## 4. Domínio: identidade visual

| Tabela | Papel |
|---|---|
| `branding_assets` | Versões de logótipo, fotografia da farmácia e avatar |

Campos relevantes: `kind`, `storage_path`, `mime_type`, `byte_size`,
`width`/`height`, `checksum`, `version`, `is_current`, `exif_stripped`.

- Um único `is_current` por `(tenant_id, kind)`.
- Versões antigas ficam em histórico (reverter = marcar outra como atual).
- `tenants.logo_asset_id` aponta para a versão atual.

## 5. Domínio: catálogo e stock

| Tabela | Papel |
|---|---|
| `product_categories` | Categorias com hierarquia (parent_id) |
| `products` | Catálogo: SKU, código de barras, preços, stock mínimo |
| `product_batches` | Lotes: número, validade, quantidade disponível, custo |
| `suppliers` | Fornecedores |
| `purchase_orders` / `purchase_order_items` | Encomendas e linhas |
| `stock_movements` | Movimentos (entrada, saída, ajuste, perda, devolução) |

Regras:

- SKU e código de barras únicos por tenant.
- `quantity_available` do lote é atualizado pelo gatilho
  `app.apply_stock_movement()` a cada movimento inserido.
- Movimentos são **imutáveis** (não há UPDATE/DELETE); corrige-se com movimento
  inverso e motivo.
- Produto e lote expirados não podem ser vendidos (validação na aplicação +
  consulta de disponibilidade).

## 6. Domínio: vendas

| Tabela | Papel | Partição |
|---|---|---|
| `sales` | Cabeçalho da venda/fatura | Mensal por `created_at` |
| `sale_items` | Linhas da venda | Mensal por `created_at` |
| `payments` | Pagamentos (misto suportado) | Mensal por `created_at` |
| `sale_sync_keys` | Idempotência do offline | Não particionada |
| `document_sequences` | Numeração sequencial por série/ano | Não particionada |

Campos fiscais congelados na venda: `invoice_logo_asset_id`,
`invoice_logo_path`, `invoice_footer`, `series`, `number`, `total`.

Estados: `draft` → `pending_payment` → `completed` → `voided`.

Invariantes (garantidos por gatilho e CHECK):

1. Vendas não são apagadas.
2. `series`, `number`, `subtotal`, `total` e `tenant_id` são imutáveis.
3. `status = 'voided'` exige `void_reason` e `voided_by`.
4. Métodos digitais (`orange_money`, `teletaku`, `psi_cedeao`) exigem `reference`
   — exceto enquanto `status = 'pending'`.
5. Soma dos pagamentos confirmados = `sales.total` (validado na aplicação, dentro
   da mesma transação).
6. `local_id` único por tenant (`sale_sync_keys`) garante idempotência.

## 7. Domínio: caixa e sincronização

| Tabela | Papel |
|---|---|
| `cash_sessions` | Abertura/fecho de caixa por terminal, esperado vs. contado |
| `sync_batches` | Lotes recebidos do POS, com estado e contagem |
| `terminals` | Terminais registados por farmácia (device_id único) |

- Só pode haver **uma sessão de caixa aberta por terminal** (índice parcial).
- `cash_sessions.signature_hash` sela o fecho (hash do conteúdo + utilizador).

## 8. Domínio: auditoria

`audit_log` (particionada mensal) guarda: `tenant_id`, `actor_user_id`,
`actor_role`, `action`, `entity`, `entity_id`, `before_data`, `after_data`,
`reason`, `ip`, `user_agent`, `created_at`.

- **Imutável**: gatilhos bloqueiam `UPDATE`, `DELETE` e `TRUNCATE`.
- Sem chaves estrangeiras para `tenants`/`users` — o registo sobrevive ao
  apagamento das entidades.
- Ações auditadas: login/logout, falhas de login, vendas e anulações, alterações
  de preço/stock, configurações fiscais, gestão de utilizadores, acessos de
  suporte, exportações e fechos de caixa.

## 9. Índices principais

| Índice | Objetivo |
|---|---|
| `sales (tenant_id, created_at DESC)` | Listagem e relatórios por período |
| `sale_items (tenant_id, product_id)` | Produtos mais vendidos |
| `product_batches (tenant_id, expiry_date) WHERE quantity_available > 0` | Alertas de validade |
| `products (tenant_id, name)` + GIN trigram | Pesquisa no POS |
| `stock_movements (tenant_id, product_id, created_at DESC)` | Histórico por produto |
| `audit_log (tenant_id, created_at DESC)` | Consulta de auditoria |
| `users (tenant_id, lower(email))` | Login |
| `sessions (token_hash)` | Resolução de sessão |

## 10. Retenção

| Dados | Retenção |
|---|---|
| Vendas, itens, pagamentos | Enquanto a farmácia for cliente + prazo legal |
| Movimentos de stock | 5 anos |
| Auditoria | 2 anos (configurável), depois arquivo comprimido |
| Tentativas de login | 90 dias |
| Sessões expiradas | 30 dias após expiração |
| Ficheiros de identidade visual antigos | Últimas 10 versões por tipo |

O expurgo corre por job e é ele próprio auditado.
