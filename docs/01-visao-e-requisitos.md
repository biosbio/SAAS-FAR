# 01 — Visão e Requisitos

## 1. Visão geral

SAAS-FAR é um sistema de gestão para farmácias em modelo **SaaS multi-tenant**,
desenvolvido para o mercado da Guiné-Bissau. Cada farmácia (tenant) tem o seu
espaço isolado de dados, a sua identidade visual e os seus utilizadores, mas
todas partilham a mesma aplicação e a mesma infraestrutura.

**Problema que resolve**

- Farmácias sem sistema integrado: stock controlado em cadernos ou folhas de
  cálculo, sem alertas de validade, sem histórico de vendas fiável.
- Ligações à internet instáveis: o ponto de venda não pode parar.
- Vários meios de pagamento manuais (dinheiro, Orange Money, Teletaku, PSI da
  CEDEAO, cartão numa máquina física) sem reconciliação.

**Objetivos**

1. Gerir vendas, stock, lotes e clientes de forma simples e segura.
2. Funcionar sem internet e sincronizar quando houver ligação.
3. Ser vendido a várias farmácias, com personalização por cliente.
4. Isolar os dados de cada farmácia de forma verificável (RLS na base de dados).

**Metas iniciais**

| Métrica | Alvo |
|---|---|
| Farmácias no 1.º ano | ≥ 3 |
| Unidades vendidas por farmácia/ano | ~1 000 000 |
| Linhas de venda por farmácia/ano | 350 000 – 500 000 |
| Tempo de resposta do POS | < 1 s em condições normais |
| Disponibilidade desejada | 99,5% mensal |

## 2. Princípios de privacidade

- **Não são guardadas receitas médicas nem dados clínicos.**
- Dados de cliente recolhidos: nome, contacto (opcional) e data de nascimento
  (opcional). Nada mais.
- Minimização: cada ecrã pede apenas o que a operação exige.
- Direito de correção e de apagamento: o cliente da farmácia pode pedir, e o
  pedido fica registado. O apagamento é uma **anonimização** (nome substituído,
  contactos removidos), preservando os totais fiscais das vendas.
- Os dados pertencem à farmácia; o fornecedor do SaaS é subcontratante.

## 3. Perfis e permissões

| Perfil | Pode | Não pode |
|---|---|---|
| **Admin da farmácia** (`pharmacy_admin`) | Configurar a farmácia, gerir utilizadores, ver todos os relatórios, alterar identidade visual | Ver dados de outra farmácia |
| **Gerente** (`manager`) | Stock, compras, relatórios, fecho de caixa, validar pagamentos pendentes, anular vendas com motivo | Gerir utilizadores, alterar configurações fiscais |
| **Farmacêutico** (`pharmacist`) | Vendas, consulta de stock e clientes, dispensar medicamentos | Alterar preços ou configurações |
| **Técnico** (`technician`) | Registar vendas, consultar stock | Ver relatórios financeiros, alterar preços, anular vendas, fechar caixa |
| **Suporte interno** (`support_operator`) | Diagnóstico com acesso temporário, autorizado pela farmácia e registado | Acesso permanente ou sem registo |

Regras transversais:

- **2FA (TOTP) obrigatório** para o Admin da farmácia. Recomendado para o
  Gerente. Ações sensíveis (alterar NIF, remover administrador) exigem 2FA
  verificado na sessão.
- Contas individuais. Nunca contas partilhadas.
- Desativação imediata de conta quando alguém sai da farmácia.
- O suporte nunca pede palavras-passe nem códigos 2FA.

## 4. Requisitos funcionais

### 4.1 Stock e inventário

- **Obrigatório** registar produtos com código interno (SKU), código de barras,
  nome, categoria, unidade, preço de compra, preço de venda, taxa e stock mínimo.
- **Obrigatório** controlar stock **por lote**, com número de lote e data de
  validade.
- **Obrigatório** alertas configuráveis de validade (por omissão 90 dias antes)
  e de stock abaixo do mínimo.
- **Obrigatório** registar entradas, saídas, devoluções, perdas e ajustes com
  motivo e utilizador — sem apagar movimentos.
- **Obrigatório** impedir venda de produto sem stock ou com lote expirado.
- **Desejável** inventário físico com contagem e comparação com o sistema.

### 4.2 Vendas (POS)

- **Obrigatório** venda com um ou mais produtos, descontos autorizados e um ou
  mais meios de pagamento (pagamento misto).
- **Obrigatório** emissão de fatura/talão com NIF da farmácia, numeração
  sequencial por série e ano, data, itens, totais e identificação do cliente.
- **Obrigatório** modo offline com sincronização posterior, sem duplicar vendas.
- **Obrigatório** anulação com motivo, utilizador e registo de auditoria; a
  venda original **nunca é apagada**.
- **Desejável** leitura de código de barras (leitor USB ou câmara).

### 4.3 Clientes

- **Obrigatório** cadastro mínimo: nome, contacto (telefone ou email, opcional),
  data de nascimento (opcional).
- **Obrigatório** pedido de correção/apagamento com resposta registada.
- **Desejável** histórico de compras e pontos de fidelização.

### 4.4 Fornecedores e compras

- **Obrigatório** cadastro de fornecedores, encomendas, receção de mercadoria e
  registo do preço de compra por lote.
- **Desejável** comparação de preços entre fornecedores.

### 4.5 Relatórios

- **Obrigatório** vendas por dia/semana/mês, produtos mais vendidos, stock
  parado, produtos a expirar e margens.
- **Obrigatório** exportação em Excel e PDF.
- **Obrigatório** fecho de caixa diário por meio de pagamento, com valor esperado
  pelo sistema vs. valor real contado.
- **Desejável** relatórios agendados por email.

### 4.6 Gestão de farmácias e subscrição (lado fornecedor)

- **Obrigatório** criação de nova farmácia com configuração inicial guiada.
- **Obrigatório** planos com limites (utilizadores, terminais, funcionalidades).
- **Obrigatório** suspensão por falta de pagamento **sem apagar dados**
  (bloqueia escrita, permite leitura e exportação).
- **Desejável** faturação automática da subscrição.

## 5. Personalização por farmácia

| Elemento | Onde aparece | Requisito |
|---|---|---|
| Logótipo | Cabeçalho, faturas, talões, relatórios | Obrigatório (upload, pré-visualização, substituição) |
| Nome comercial e NIF | Faturas, talões, relatórios | Obrigatório |
| Fotografia da farmácia | Página inicial / login | Obrigatório |
| Cores principais | Interface | Desejável |
| Fotografia de produto | Catálogo e POS | Desejável |
| Rodapé da fatura | Faturas e talões | Obrigatório |

Regras técnicas dos ficheiros:

- Formatos: PNG, JPG e SVG para logótipos; PNG e JPG para fotografias.
- Máximo **2 MB** por ficheiro (configurável pelo fornecedor).
- Validar o **tipo real** do ficheiro, não só a extensão.
- **Remover metadados EXIF** (podem conter localização).
- Redimensionar e gerar versões otimizadas para ecrã e impressão.
- Armazenamento isolado por farmácia, sem caminhos que permitam acesso cruzado.
- **Histórico de versões**: guardar as últimas versões para permitir reverter.
- **Faturas emitidas não mudam**: cada venda guarda o ID/versão do logótipo e o
  texto de rodapé usados no momento da emissão.

## 6. Faturação e fiscalidade

- O sistema emite faturas com NIF, numeração sequencial, data, itens, totais e
  identificação do cliente.
- **Não calcula nem entrega impostos ao Estado.** Taxas e impostos são
  responsabilidade do proprietário da farmácia.
- **Pendente:** confirmar com a DGCI ou um contabilista guineense os requisitos
  formais (conteúdo obrigatório, séries, comunicação/certificação). Se houver
  certificação de software, o módulo de faturação muda de âmbito.

## 7. Pagamentos

Registo manual, **sem integração por API**:

| Método | O que o operador regista |
|---|---|
| Dinheiro (`cash`) | Valor recebido e troco |
| Orange Money (`orange_money`) | Referência/ID da transação (obrigatória) |
| Teletaku (`teletaku`) | Referência da transação (obrigatória) |
| PSI da CEDEAO (`psi_cedeao`) | Referência da transação (obrigatória) |
| Cartão, máquina física (`card`) | Código de aprovação e tipo de cartão — nunca o número completo |
| Transferência (`bank_transfer`) | Referência do comprovativo |

- Sem referência, a venda fica **pagamento pendente** e o gerente/admin valida.
- Pagamento misto: o valor é distribuído por linha de pagamento.
- Fecho de caixa por método, comparando esperado vs. contado.
- Estornos exigem motivo, utilizador e auditoria.

## 8. Requisitos não funcionais

### Segurança

- Isolamento total entre farmácias, verificado **na base de dados** (RLS).
- HTTPS obrigatório, HSTS ativo.
- Palavras-passe com **Argon2id** (bcrypt aceitável como alternativa),
  bloqueio após tentativas falhadas e sessões com expiração.
- 2FA obrigatório para administradores.
- Registo de auditoria **imutável** para vendas, preços, stock, configurações e
  acessos.
- Backups cifrados.

### Disponibilidade e desempenho

- POS offline com sincronização automática.
- Backups diários automáticos, retenção mínima de 30 dias, teste de restauro
  mensal. (Requisito de produto; a política operacional inicial usa 3 versões
  diárias + cópia semanal — ver `05-operacoes-e-backups.md`.)
- Resposta do POS < 1 s em condições normais.
- SLA desejável de 99,5%/mês e monitorização com alertas.

### Usabilidade

- Interface funcional em tablet e computador, com letra legível.
- Português como idioma principal; inglês e francês como opção.
- Atalhos de teclado no POS (desejável).

## 9. Conformidade e privacidade

- Recolher apenas os dados necessários para venda e faturação.
- Política de privacidade escrita e acessível às farmácias clientes.
- Acordo de serviço/tratamento de dados com cada farmácia (responsabilidades,
  acesso e saída do serviço).
- Procedimento de exportação e apagamento de dados em caso de cancelamento,
  com prazo definido.
- Confirmar com um advogado guineense os requisitos fiscais e as obrigações
  legais. Na Guiné-Bissau não existe, à data, lei geral de proteção de dados nem
  regulador; aplicam-se a Lei de Base das TIC (Lei n.º 5/2010) e as garantias
  constitucionais de privacidade. A Lei n.º 9/2018 é referida como sem aplicação
  prática — confirmar.

## 10. Integrações

- **Desejável:** TPA com registo automático da transação.
- **Desejável:** leitores de código de barras e impressoras térmicas.
- **Desejável:** exportação para contabilidade.
- **Fase posterior:** integração com fornecedores para encomendas automáticas.

## 11. Questões em aberto

1. Requisitos formais de faturação e certificação (DGCI / contabilista).
2. Formato exato dos comprovativos e extratos do Teletaku e do PSI da CEDEAO.
3. Energia e internet nas farmácias-piloto (dimensiona o modo offline).
4. Região do Supabase com melhor latência a partir de Bissau.
5. Forma de pagamento internacional dos serviços na nuvem a partir da
   Guiné-Bissau.
