# db — Base de dados

Esquema PostgreSQL do SAAS-FAR. Aplicado em quatro passos, por esta ordem:

| Ficheiro | Conteúdo |
|---|---|
| `01-schema.sql` | Extensões, papéis, tipos, tabelas, índices e gatilhos |
| `02-partitions.sql` | Função de partições mensais + partições iniciais + DEFAULT |
| `03-rls.sql` | Row Level Security e privilégios |
| `04-seed.sql` | Dados de demonstração (**só desenvolvimento**) |
| `05-test-rls.sql` | Testes automáticos de isolamento e imutabilidade |
| `00-login-app.sql` | Provisiona o login da aplicação com senha gerada (variável psql) |
| `06-correcoes-criticas.sql` | Migração p/ bases já criadas (limite de fiado, motivo do desconto) |
| `07-seguranca.sql` | Migração p/ bases já criadas (lockout do MFA) |
| `08-auditoria.sql` | Migração da auditoria 2026-12-19 (MFA replay, caixa ligada, referências únicas, suporte com aprovação) |
| `09-segunda-ronda.sql` | 2.ª ronda: pagamento digital de dívida por validar, lançamentos compensatórios de fiado, contagem cega |
| `10-plataforma.sql` | 2.ª ronda: login de serviço least-privilege (`saasfar_service`), aprovação de suporte travada na BD, auditoria imutável p/ o serviço |
| `11-rejeitar-pagamento-digital.sql` | Rejeitar digital por validar com motivo: dívida fica, venda com cliente vira fiado, sem cliente valor por cobrar/perda |
| `12-receita-opcional.sql` | Receita opcional: venda nunca bloqueada por falta de receita; regista apresentada/foto/não apresentada |
| `13-onboarding.sql` | Onboarding pelo suporte: planos base garantidos, limite de utilizadores por farmácia |
| `14-identidade-visual.sql` | Identidade visual: paleta escolhida pela farmácia (NULL = padrão SAAS-FAR) e logo guardado na BD |

## Aplicar

```powershell
# Sobe o Postgres, recria a base de dados e aplica tudo
.\db\apply.ps1

# Sem dados de demonstração
.\db\apply.ps1 -SkipSeed
```

O script **destrói** a base de dados local antes de a recriar. Nunca apontar
para produção.

Manualmente, dentro do contentor:

```bash
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/01-schema.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/02-partitions.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/03-rls.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/06-correcoes-criticas.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/07-seguranca.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/08-auditoria.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/09-segunda-ronda.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/10-plataforma.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/11-rejeitar-pagamento-digital.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/12-receita-opcional.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/13-onboarding.sql
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/14-identidade-visual.sql
# Seed demo: SÓ desenvolvimento local e SÓ com confirmação explícita.
# Sem `-v seed_demo=confirmo` o ficheiro recusa correr (mesmo em BD vazia),
# e recusa também se já houver farmácia/utilizador real.
# Produção NUNCA corre o seed; remover demo/teste antes de vender (docs/07).
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -v seed_demo=confirmo -f /db/04-seed.sql
```

## Papéis e ligações

| Papel | Uso | RLS |
|---|---|---|
| `saasfar` | Dono das tabelas, migrações e manutenção (**fora da app**) | Ignora (superuser) |
| `saasfar_app` | **Aplicação** (`DATABASE_URL_APP`) | Sujeito a RLS |
| `saasfar_service` | **Serviço** (`DATABASE_URL`): login, sessões, suporte, jobs | `BYPASSRLS` próprio, nunca superuser |
| `app_user` | Grupo de privilégios da aplicação (sem LOGIN) | Sujeito a RLS |
| `app_service` | Grupo de privilégios do serviço (sem LOGIN) | `BYPASSRLS` |

Em PostgreSQL o atributo `BYPASSRLS` **não é herdado** por membership:
`saasfar_service` herda os privilégios de `app_service` **e** tem o
atributo próprio (provisionado por `10-plataforma.sql`, sem palavra-passe
no repositório). A app verifica os dois logins no arranque
(`src/lib/db.ts`): papel da app que ignore a RLS bloqueia sempre; serviço
superutilizador/com poderes a mais bloqueia em produção (aviso em dev).

```
# aplicação (DATABASE_URL_APP)
postgresql://saasfar_app:<senha gerada no provisionamento>@localhost:5433/saasfar

# serviço (DATABASE_URL)
postgresql://saasfar_service:<senha gerada no provisionamento>@localhost:5433/saasfar

# migrações/manutenção (nunca na app)
postgresql://saasfar:<POSTGRES_PASSWORD do .env>@localhost:5433/saasfar
```

Definir/rodar a senha do serviço por deployment (gerada, só no `.env` do
servidor; o mesmo padrão de `00-login-app.sql` para a app):

```bash
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 \
  -v service_password='<senha gerada neste deployment>' \
  -c "ALTER ROLE saasfar_service PASSWORD :'service_password';"
```

> Se a aplicação se ligar como `saasfar`, **a RLS é ignorada**. Em produção, a
> aplicação usa sempre um papel sem `BYPASSRLS` e o serviço nunca é o dono.

## Contexto de tenant

Antes de qualquer consulta, dentro da transação:

```sql
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';
SET LOCAL app.user_id   = '22222222-2222-2222-2222-222222222201';
```

Sem este contexto, as consultas devolvem zero linhas (fecho por omissão).

## Testar o isolamento

Os testes automáticos correm no fim de `apply.ps1` e podem ser executados
isoladamente:

```powershell
docker compose exec -T db psql -U saasfar_app -d saasfar -v ON_ERROR_STOP=1 -f /db/05-test-rls.sql
```

Verificações manuais:

```sql
-- ligar como saasfar_app
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';
SELECT count(*) FROM products;              -- > 0
SELECT count(*) FROM tenants;               -- 1

SET LOCAL app.tenant_id = '99999999-9999-9999-9999-999999999999';
SELECT count(*) FROM products;              -- 0
SELECT count(*) FROM tenants;               -- 0
```

Tentar escrever com outro `tenant_id` deve falhar com violação de política:

```sql
SET LOCAL app.tenant_id = '11111111-1111-1111-1111-111111111111';
INSERT INTO products (tenant_id, sku, name)
VALUES ('99999999-9999-9999-9999-999999999999', 'X', 'Teste');
-- ERROR: new row violates row-level security policy for table "products"
```

## Partições

As partições são criadas para o mês anterior + 26 meses. Para estender:

```sql
SELECT app.ensure_monthly_partitions('sales'::regclass, (now() + interval '24 months')::date, 3);
```

Repetir para `sale_items`, `payments`, `stock_movements` e `audit_log`.

**Partição DEFAULT:** existe uma por tabela como rede de segurança. Se
receber linhas (ex.: relógio do servidor errado), criar a partição correta
falha. Procedimento:

1. Criar a partição pretendida.
2. Mover as linhas do DEFAULT para lá (INSERT ... SELECT + DELETE).
3. Só depois a partição pode ser anexada — na prática, criar a partição
   primeiro e corrigir os dados com `UPDATE` de `created_at`.

O job mensal deve manter o DEFAULT **vazio**.

## Dados de demonstração

> Só desenvolvimento local, só com `-v seed_demo=confirmo` (ver acima).
> Produção nunca corre o seed e remover estas contas/dados é passo
> obrigatório antes de vender — procedimento em `docs/07-rotacao-e-deployment.md`.

| E-mail | Palavra-passe | Perfil |
|---|---|---|
| `admin@demo.gw` | `Demo!Admin2026` | Admin da farmácia |
| `gerente@demo.gw` | `Demo!Gerente2026` | Gerente |
| `farmaceutico@demo.gw` | `Demo!Farmacia2026` | Farmacêutico |
| `tecnico@demo.gw` | `Demo!Tecnico2026` | Técnico |
| `suporte@saasfar.gw` | `Demo!Suporte2026` | Suporte interno |

Tenant: `farmacia-demo` (`11111111-1111-1111-1111-111111111111`).

## Convenções

- Identificadores `uuid` gerados com `gen_random_uuid()`.
- Dinheiro em `numeric(14,2)`; quantidades em `numeric(14,3)`.
- Datas sempre `timestamptz`, em UTC; o fuso é só de apresentação.
- Vendas, itens, pagamentos, movimentos e auditoria são **imutáveis**
  (gatilhos + sem políticas de UPDATE/DELETE).
- Numeração de documentos só pelo servidor (`app.next_document_number`).
