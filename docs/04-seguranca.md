# 04 — Segurança

Documento operacional. Cada controlo indica **onde** está implementado e **como**
se verifica. Controlos marcados 🔴 são bloqueantes para o lançamento.

## 1. Objetivos e âmbito

- **Confidencialidade** dos dados de vendas e clientes.
- **Integridade** do stock, das faturas e dos fechos de caixa.
- **Disponibilidade** do POS, mesmo sem internet.

Âmbito: aplicação web/PWA, base de dados PostgreSQL (local e Supabase),
storage de ficheiros, backups, computadores das farmácias e acessos de suporte.

Fora de âmbito: receitas médicas (não são recolhidas) e dados de cartão
(nunca guardados em forma completa).

## 2. Isolamento entre farmácias 🔴

| Controlo | Implementação |
|---|---|
| RLS ativa em todas as tabelas de tenant | `db/03-rls.sql` |
| Contexto por transação | `SET LOCAL app.tenant_id` / `app.user_id` |
| `tenant_id` nunca vem do cliente | Resolvido da sessão no servidor |
| Testes de isolamento | E2E tenta ler/escrever com outro `tenant_id` e deve falhar |
| Papel de serviço restrito | Login `saasfar_service` least-privilege (herda `app_service`, BYPASSRLS próprio, nunca superutilizador — `db/10-plataforma.sql`); arranque verifica os dois pools e falha fechado |
| Chaves Supabase | `service_role` **nunca** no browser; só no servidor |

Verificação manual:

```sql
-- com app.tenant_id do tenant A, deve devolver 0
SELECT count(*) FROM products WHERE tenant_id = '<tenant-B>';
```

## 3. Autenticação e contas 🔴

- Hash **Argon2id** (`m=64MB, t=3, p=1`); bcrypt como alternativa documentada.
- Política de palavra-passe: mínimo 12 caracteres, verificação contra listas de
  palavras-passe comprometidas (k-anonymity da API HIBP) quando houver internet.
- Bloqueio progressivo: 5 falhas → 1 min, 10 → 15 min, 20 → conta bloqueada até
  intervenção do admin.
- Mensagens de erro genéricas ("credenciais inválidas") — sem enumeração.
- Sessões: cookie `HttpOnly`, `Secure`, `SameSite=Lax`, token aleatório de 256
  bits guardado em hash; expiração absoluta 12 h, inatividade 30 min.
- Desativar utilizador → revoga todas as sessões.
- **2FA (TOTP)** obrigatório para `pharmacy_admin`, com segredo cifrado em
  repouso (AES-256-GCM, chave em variável de ambiente).
- Ações sensíveis exigem `mfa_verified = true` na sessão: alterar NIF/nome legal,
  remover administrador, publicar/exportar dados em massa, fechar caixa com
  divergência acima do limite.

## 4. Autorização

| Perfil | Escrita | Ações sensíveis |
|---|---|---|
| `pharmacy_admin` | Tudo no seu tenant | 2FA obrigatório |
| `manager` | Stock, compras, vendas, caixa | Anulação e validação de pagamento |
| `pharmacist` | Vendas, stock | Sem alteração de preços |
| `technician` | Vendas | Sem anulação, sem relatórios financeiros |
| `support_operator` | Nada por omissão | Só com concessão temporária |

- Verificação **no servidor** por ação, não só esconder botões na UI.
- Princípio do menor privilégio; nenhuma conta partilhada.
- Suporte: acesso temporário, autorizado pela farmácia, com prazo e auditoria.

## 5. Proteção de dados

- **HTTPS obrigatório**; HSTS `max-age=31536000; includeSubDomains`.
- TLS em trânsito; cifragem em repouso do Supabase (verificar na documentação do
  fornecedor).
- Dados de cliente mínimos: nome, contacto opcional, data de nascimento opcional.
- Uploads: validação por magic bytes, limite 2 MB, remoção de EXIF,
  redimensionamento, nome gerado pelo sistema, sem execução de código.
- Backups cifrados antes de sair do servidor.
- Dados sensíveis em logs: **nunca** registar palavras-passe, tokens, segredos
  TOTP ou números de cartão.

## 6. Proteção contra ataques comuns

| Ataque | Controlo |
|---|---|
| Injeção SQL | Consultas parametrizadas; nunca concatenar input; RLS como segunda barreira |
| XSS | Escapar saída; CSP sem `unsafe-inline`; evitar `innerHTML` com dados externos |
| CSRF | Server Actions com verificação de origem + `SameSite=Lax`; tokens em formulários clássicos |
| Força bruta | Rate limit por IP + e-mail em `/login`, `/mfa/verify` e recuperação |
| Enumeração de utilizadores | Respostas e tempos constantes |
| Clickjacking | `X-Frame-Options: DENY` / `frame-ancestors 'none'` |
| MIME sniffing | `X-Content-Type-Options: nosniff` |
| Vazamento de referrer | `Referrer-Policy: strict-origin-when-cross-origin` |
| Dependências vulneráveis | `npm audit --audit-level=high` + typecheck + testes em CI (`.github/workflows/security.yml`, também semanal); remover pacotes sem manutenção |
| Rotas admin previsíveis | Autorização real no servidor em cada pedido (esconder rota **não** é proteção); defesa em profundidade: `X-Robots-Tag: noindex` em `/dashboard/*`, `/login`, `/mfa`, `/api/*` (`next.config.ts`) e `robots.txt` a bloquear essas áreas |
| SSRF | Sem fetch de URLs fornecidas pelo utilizador |

Cabeçalhos mínimos:

```
Content-Security-Policy: default-src 'self'; img-src 'self' data: https://<storage>;
  style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://<api>;
  frame-ancestors 'none'; base-uri 'self'; form-action 'self'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(self), microphone=(), geolocation=()
```

## 7. Segredos e configuração

- Segredos em variáveis de ambiente / gestor de segredos. **Nunca** no código.
- `.env*` no `.gitignore`; `.env.example` só com nomes e valores falsos.
- Verificação de segredos antes de cada push (ex.: `gitleaks`).
- Rotação de chaves: imediata em caso de suspeita; periódica (6–12 meses).
  Procedimento completo (incl. segredo que esteve no histórico Git = rodar
  no deployment, sem reescrever histórico) em `07-rotacao-e-deployment.md`.
- Seed demo (`db/04-seed.sql`) só em desenvolvimento local e só com
  confirmação explícita (`psql -v seed_demo=confirmo`); produção nunca o
  corre e remover demo/teste é passo antes de vender (doc 07 §4).
- Ambientes separados: desenvolvimento, testes e produção. Dados reais só em
  produção.
- Chaves distintas por ambiente; a chave de serviço de produção nunca é usada em
  desenvolvimento.

## 8. Auditoria e monitorização

- `audit_log` imutável (ver `03-modelo-de-dados.md`); nem a app nem o
  papel de serviço podem UPDATE/DELETE (`db/03-rls.sql`, `db/10-plataforma.sql`).
- Escrita (`src/lib/audit.ts`), por ordem de preferência:
  1. `insertAudit(client, …)` **dentro da transação da operação** — ou
     comete tudo, ou nada. Já usado em suporte (pedido/decisão) e
     configurações da farmácia.
  2. `writeAuditOrThrow(…)` para caminhos pós-commit críticos sem
     transação disponível: falha de auditoria lança e a operação não
     conclui (ex.: não entregar exportação sem rasto).
  3. `writeAudit(…)` devolve `boolean` para leituras/eventos não críticos.
- Falha de escrita **nunca é silenciosa**: log estruturado
  `audit_write_failed` (sem payload nem mensagem da BD, só código do
  erro) + contador `auditFailureCount()` para monitorização.
- **Adoção pendente noutras áreas** (mecanismo entregue na 2.ª ronda;
  chamadas pós-commit que hoje ignoram o retorno de `writeAudit` e devem
  migrar para 1 ou 2): `src/lib/{auth,cash,credit,customers,products,
  purchases,sales,stock,suppliers,users,mfa-guard}.ts` e rotas
  `src/app/api/auth/**`. Exportações já recusam entregar sem auditoria.
- Alertas:
  - ≥ 10 logins falhados para o mesmo e-mail em 10 min;
  - login de admin fora do horário habitual da farmácia;
  - anulações em série (≥ 3 em 30 min pelo mesmo utilizador);
  - exportação acima de um limite configurado;
  - alteração de permissões ou de dados fiscais;
  - acesso de suporte iniciado ou expirado;
  - divergência de caixa acima do limite;
  - falha de backup ou de sincronização há mais de 24 h.
- Revisão mensal dos registos pelo admin da farmácia; trimestral pelo fornecedor.

## 9. Dados de pagamento

- Nunca guardar número completo de cartão, CVV ou PIN.
- Cartão: apenas `approval_code` e `card_type`.
- Orange Money / Teletaku / PSI: apenas referência da transação.
- Sem credenciais das contas dos clientes no sistema.
- Fecho de caixa imutável, com hash de assinatura e utilizador responsável.

## 10. Modo offline

- IndexedDB no POS: dados de trabalho apenas; sem segredos de autenticação de
  longa duração.
- `local_id` único por operação → idempotência no servidor.
- Verificação de integridade dos lotes de sincronização (checksum + schema).
- Conflitos registados e revistos, nunca descartados em silêncio.
- Opcional por farmácia: bloquear o POS após N dias sem sincronização.

## 11. Backups e recuperação

Ver `05-operacoes-e-backups.md`. Resumo: diário, cifrado, 3 versões + cópia
semanal, cópia externa ao Supabase, teste de restauro mensal.

## 12. Segurança física e dos equipamentos

- Bloqueio automático de ecrã; disco cifrado (BitLocker/LUKS) nos PCs das
  farmácias.
- Conta de SO separada para o POS, sem privilégios de administrador.
- Atualizações de SO e navegador em dia.
- Antivírus ativo; restrição de USB não autorizado.
- Terminal de cartão separado do computador de gestão.

## 13. Pessoas e processos

- Formação básica: phishing, partilha de palavras-passe, falsos "suportes".
- Cada pessoa tem a sua conta.
- Desativação imediata à saída de um colaborador.
- O suporte nunca pede palavras-passe nem códigos 2FA.
- Contrato/DPA com cada farmácia: responsabilidades, acesso e saída do serviço.

## 14. Resposta a incidentes

1. **Conter** — bloquear contas, revogar sessões e chaves afetadas.
2. **Avaliar** — que dados, desde quando, que farmácias.
3. **Preservar** — exportar `audit_log` e logs antes de qualquer alteração.
4. **Notificar** — farmácias afetadas e, se aplicável, autoridades.
5. **Recuperar** — restaurar de backup limpo e reforçar controlos.
6. **Rever** — causa raiz, ações tomadas, atualização deste documento.

Responsáveis e contactos de emergência devem estar definidos **antes** do
primeiro incidente.

## 15. Conformidade

- Guiné-Bissau: sem lei geral de proteção de dados nem regulador à data.
  Aplicam-se a Lei de Base das TIC (Lei n.º 5/2010) e as garantias
  constitucionais de privacidade.
- Confirmar com advogado local: obrigações de notificação, contratos e
  transferência de dados para fora do país.
- Manter política de privacidade pública e acessível às farmácias clientes.

> Este documento não substitui aconselhamento jurídico.

## 16. Checklist de lançamento

- [ ] RLS ativa e testada em todas as tabelas de tenant
- [ ] Teste automatizado de isolamento entre dois tenants
- [ ] 2FA funcional e obrigatório para admin
- [ ] Rate limit ativo em login, 2FA e recuperação
- [ ] Cabeçalhos de segurança verificados (securityheaders.com ≥ A)
- [ ] CI de segurança verde (`npm audit --audit-level=high` + testes)
- [ ] Segredos fora do repositório; segredo do histórico rodado (doc 07)
- [ ] Seed nunca corrido em produção; demo/teste removidos (doc 07 §4)
- [ ] Backups a correr e **restauro testado**
- [ ] Alertas configurados e a chegar a alguém
- [ ] Política de privacidade e DPA publicados
- [ ] Runbook de incidentes com responsáveis nomeados
