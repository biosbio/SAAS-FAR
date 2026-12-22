# SAAS-FAR — SaaS de Gestão de Farmácias

Sistema de gestão para farmácias em modelo **SaaS multi-tenant**, pensado para a
Guiné-Bissau: vendas (POS) offline-first, stock por lote e validade, clientes,
fornecedores, fecho de caixa, relatórios e identidade visual própria por farmácia.

> Este README é o **painel de progresso** do projeto. É atualizado a cada passo
> concluído. O histórico fica na secção [Registo de progresso](#registo-de-progresso).

---

## Estado atual

| Item | Estado |
|---|---|
| Repositório base (git, README, .gitignore) | ✅ concluído |
| Documentação (`docs/`) | ✅ concluído |
| Esquema SQL + RLS (`db/`) | ✅ concluído |
| Validação do esquema num Postgres real | ✅ concluído |
| Testes de isolamento e imutabilidade | ✅ concluído (9/9) |
| Esqueleto da aplicação (Next.js 16 + React 19 + Tailwind 4) | ✅ concluído |
| Autenticação (bcrypt, sessões, 2FA TOTP) | ✅ concluído |
| Painel inicial com KPIs do tenant | ✅ concluído |
| Testes unitários + smoke HTTP | ✅ concluído (89 unitários; smokes 23+36+62) |
| Núcleo de vendas (POS, catálogo, stock, relatórios) | ✅ concluído |
| Entradas de stock, caixa e utilizadores | ✅ concluído |
| Clientes, fornecedores e configuração da farmácia | ✅ concluído |
| Auditoria, perfil, exportações e consola de suporte | ✅ concluído |
| POS offline (catálogo/clientes em cache, fila ligada ao criador) | ✅ concluído |
| Fatura imprimível com dados da farmácia | ✅ concluído |
| Compras a fornecedores (encomenda → receção) | ✅ concluído |
| Perfis distintos: vendedor vs administrador | ✅ concluído |
| Registo de receitas médicas (médico + licença + data) | ✅ concluído |
| Correções críticas anti-fraude/segurança (2026-12-19) | ✅ concluído |
| Auditoria de segurança completa + correções (2026-12-19) | ✅ aplicado localmente, por reauditar |

**Fase atual:** 2 — Operação diária completa, com as regras anti-fraude
fechadas no servidor (lote expirado não vende, desconto e preço só do
administrador, fiado com limite autorizado, contagem cega do caixa,
receção com quantidade contada, suporte só com aprovação da farmácia).
Próximo: reauditar as correções, criação de farmácias/onboarding e
logo/fotos por farmácia. Dados demo/teste continuam presentes e serão
removidos antes de vender.

---

## Como arrancar a aplicação

```powershell
# 1. Base de dados (uma vez)
docker compose up -d db
.\db\apply.ps1

# 2. Segredos locais
Copy-Item .env.example .env.local   # e preencher APP_SECRET/TOTP_ENCRYPTION_KEY
node -e "const c=require('crypto');console.log(c.randomBytes(32).toString('base64url'), c.randomBytes(32).toString('base64'))"

# 3. Dependências e servidor
npm install
npm run dev
```

Abrir <http://localhost:3000>. A conta de demonstração do seed é só para
desenvolvimento local — nunca usar em produção nem mostrar no ecrã de login.

| Comando | Efeito |
|---|---|
| `npm run dev` | Servidor de desenvolvimento |
| `npm run build` | Build de produção |
| `npm run typecheck` | Verificação de tipos |
| `npm test` | Testes unitários (vitest) |
| `npm run smoke` | Teste HTTP ponta a ponta (servidor ligado) |
| `npm run smoke:sales` | Teste HTTP do fluxo de vendas e stock |
| `npm run smoke:ops` | Teste HTTP de stock, caixa, utilizadores, cadastros, exportações e suporte |
| `npm run db:apply` | Recria a base local e corre os testes de RLS |

Notas de segurança da plataforma:

- `npm run dev` escuta só em `127.0.0.1` (as contas demo do seed têm
  palavras-passe conhecidas; nunca expor o dev server à rede).
- Dois logins de BD distintos e obrigatórios: `DATABASE_URL` = serviço
  least-privilege `saasfar_service` (herda os privilégios de
  `app_service` e tem BYPASSRLS próprio — o atributo não é herdado;
  **nunca** superutilizador/dono); `DATABASE_URL_APP` = aplicação
  `saasfar_app`, que herda apenas `app_user` (sujeita a RLS). A app
  recusa arrancar se o papel da aplicação ignorar a RLS, se os dois
  pools partilharem o utilizador e, em produção, se o serviço não for
  least-privilege.
- O seed demo (`db/04-seed.sql`, contas com senhas conhecidas) recusa
  correr sem confirmação explícita (`psql -v seed_demo=confirmo`), mesmo
  em base vazia, e recusa se já houver dados reais. Só o fluxo local
  `db/apply.ps1` passa a confirmação; produção nunca corre o seed e
  remover demo/teste é passo antes de vender (`docs/07`).
- Rotas admin/suporte são previsíveis por desenho: a proteção é a
  autorização no servidor, não esconder a rota. Como defesa em
  profundidade há `X-Robots-Tag: noindex` + `robots.txt` a bloquear
  `/dashboard/`, `/api/`, `/login` e `/mfa`.
- Scan de dependências em CI: `.github/workflows/security.yml`
  (`npm audit --audit-level=high` + typecheck + testes; semanal também).
- Fora de localhost, as duas URLs exigem TLS (`?sslmode=verify-full`).
- `TRUST_PROXY=1` só atrás de proxy de confiança que sobrescreva
  `X-Forwarded-For` (ex.: Vercel); caso contrário o cabeçalho é removido.
- Suporte interno não se auto-concede acesso: o pedido fica pendente até
  o administrador da farmácia aprovar em Configurações (janela temporária,
  revogável, auditada com o nome do operador).

---

## Decisões técnicas já fechadas

| Área | Decisão |
|---|---|
| Modelo | Multi-tenant, aplicação e base de dados partilhadas, isolamento por `tenant_id` |
| Base de dados | PostgreSQL (local em Docker, produção no Supabase) |
| Isolamento | **Row Level Security (RLS)** em todas as tabelas de tenant |
| Volume alvo | ~1 milhão de unidades/farmácia/ano; ≥3 farmácias no 1.º ano |
| Particionamento | Mensal em `sales`, `sale_items`, `payments`, `stock_movements`, `audit_log` |
| POS | Offline-first, sincronização em lotes com ID único por terminal (idempotente) |
| Pagamentos | Registo manual: dinheiro, Orange Money, Teletaku, PSI/CEDEAO, cartão (máquina) |
| Perfis | Admin da farmácia (2FA obrigatório), Gerente, Farmacêutico, Técnico, Suporte interno |
| Identidade visual | Logótipo/fotos por farmácia, com versão congelada em cada fatura emitida |
| Receitas médicas | **Não são guardadas** (só referência em papel, opcional) |
| Idiomas | Português (principal), Inglês e Francês |
| Backups | Diários, cifrados, retenção das 3 últimas versões (restic) + cópia externa |
| Stack da app | Next.js 16 (App Router) + TypeScript + Tailwind 4 + Postgres (`pg`) |

---

## Estrutura do repositório

```
SAAS-FAR/
├─ README.md              ← este painel
├─ docker-compose.yml     ← Postgres local de desenvolvimento
├─ .env.example
├─ docs/                  ← documentação do projeto
│  ├─ 01-visao-e-requisitos.md
│  ├─ 02-arquitetura.md
│  ├─ 03-modelo-de-dados.md
│  ├─ 04-seguranca.md
│  ├─ 05-operacoes-e-backups.md
│  └─ 06-roadmap.md
├─ db/                    ← esquema PostgreSQL
│  ├─ README.md
│  ├─ 01-schema.sql
│  ├─ 02-partitions.sql
│  ├─ 03-rls.sql
│  ├─ 04-seed.sql
│  ├─ 05-test-rls.sql
│  ├─ 06-correcoes-criticas.sql
│  └─ apply.ps1
├─ src/
│  ├─ proxy.ts            ← guarda de rotas (antigo middleware)
│  ├─ app/
│  │  ├─ login/           ← formulário de entrada
│  │  ├─ mfa/             ← verificação em dois passos
│  │  ├─ dashboard/       ← painel, POS, produtos, stock e relatórios
│  │  └─ api/             ← health, auth, mfa
│  └─ lib/                ← db (RLS), sessão, bcrypt, TOTP, RBAC, auditoria
├─ scripts/smoke.mjs      ← teste HTTP ponta a ponta
└─ tests/                 ← testes unitários (vitest)
```

---

## Registo de progresso

### 2026-12-08

- **Passo 1 — Repositório base.** `git init` (branch `main`), `README.md`,
  `.gitignore`, `.editorconfig`. Definida a stack alvo (Next.js + TypeScript +
  Supabase) e a ordem de trabalho: documentação → esquema SQL → validação →
  esqueleto da aplicação.
- **Passo 2 — Documentação.** `docs/01-visao-e-requisitos.md`,
  `docs/02-arquitetura.md`, `docs/03-modelo-de-dados.md`,
  `docs/04-seguranca.md`, `docs/05-operacoes-e-backups.md` e
  `docs/06-roadmap.md`. Documentação consolidada a partir da especificação
  original (`DOCUMENTAÇÃO.txt`).
- **Passo 3 — Esquema SQL.** `db/01-schema.sql` (extensões, papéis, tipos, 24
  tabelas, índices e gatilhos), `db/02-partitions.sql` (partições mensais +
  DEFAULT), `db/03-rls.sql` (isolamento por tenant) e `db/04-seed.sql`
  (farmácia de demonstração). Adicionados `docker-compose.yml`, `.env.example`
  e `db/apply.ps1`.
- **Passo 4 — Validação.** Postgres 17 em Docker levantado; esquema aplicado
  sem erros. `db/05-test-rls.sql` com 9 verificações: sem contexto → 0 linhas,
  isolamento entre tenants, INSERT cross-tenant bloqueado, auditoria imutável,
  venda não apagável e total imutável, anulação sem motivo bloqueada, pagamento
  digital sem referência bloqueado, stock coerente (48/79) e numeração
  sequencial. **9/9 passaram.**
- **Commit inicial** `0430ca3` — Fase 1 fechada (19 ficheiros, ~3 900 linhas).
  Repositório limpo, sem segredos (`.env` ignorado).
- **Passo 5 — Esqueleto da aplicação.** Next.js 16 (App Router) + React 19 +
  Tailwind 4 + TypeScript. Dependências instaladas com `npm` (o `pnpm` falhava
  com `ERR_PNPM_EIO`). Criados `src/lib/`: `env` (validação com zod), `db`
  (pool da app sujeito a RLS + pool de serviço; `withTenant()` usa
  `set_config(..., true)` para o contexto morrer no COMMIT), `session`
  (cookie opaco + hash SHA-256 na base), `password` (bcrypt), `totp` (RFC 6238
  sem dependências), `crypto` (AES-256-GCM para o segredo 2FA), `rbac`,
  `audit` e `format`.
- **Passo 6 — Autenticação e painel.** Rotas `/api/auth/login`, `/logout`,
  `/api/auth/mfa/{setup,enable,verify,status}` e `/api/health`. Páginas de
  login, verificação 2FA (com chave manual e `otpauth://`) e painel com KPIs
  do tenant (vendas do dia, produtos, lotes a expirar, stock baixo, vendas
  recentes). `src/proxy.ts` protege `/dashboard/*` (Next 16 renomeou
  `middleware` para `proxy`).
- **Passo 7 — Verificação.** `npm run typecheck` e `npm run build` sem erros.
  `npm test`: **19/19** testes unitários (vetores RFC 6238, política de
  palavras-passe, RBAC, formatação). `npm run smoke`: **21/21** verificações
  HTTP (health, login inválido, login, painel, acesso sem cookie, logout,
  fluxo 2FA completo com ativação, bloqueio antes do código e verificação, e
  rejeição de conta inexistente).
- **Nota de ambiente.** O projeto foi copiado de `E:` para `C:\PROJECT\SAAS-FAR`
  porque o SSD externo se desligou a meio de uma instalação; `E:` fica como
  cópia de segurança.
- **Passo 8 — Núcleo de vendas.** POS em `/dashboard/vendas/nova` (pesquisa por
  nome/SKU/código de barras, carrinho, desconto, meio de pagamento e referência
  para pagamentos digitais). Servidor atribui a numeração (`app.next_document_number`),
  aloca lotes por validade (FEFO), grava itens, pagamentos e movimentos de stock
  na mesma transação. Idempotência por `local_id` em `sale_sync_keys`. Recibo em
  `/dashboard/vendas/[id]` com anulação fundamentada (stock reposto, auditoria).
  Lista de vendas, catálogo com filtro de stock baixo, lotes por validade e
  relatórios (7 dias, top produtos, meios de pagamento). `npm run smoke:sales`:
  **28/28** verificações (venda, stock, idempotência, recibo, rejeições,
  anulação, permissões por papel).
- **Passo 9 — Retaguarda.** Criação de produtos (SKU/código de barras únicos),
  receção de lotes com validade e custo (entrada em `stock_movements`, stock
  atualizado por gatilho), caixa com abertura/fecho, conferência por meio de
  pagamento, diferença e assinatura SHA-256, e gestão de utilizadores (criar,
  desativar, repor palavra-passe, 2FA obrigatório). `npm run smoke:ops`:
  **23/23** verificações, incluindo permissões por papel (técnico não cria
  produtos, não abre caixa nem cria contas).
- **Passo 10 — Cadastros, auditoria e suporte.** Clientes com histórico de
  compras, fornecedores com validação de duplicados, configuração da farmácia
  (nome, NIF, endereço, cor, rodapé de fatura), consulta de auditoria imutável,
  alteração da própria palavra-passe (revoga todas as sessões) e consola de
  suporte com pedidos de acesso temporário registados. Exportações CSV de
  vendas, stock e caixa (com BOM para o Excel). Fatura imprimível com os dados
  da farmácia e rodapé configurável. POS com fila offline em `localStorage` e
  sincronização automática por `local_id`. `npm run smoke:ops`: **59/59**
  verificações (produto, stock, caixa, vendas, clientes, fornecedores,
  configurações, auditoria, perfil, exportações, compras, suporte e permissões).
- **Passo 11 — Vendedor e administrador.** Separação de acessos: o vendedor
  (`technician`) só vê o painel do turno (vendas próprias, estado da caixa),
  vende e abre/fecha a caixa; não vê stock, compras, relatórios, utilizadores,
  configurações nem auditoria. O administrador mantém acesso total na mesma
  interface. O farmacêutico passou a fechar caixa. Compras a fornecedores
  (`/dashboard/compras`): encomenda numerada no servidor, linhas com lote e
  validade, receção que dá entrada em stock e anulação. `npm run smoke:ops`:
  **59/59** verificações.
