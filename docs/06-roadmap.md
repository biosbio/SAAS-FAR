# 06 — Roadmap

Ordem de trabalho definida com o utilizador: **documentação → esquema SQL →
validação → esqueleto da aplicação**, depois os módulos por ordem de valor para
a farmácia.

## Fase 0 — Fundação (concluída)

- [x] Repositório git, README como painel de progresso, `.gitignore`
- [x] Documentação: visão/requisitos, arquitetura, modelo de dados, segurança,
      operações/backups, roadmap
- [ ] Esquema SQL (`db/`)
- [ ] Validação num Postgres real

**Critério de saída:** `db/apply.ps1` cria a base de dados completa sem erros e
os testes de RLS provam o isolamento entre dois tenants.

## Fase 1 — Esqueleto da aplicação

- [ ] Monorepo Next.js + TypeScript + Tailwind
- [ ] Cliente de base de dados com `SET LOCAL app.tenant_id` por transação
- [ ] Login/logout com sessão e cookie seguro
- [ ] 2FA (TOTP) para `pharmacy_admin`
- [ ] Layout base: cabeçalho com logótipo do tenant, navegação por perfil
- [ ] Página de saúde (`/api/health`) e verificação de ligação à BD
- [ ] CI: lint, typecheck, testes, `pnpm audit`

**Critério de saída:** um utilizador de demonstração entra, vê o logótipo da sua
farmácia e não consegue ver dados de outra.

## Fase 2 — Núcleo de vendas (vertical slice)

- [ ] Catálogo: produtos, categorias, preços
- [ ] Lotes: entrada de stock, validade, alertas
- [ ] POS: pesquisa por nome/código de barras, carrinho, descontos
- [ ] Pagamentos mistos com referência obrigatória
- [ ] Numeração fiscal no servidor + fatura imprimível
- [ ] Anulação com motivo e auditoria
- [ ] Fecho de caixa por terminal

**Critério de saída:** uma venda completa ponta a ponta, com fatura correta,
stock atualizado e registo de auditoria.

## Fase 3 — Offline-first

- [ ] PWA com service worker e IndexedDB
- [ ] Outbox de vendas e sincronização em lotes
- [ ] Idempotência (`sale_sync_keys`) e estados em `sync_batches`
- [ ] Resolução de conflitos com registo
- [ ] Reimpressão com número fiscal definitivo

**Critério de saída:** desligar a internet, emitir 20 vendas, religar e
sincronizar sem duplicados nem perdas.

## Fase 4 — Gesto e relatórios

- [ ] Clientes (com anonimização a pedido)
- [ ] Fornecedores e encomendas
- [ ] Relatórios: vendas por período, mais vendidos, stock parado, a expirar,
      margens
- [ ] Exportação Excel/PDF
- [ ] Tabelas agregadas diárias/mensais

## Fase 5 — Administração e identidade visual

- [ ] Configuração da farmácia (nome, NIF, morada, rodapé)
- [ ] Upload de logótipo/fotos com versões e reversão
- [ ] Gestão de utilizadores e permissões
- [ ] Painel do fornecedor: criar farmácia, planos, suspender/reativar
- [ ] Auditoria consultável com filtros

## Fase 6 — Produção

- [ ] Migração para Supabase (esquema, RLS, dados)
- [ ] Backups com restic + teste de restauro
- [ ] Monitorização e alertas
- [ ] Domínio, HTTPS, cabeçalhos de segurança
- [ ] Política de privacidade, DPA e contrato
- [ ] Checklist de `04-seguranca.md` §16 completo

## Fase 7 — Evolução

- [ ] Inglês e francês na interface
- [ ] Impressora térmica e leitor USB
- [ ] Relatórios agendados por email
- [ ] Exportação para contabilidade
- [ ] Integração com fornecedores (fase posterior)

## Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| Requisitos fiscais desconhecidos | Retrabalho no módulo de faturação | Confirmar com DGCI/contabilista antes da Fase 2 |
| Internet instável nas farmácias | POS inutilizável | Fase 3 offline-first é prioritária |
| Energia instável | Perda de dados no terminal | UPS, IndexedDB durável, sincronização frequente |
| Equipa pequena (1 pessoa) | Atrasos e sobrecarga | Fases pequenas, vertical slices, sem over-engineering |
| Pagamento internacional dos serviços | Bloqueio operacional | Resolver antes da Fase 6 |
| Isolamento entre tenants | Incidente grave | RLS + testes automáticos desde a Fase 0 |
| Dados reais em desenvolvimento | Fuga de dados | Seeds fictícios; anonimização obrigatória |

## Definition of Done (por funcionalidade)

1. Regra de negócio implementada no servidor (não só na UI).
2. Permissão verificada por perfil e por tenant.
3. Ação sensível registada em `audit_log`.
4. Teste unitário da regra + teste E2E do fluxo.
5. Estados de erro e de carregamento tratados.
6. Documentação/README atualizados.
