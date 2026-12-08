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
| Esqueleto da aplicação (Next.js + Supabase) | ⏳ pendente |

**Fase atual:** 1 — Fundação concluída. Próximo: esqueleto da aplicação.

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
| Stack da app | Next.js + TypeScript + Tailwind + Supabase (a implementar) |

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
└─ db/                    ← esquema PostgreSQL
   ├─ README.md
   ├─ 01-schema.sql
   ├─ 02-partitions.sql
   ├─ 03-rls.sql
   ├─ 04-seed.sql
   ├─ 05-test-rls.sql
   └─ apply.ps1
```

---

## Como levantar a base de dados local

```powershell
# 1. Copiar variáveis de ambiente
Copy-Item .env.example .env

# 2. Subir o Postgres
docker compose up -d db

# 3. Criar esquema, partições, RLS, dados de demonstração e correr os testes
.\db\apply.ps1
```

Ligação: `postgresql://saasfar:saasfar_dev@localhost:5433/saasfar`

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
