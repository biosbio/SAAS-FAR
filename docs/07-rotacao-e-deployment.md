# 07 — Rotação de segredos e checklist de deployment

Procedimento para pôr o SAAS-FAR em produção e para rodar segredos.
**Sem valores aqui**: cada segredo é gerado no deployment e vive só no
gestor de segredos / `.env` do servidor (permissões 600), nunca no
repositório, em tickets ou em logs.

## 1. Segredo que esteve no histórico Git = comprometido

Houve um segredo no histórico do repositório (checklist item 2). Regra:

- Tratar esse valor como **público para sempre**, mesmo que o histórico
  venha a ser limpo depois: limpar histórico não "desvaza" nada.
- A correção é **rodar** (trocar) tudo o que esse segredo protegia, no
  deployment, antes de vender. Não reescrever o histórico sem decisão do
  dono (partiria clones/forks e não substitui a rotação).

## 2. O que rodar, onde

| Segredo | Onde se troca | Efeito / cuidado |
|---|---|---|
| Senha do dono/superutilizador da BD (`saasfar`/`postgres`) | `ALTER ROLE ... PASSWORD` como superutilizador; atualizar só ferramentas de migração/manutenção | A app nunca usa este login; se alguma URL da app o usar, corrigir primeiro (ver §3) |
| Senha do login de serviço (`saasfar_service`, `DATABASE_URL`) | `ALTER ROLE saasfar_service PASSWORD :'service_password'` (db/README.md) + `.env` do servidor + reiniciar a app | Janela curta: sessões/login falham entre a troca e o reinício |
| Senha do login da app (`saasfar_app`, `DATABASE_URL_APP`) | `db/00-login-app.sql` com `-v app_password=...` gerada + `.env` + reiniciar | Idem |
| `APP_SECRET` | `.env` do servidor + reiniciar | Invalida o que foi assinado com o anterior; planear como manutenção curta |
| `TOTP_ENCRYPTION_KEY` | **Não trocar a seco**: pôr a nova em `TOTP_ENCRYPTION_KEY` e a antiga em `TOTP_ENCRYPTION_KEY_PREVIOUS`, reiniciar, deixar os segredos 2FA serem re-cifrados no uso, e só remover a anterior quando já nenhum registo a usar | Trocar sem a anterior tranca todos os utilizadores com 2FA |
| Chaves do fornecedor (Supabase `service_role`/anon, storage, restic) | Painel do fornecedor + `.env`/gestor de segredos | `service_role` nunca vai para o browser; rodar se alguma vez esteve em sítio partilhado |
| Contas demo/teste do seed | Remover/desativar na BD de produção (ver §4) | Senhas conhecidas: em produção são contas de ataque prontas |
| Sessões e acessos de suporte | Revogar todas as sessões e grants pendentes/aprovados após qualquer rotação por suspeita ou restauro (docs/05 §2.4) | Obriga a novo login/2FA e novos pedidos de suporte |

Depois de rodar: confirmar login + 2FA, uma venda de teste num tenant de
teste, escrita de auditoria, e que os logs não mostram segredos.

## 3. Logins da base de dados em produção

1. Aplicar o esquema/migrações como dono, **sem seed** (produção nunca
   corre `db/04-seed.sql`; ele recusa sem `-v seed_demo=confirmo` e com
   dados reais, mas a regra é nem tentar).
2. `db/10-plataforma.sql` provisiona `saasfar_service` (herda
   `app_service`, BYPASSRLS próprio, nunca superutilizador) e endurece
   os restantes papéis. Definir as senhas dos dois logins geradas neste
   deployment (db/README.md).
3. `.env` do servidor: `DATABASE_URL` = `saasfar_service`,
   `DATABASE_URL_APP` = `saasfar_app`, ambas com `?sslmode=verify-full`
   fora de localhost. A app recusa arrancar em produção se o serviço for
   superutilizador/tiver poderes a mais ou se a app ignorar a RLS.
4. Validar as constraints de suporte depois de limpar legados, se existirem:
   `ALTER TABLE support_access VALIDATE CONSTRAINT support_access_approved_by_pharmacy_chk;`
   (e a `support_access_window_max_chk`).

## 4. Remover demo/teste antes de vender

Passo obrigatório, com aprovação do dono, na base que vai para clientes:

1. Confirmar que não há tenant demo nem contas `@demo.gw`/suporte demo
   ativas; desativar/apagar e revogar sessões dessas contas.
2. Confirmar que planos/produtos/clientes de demonstração não estão na
   base de produção (se o seed alguma vez correu lá, tratar as senhas
   demo como comprometidas e rodar o §2 inteiro).
3. Criar a **primeira conta de suporte** (a do dono) com
   `scripts/criar-conta-suporte.mjs`: sem seed não há nenhuma conta para
   entrar na consola e criar farmácias. O script recusa correr se já
   existir conta de suporte, gera uma senha temporária mostrada uma
   única vez e a conta nasce com troca de senha + MFA obrigatórios.
   A ligação de administração vai só por variável de ambiente
   (`DATABASE_URL_ADMIN`; no Supabase, ligação direta/session pooler
   como `postgres`, utilizador `postgres.<project-ref>` no pooler
   partilhado) — nunca por argumento nem no repositório.
4. Entrar com essa conta, trocar a senha, ativar o MFA e criar a
   primeira farmácia real pelo onboarding da consola de suporte.

## 5. Checklist curta de lançamento (plataforma)

- [ ] Segredos do §2 rodados neste deployment; nenhum valor do repositório
- [ ] `DATABASE_URL`/`DATABASE_URL_APP` least-privilege (§3), TLS verificado
- [ ] Seed nunca corrido em produção; demo/teste removidos (§4)
- [ ] Primeira conta de suporte criada pelo script de arranque (§4),
      senha trocada e MFA ativo; farmácias criadas só pelo onboarding
- [ ] HTTPS real + `TRUST_PROXY` só atrás de proxy de confiança
- [ ] Backups a correr e **restauro testado** (docs/05), com pós-restauro
- [ ] CI de segurança verde (`.github/workflows/security.yml`:
      `npm audit --audit-level=high` + typecheck + testes)
- [ ] Logs/alertas a chegar a alguém, incluindo `audit_write_failed`
      (falha de auditoria nunca é silenciosa: log estruturado + contador)
