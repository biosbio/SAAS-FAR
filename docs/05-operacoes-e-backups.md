# 05 — Operações, Backups e Suporte

## 1. Ambientes

| Ambiente | Base de dados | Uso | Dados |
|---|---|---|---|
| Desenvolvimento | Postgres local (Docker, porta 5433) | Programar | Fictícios (`db/04-seed.sql`) |
| Testes | Postgres efémero em CI | Testes automáticos | Fictícios |
| Produção | Supabase | Clientes reais | Reais |

Regras:

- Dados reais **nunca** são copiados para desenvolvimento sem anonimização.
- Chaves e URLs diferentes por ambiente.
- O esquema é aplicado por SQL versionado, nunca à mão em produção.

## 2. Backups

### 2.1 Política

| Camada | Frequência | Retenção | Onde |
|---|---|---|---|
| Base de dados (dump lógico) | Diária, 02:00 | 3 versões | Storage cifrado + cópia externa |
| Cópia semanal | Semanal | 8 semanas | Storage externo |
| Storage de ficheiros | Diária (incremental) | 3 versões | Storage externo |
| Configuração/infra | A cada alteração | Git | Repositório |

Manter só 3 versões diárias significa que um erro descoberto 10 dias depois já
não tem cópia anterior. Por isso existe a cópia semanal.

### 2.2 Com restic (recomendado)

```bash
# variáveis: RESTIC_REPOSITORY, RESTIC_PASSWORD (ficheiro com permissões 600)

pg_dump --format=custom --no-owner --no-privileges \
  "$DATABASE_URL" > /backup/saasfar-$(date +%F).dump

restic backup /backup/saasfar-$(date +%F).dump
restic forget --keep-last 3 --keep-weekly 8 --prune
restic check --read-data-subset=10%
```

- Repositório cifrado (AES-256) e **fora** do Supabase.
- A palavra-passe do repositório guardada num gestor de segredos, com cópia
  física selada.
- Alerta se o backup falhar ou se o último backup tiver mais de 26 h.

### 2.3 Teste de restauro (mensal)

1. Criar base de dados vazia `saasfar_restore_test`.
2. `restic restore latest --target /restore`
3. `pg_restore --clean --if-exists -d saasfar_restore_test /restore/...dump`
4. Correr verificações: contagem de vendas, soma de totais por mês, nº de
   tenants, integridade de `sale_sync_keys`.
5. Registar data, duração e resultado. Falha = incidente.

Um backup que nunca foi restaurado não prova que funciona.

### 2.4 Pós-restauro obrigatório (produção)

Restaurar um backup antigo ressuscita sessões revogadas, palavras-passe
antigas, contas desativadas e acessos de suporte entretanto revogados.
**Antes de reabrir o tráfego**, com a aplicação parada ou em manutenção:

1. Revogar **todas** as sessões:
   `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;`
2. Revogar acessos de suporte pendentes/aprovados:
   `UPDATE support_access SET status = 'revoked', revoked_at = now()
     WHERE status IN ('pending', 'approved');`
3. Reaplicar tudo o que mudou depois do backup: desativações de contas,
   resets de palavra-passe/2FA, suspensões/cancelamentos de farmácias e
   subscrições (conferir com o registo de incidentes/auditoria externa).
4. Forçar troca de palavra-passe às contas privilegiadas
   (administradores e suporte) e rodar segredos se o backup pôde ter
   sido exposto.
5. Só depois reabrir o tráfego e confirmar login + auditoria.

## 3. Monitorização e alertas

| Sinal | Limite | Ação |
|---|---|---|
| Erros 5xx | > 1% em 5 min | Avisar responsável |
| Latência POS | p95 > 1 s | Investigar BD/índices |
| Falha de backup | 1 ocorrência | Corrigir no mesmo dia |
| Sincronização parada | > 24 h por terminal | Contactar farmácia |
| Disco/BD | > 80% | Planear crescimento |
| Partição em falta | < 1 mês de antecedência | Criar partições |
| Login falhado em série | ≥ 10/10 min | Ver `04-seguranca.md` |

Ferramentas sugeridas: Sentry (erros), UptimeRobot/Better Stack (disponibilidade),
alertas do Supabase, e um canal de Telegram/WhatsApp para o responsável.

## 4. Deploy

1. CI: typecheck + testes + `npm audit --audit-level=high`
   (`.github/workflows/security.yml`). Segredos/demo: doc 07.
2. Migrações aplicadas em ambiente de teste, depois em produção (janela curta,
   com backup antes).
3. Deploy da aplicação (Vercel) com *preview* por pull request.
4. Verificação pós-deploy: login, abrir POS, criar venda de teste em tenant de
   demonstração, verificar logs.
5. Rollback: reverter deploy e, se necessário, restaurar backup —
   seguindo obrigatoriamente o pós-restauro da secção 2.4 antes de
   reabrir o tráfego.

## 5. Suspensão e cancelamento de farmácia

| Estado | Efeito |
|---|---|
| `trial` | Acesso completo com limite de tempo |
| `active` | Acesso completo |
| `suspended` (falta de pagamento) | **Escrita bloqueada**; leitura e exportação permitidas; dados intactos |
| `cancelled` | Exportação disponível durante 30 dias; depois apagamento |

Procedimento de saída:

1. Exportar dados em CSV/JSON + PDFs de faturas.
2. Confirmar receção pela farmácia.
3. Após o prazo, apagar dados operacionais e anonimizar o registo de auditoria
   mínimo exigido por lei.
4. Emitir comprovativo de eliminação.

## 6. Suporte

- Sem horário fixo: a farmácia contacta, e combina-se atendimento no mesmo dia
  ou agendado.
- Registo de pedido: farmácia, urgência, descrição, hora de contacto.
- Acesso remoto **só** com autorização da farmácia, temporário e registado em
  `support_access`.
- Nunca pedir palavras-passe nem códigos 2FA.
- Base de conhecimento com os problemas mais comuns (impressora, sincronização,
  lote expirado, fecho de caixa).

## 7. Manutenção periódica

| Periodicidade | Tarefa |
|---|---|
| Diária | Verificar backups e alertas |
| Semanal | Revisão de erros e de sincronizações pendentes |
| Mensal | Teste de restauro; criar partições futuras; revisão de acessos |
| Trimestral | Revisão de dependências; revisão de permissões; simulação de incidente |
| Anual | Revisão de política de segurança; rotação de chaves; revisão de contratos |

## 8. Runbook rápido

**POS não sincroniza**
1. Verificar internet e `sync_batches` do terminal.
2. Verificar erro do lote (`sync_batches.error`).
3. Reenviar do terminal; se duplicado, confirmar em `sale_sync_keys`.
4. Escalar se houver erro de esquema.

**Fatura com número errado**
1. Não editar a venda (é imutável).
2. Emitir nota de crédito/anulação com motivo.
3. Registar em auditoria e comunicar à farmácia.

**Farmácia sem acesso**
1. Confirmar estado da subscrição.
2. Confirmar `users.is_active` e bloqueio por tentativas.
3. Se necessário, o admin da farmácia repõe a palavra-passe de outro utilizador.

**Suspeita de acesso indevido**
1. Revogar sessões do utilizador.
2. Exportar auditoria do período.
3. Seguir `04-seguranca.md` §14.
