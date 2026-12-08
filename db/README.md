# db — Base de dados

Esquema PostgreSQL do SAAS-FAR. Aplicado em quatro passos, por esta ordem:

| Ficheiro | Conteúdo |
|---|---|
| `01-schema.sql` | Extensões, papéis, tipos, tabelas, índices e gatilhos |
| `02-partitions.sql` | Função de partições mensais + partições iniciais + DEFAULT |
| `03-rls.sql` | Row Level Security e privilégios |
| `04-seed.sql` | Dados de demonstração (**só desenvolvimento**) |
| `05-test-rls.sql` | Testes automáticos de isolamento e imutabilidade |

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
psql -U saasfar -d saasfar -v ON_ERROR_STOP=1 -f /db/04-seed.sql
```

## Papéis e ligações

| Papel | Uso | RLS |
|---|---|---|
| `saasfar` | Dono das tabelas, migrações e manutenção | Ignora (superuser) |
| `saasfar_app` | **Aplicação** | Sujeito a RLS |
| `app_user` | Grupo de privilégios da aplicação | Sujeito a RLS |
| `app_service` | Jobs internos (backups, partições, login) | `BYPASSRLS` |

```
# aplicação (usar esta)
postgresql://saasfar_app:saasfar_app_dev@localhost:5433/saasfar

# migrações/manutenção
postgresql://saasfar:saasfar_dev@localhost:5433/saasfar
```

> Se a aplicação se ligar como `saasfar`, **a RLS é ignorada**. Em produção, a
> aplicação usa sempre um papel sem `BYPASSRLS`.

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
