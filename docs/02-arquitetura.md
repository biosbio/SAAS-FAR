# 02 — Arquitetura

## 1. Estilo arquitetural

**Monólito modular multi-tenant** com uma única aplicação e uma única base de
dados PostgreSQL, isolamento por `tenant_id` e **RLS** na base de dados.

Porquê não microserviços: com 3–10 farmácias e ~1M unidades/ano, a carga é
baixa. Microserviços acrescentariam latência, complexidade operacional e custo
sem benefício. O código é organizado por módulos (domínios) com fronteiras
claras, o que permite extrair um serviço mais tarde se for necessário.

```
┌──────────────────────────────────────────────────────────────┐
│  Navegador / PWA (tablet, PC)                                │
│  Next.js App Router · React · Tailwind · IndexedDB (POS)     │
└───────────────┬──────────────────────────────┬───────────────┘
                │ HTTPS (JSON/RPC)             │ fila offline
                ▼                              ▼
┌──────────────────────────────────┐   ┌──────────────────────┐
│  Backend Next.js (server actions)│   │ Service Worker +     │
│  · sessão e 2FA                  │   │ IndexedDB (POS)      │
│  · regras de negócio             │   └──────────────────────┘
│  · define app.tenant_id por tx   │
└───────┬──────────────────┬───────┘
        │ SQL (pool)       │ Storage API
        ▼                  ▼
┌──────────────────┐  ┌────────────────────┐
│ PostgreSQL       │  │ Supabase Storage   │
│ (local → Supabase)│  │ (logótipos, fotos) │
│ RLS por tenant   │  └────────────────────┘
└──────────────────┘
```

## 2. Stack

| Camada | Escolha | Notas |
|---|---|---|
| Frontend/Backend | **Next.js (App Router) + TypeScript** | Server Components para leitura, Server Actions/Route Handlers para escrita |
| UI | Tailwind CSS + componentes próprios | Design system em `docs/` quando existir |
| Base de dados | **PostgreSQL 17** | Local em Docker; produção no Supabase |
| Acesso a dados | SQL tipado (Drizzle ou `pg` + repositórios) | Sem ORM pesado; consultas explícitas |
| Autenticação | Sessões próprias (cookie `HttpOnly`, `Secure`, `SameSite=Lax`) | Hash Argon2id; TOTP para 2FA |
| Ficheiros | Supabase Storage (S3-compatible) | Caminho `tenant/{tenant_id}/...`, sem execução |
| POS offline | Service Worker + IndexedDB + outbox | Sincronização em lotes idempotentes |
| Testes | Vitest (unit) + Playwright (E2E) | Inclui testes de isolamento entre tenants |
| Deploy | Vercel (app) + Supabase (BD e storage) | Alternativa: VPS + Docker |

## 3. Tenancy

### 3.1 Identificação do tenant

- Cada pedido autenticado resolve a sessão → `user.tenant_id`.
- O backend abre uma transação e executa, **antes de qualquer consulta**:

```sql
SET LOCAL app.tenant_id = '<uuid-do-tenant>';
SET LOCAL app.user_id   = '<uuid-do-utilizador>';
```

`SET LOCAL` garante que o contexto morre no fim da transação — não vaza entre
pedidos que reutilizam a mesma ligação do pool.

- As políticas de RLS filtram sempre por `app.current_tenant()`.
- O `tenant_id` **nunca** vem do corpo do pedido nem do URL.

### 3.2 Operador de suporte

O acesso de suporte é temporário:

1. O operador **pede** acesso (motivo e duração); o pedido fica `pending` e
   não concede nada. O admin da farmácia aprova ou rejeita em
   Configurações — só a aprovação inicia a janela temporária. Sem grant
   aprovado e ativo, a consola de suporte só mostra nome/slug da farmácia.
2. O backend valida a concessão e só então define `app.tenant_id` para essa
   farmácia, numa sessão marcada como suporte.
3. Todas as ações ficam em `audit_log` com `actor_role = 'support_operator'`.
4. O acesso expira automaticamente (`expires_at`) e pode ser revogado.

### 3.3 Trabalhos de sistema

Jobs de manutenção (backups, partições, relatórios agregados) ligam-se com o
login least-privilege `saasfar_service` (herda os privilégios do grupo
`app_service` e tem `BYPASSRLS` próprio — o atributo não é herdado por
membership; nunca superutilizador). Esse login **nunca** serve pedidos de
utilizadores diretamente.

Exceção controlada: o **login** resolve a conta e a sessão com o pool de serviço
(antes de existir um tenant), e devolve o pedido ao contexto de tenant assim
que a sessão é validada.

## 4. Sessões e 2FA

```
POST /login (email, senha)
  ├─ verifica hash Argon2id, bloqueio e rate limit
  ├─ cria sessão com mfa_verified = false
  ├─ se user.mfa_enabled → devolve { mfaRequired: true }
  └─ senão → sessão completa (só permitido a perfis sem 2FA obrigatório)

POST /mfa/verify (código TOTP)
  ├─ valida TOTP (janela ±1 passo de 30 s)
  ├─ marca sessão mfa_verified = true
  └─ ações sensíveis exigem mfa_verified = true
```

- Segredo TOTP guardado **cifrado** (`mfa_secret_enc`), chave em variável de
  ambiente.
- Sessões: expiração absoluta (12 h) + inatividade (30 min) + rotação do token.
- Desativar utilizador revoga todas as sessões.

## 5. POS offline e sincronização

### 5.1 Princípios

- O terminal **nunca** depende do servidor para vender.
- Toda a operação local recebe um `local_id` (UUID v4 gerado no terminal).
- A fila de saída (outbox) é persistida em IndexedDB e reenviada até confirmação.
- O servidor é **idempotente**: reenvios não duplicam vendas.

### 5.2 Protocolo

```
1. Terminal cria venda local:  local_id, terminal_created_at, itens, pagamentos
2. Envia lote:                 POST /api/sync   { device_batch_id, vendas[] }
3. Servidor, numa transação:
     a. regista o lote em sync_batches (unique tenant_id + device_batch_id)
     b. para cada venda: INSERT em sale_sync_keys (unique tenant_id + local_id)
        - conflito → já aplicada → marca como duplicate, não reinsere
     c. atribui número sequencial definitivo (document_sequences)
     d. grava venda, itens, pagamentos e movimentos de stock
4. Devolve o mapeamento local_id → número fiscal
5. Terminal remove da outbox e imprime o talão definitivo se necessário
```

### 5.3 Conflitos

| Situação | Regra |
|---|---|
| Venda reenviada | Ignorada (idempotência por `local_id`) |
| Stock insuficiente no servidor | A venda é aceite (já aconteceu na loja); gera alerta de divergência |
| Lote expirado entretanto | A venda é aceite e marcada para revisão |
| Venda anulada offline | Enviada como anulação com motivo e autor |

Nenhum conflito é descartado em silêncio: todos geram registo de auditoria.

### 5.4 Numeração fiscal

- `document_sequences(tenant_id, doc_type, series, period_year, next_value)`.
- O número é atribuído **no servidor**, com `UPDATE ... RETURNING` sob lock de
  linha — sem buracos por concorrência.
- Offline, o talão provisório mostra `PENDENTE-<local_id>`; ao sincronizar, o
  número definitivo é associado e pode ser reimpresso.

## 6. Identidade visual e ficheiros

- Upload → validação do tipo real (magic bytes) → limite 2 MB → remoção de EXIF
  → redimensionamento → gravação em `branding_assets` com `version` incremental
  e `checksum`.
- Apenas um `is_current` por `(tenant_id, kind)` — índice único parcial.
- Cada venda guarda `invoice_logo_asset_id`, `invoice_logo_path` e
  `invoice_footer`: a fatura reimpressa anos depois continua igual.
- Ficheiros servidos por URL assinado de curta duração; nunca por caminho
  direto previsível.

## 7. Relatórios

- **Tabelas agregadas** (`daily_sales_summary`, a criar na fase de relatórios)
  atualizadas por job, para não varrer milhões de linhas.
- Consultas de detalhe usam os índices por `(tenant_id, created_at)`.
- Exportações grandes correm em job assíncrono e geram ficheiro temporário.

## 8. Particionamento

| Tabela | Chave | Motivo |
|---|---|---|
| `sales` | `created_at` mensal | Volume alto, consultas por período |
| `sale_items` | `created_at` mensal | Cresce com as linhas de venda |
| `payments` | `created_at` mensal | Alinhado com `sales` (FK composta) |
| `stock_movements` | `created_at` mensal | Milhões de movimentos |
| `audit_log` | `created_at` mensal | Cresce mais do que as vendas |

- Função `app.ensure_monthly_partitions(parent, from, months)` cria partições.
- Job mensal cria os 3 meses seguintes; alerta se faltar partição.
- Partição `DEFAULT` existe como rede de segurança (ver `db/README.md` para o
  procedimento correto de a esvaziar antes de criar partições novas).

## 9. Migração local → Supabase

1. Manter a **mesma versão major** do PostgreSQL local e no Supabase.
2. Esquema versionado em `db/*.sql` (a partir da fase 2, migrações numeradas).
3. Criar projeto Supabase, aplicar esquema, ativar RLS, criar papéis.
4. Copiar dados com `pg_dump`/`pg_restore` (ou `supabase db push`).
5. Testar com uma cópia real antes de mudar o DNS da aplicação.
6. A aplicação muda `DATABASE_URL` e `DATABASE_URL_APP` para **dois logins
   distintos** criados no destino: serviço least-privilege que herda
   `app_service` com BYPASSRLS próprio, nunca superutilizador — ver
   `db/10-plataforma.sql` e `docs/07-rotacao-e-deployment.md`) e aplicação
   que herda
   apenas `app_user` (sujeita a RLS — a app recusa arrancar se este papel
   ignorar a RLS). Fora de localhost, ambas as URLs levam
   `?sslmode=verify-full`. Nunca usar a URL única/superutilizador do
   fornecedor nos dois pools: isso desliga o isolamento entre farmácias.

O que evita reescrita: SQL padrão, sem extensões exóticas, `tenant_id` desde o
primeiro dia, e uma camada de repositórios que isola o acesso a dados.

## 10. Decisões e trade-offs

| Decisão | Alternativa rejeitada | Porquê |
|---|---|---|
| PostgreSQL + RLS | Firestore/NoSQL | Dados relacionais (stock, lotes, vendas, relatórios); agregações caras em NoSQL |
| Monólito modular | Microserviços | Escala e equipa não justificam; operação mais simples |
| Supabase | VPS + Postgres | Menos administração; RLS e storage incluídos; preço aceitável com clientes a pagar |
| Sessões próprias | Só Supabase Auth | 2FA, perfis e auditoria com regras específicas; menos dependência |
| Numeração no servidor | Numeração no terminal | Evita buracos e duplicados fiscais |
| Particionamento mensal | Tabela única | Relatórios e retenção sem varrer o histórico |
