/**
 * Smoke test das operações de retaguarda: produto → entrada de stock → caixa →
 * venda → fecho → utilizadores e permissões.
 */
import crypto from 'node:crypto';

const BASE = process.env.APP_URL ?? 'http://localhost:3000';
const cookies = new Map();
let failures = 0;
const stamp = Date.now().toString(36).toUpperCase();

function check(name, condition, detail = '') {
  if (condition) console.log(`  ok   ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function storeCookies(response) {
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const [pair] = line.split(';');
    const index = pair.indexOf('=');
    if (index === -1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) cookies.delete(name);
    else cookies.set(name, value);
  }
}

async function call(path, init = {}) {
  const headers = new Headers(init.headers);
  if (cookies.size > 0) {
    headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '));
  }
  if (init.body) headers.set('content-type', 'application/json');

  const response = await fetch(`${BASE}${path}`, {
    ...init,
    headers,
    redirect: 'manual',
  });
  storeCookies(response);
  return response;
}

async function login(email, password) {
  const response = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
  return { status: response.status, body: await response.json() };
}

async function main() {
  console.log(`Smoke de operações contra ${BASE}`);

  console.log('\n[1] Administrador');
  const admin = await login('admin@demo.gw', 'Demo!Admin2026');
  check('login do administrador', admin.status === 200, JSON.stringify(admin.body));

  console.log('\n[2] Produto');
  const sku = `TEST-${stamp}`;
  const productResponse = await call('/api/products', {
    method: 'POST',
    body: JSON.stringify({
      name: `Produto de teste ${stamp}`,
      sku,
      barcode: `9${stamp}`.slice(0, 13),
      salePrice: 500,
      purchasePrice: 300,
      minStock: 2,
      unit: 'cx',
    }),
  });
  const productBody = await productResponse.json();
  check('produto criado', productResponse.status === 201, JSON.stringify(productBody));
  const productId = productBody.product?.id;

  const duplicate = await call('/api/products', {
    method: 'POST',
    body: JSON.stringify({ name: 'Duplicado', sku, salePrice: 100 }),
  });
  check('SKU duplicado recusado', duplicate.status === 409, `status ${duplicate.status}`);

  console.log('\n[3] Entrada de stock');
  const receipt = await call('/api/stock/receipts', {
    method: 'POST',
    body: JSON.stringify({
      productId,
      batchNumber: `LOTE-${stamp}`,
      expiryDate: '2028-12-31',
      quantity: 10,
      costPrice: 300,
    }),
  });
  const receiptBody = await receipt.json();
  check('entrada registada', receipt.status === 201, JSON.stringify(receiptBody));
  check('stock do lote = 10', Number(receiptBody.batch?.quantityAvailable) === 10);

  const search = await (
    await call(`/api/products?q=${encodeURIComponent(sku)}`)
  ).json();
  check('stock do produto = 10', Number(search.items?.[0]?.stock) === 10, JSON.stringify(search.items?.[0]));

  console.log('\n[4] Caixa');
  // O seed deixa uma caixa aberta; fecha-a para o teste ser determinístico.
  await call('/api/cash/close', {
    method: 'POST',
    body: JSON.stringify({ counted: { cash: 0, orange_money: 0, teletaku: 0, psi_cedeao: 0, card: 0, bank_transfer: 0 }, notes: 'Fecho automático antes do teste' }),
  });

  const open = await call('/api/cash/open', { method: 'POST' });
  const openBody = await open.json();
  check('caixa aberta', open.status === 201, JSON.stringify(openBody));

  const openAgain = await call('/api/cash/open', { method: 'POST' });
  check('não abre duas caixas', openAgain.status === 409, `status ${openAgain.status}`);

  const sale = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId, quantity: 2 }],
      payments: [{ method: 'cash', amount: 1000 }],
      localId: crypto.randomUUID(),
    }),
  });
  const saleBody = await sale.json();
  check('venda de 1000 XOF', sale.status === 201 && Number(saleBody.sale?.total) === 1000, JSON.stringify(saleBody));

  const cashPage = await call('/dashboard/caixa');
  const cashHtml = (await cashPage.text()).replace(/<!-- -->/g, '');
  check('página da caixa abre', cashPage.status === 200);
  check('caixa mostra o total do turno', /1\s?000/.test(cashHtml));

  const close = await call('/api/cash/close', {
    method: 'POST',
    body: JSON.stringify({ counted: { cash: 1000 }, notes: 'Fecho de teste' }),
  });
  const closeBody = await close.json();
  check('caixa fechada', close.status === 200, JSON.stringify(closeBody));
  check('sem diferença', Number(closeBody.totalDifference) === 0, JSON.stringify(closeBody));

  const closeAgain = await call('/api/cash/close', {
    method: 'POST',
    body: JSON.stringify({ counted: { cash: 0 } }),
  });
  check('segundo fecho recusado', closeAgain.status === 409, `status ${closeAgain.status}`);

  console.log('\n[5] Utilizadores');
  const email = `teste.${stamp.toLowerCase()}@demo.gw`;
  // Gestão de utilizadores exige sempre a palavra-passe atual do admin.
  const semSenha = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Sem Senha',
      email: `semsenha.${stamp.toLowerCase()}@demo.gw`,
      role: 'technician',
      password: 'Demo!Teste2026',
    }),
  });
  check('criar utilizador sem palavra-passe atual é recusado', semSenha.status === 401, `status ${semSenha.status}`);

  const userResponse = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: `Técnico Teste ${stamp}`,
      email,
      role: 'technician',
      password: 'Demo!Teste2026',
      currentPassword: 'Demo!Admin2026',
      mfaEnforced: false,
    }),
  });
  const userBody = await userResponse.json();
  check('utilizador criado', userResponse.status === 201, JSON.stringify(userBody));
  const userId = userBody.user?.id;

  const weak = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Fraco',
      email: `fraco.${stamp.toLowerCase()}@demo.gw`,
      role: 'technician',
      password: '123456',
      currentPassword: 'Demo!Admin2026',
    }),
  });
  check('palavra-passe fraca recusada', weak.status === 400, `status ${weak.status}`);

  const usersPage = await call('/dashboard/utilizadores');
  const usersHtml = (await usersPage.text()).replace(/<!-- -->/g, '');
  check('página de utilizadores abre', usersPage.status === 200);
  check('lista mostra o novo utilizador', usersHtml.includes(email));

  console.log('\n[5b] Cadastros e configurações');
  const customerResponse = await call('/api/customers', {
    method: 'POST',
    body: JSON.stringify({
      name: `Cliente Teste ${stamp}`,
      phone: '+245 955 000 000',
    }),
  });
  const customerBody = await customerResponse.json();
  check('cliente criado', customerResponse.status === 201, JSON.stringify(customerBody));

  const customerSearch = await (
    await call(`/api/customers?q=${encodeURIComponent(stamp)}`)
  ).json();
  check(
    'cliente aparece na pesquisa',
    customerSearch.items?.some((item) => item.id === customerBody.customer?.id),
  );

  const supplierResponse = await call('/api/suppliers', {
    method: 'POST',
    body: JSON.stringify({
      name: `Fornecedor Teste ${stamp}`,
      nif: '123456789',
      phone: '+245 955 111 111',
    }),
  });
  const supplierBody = await supplierResponse.json();
  check('fornecedor criado', supplierResponse.status === 201);
  const supplierId = supplierBody.supplier?.id;

  const supplierDuplicate = await call('/api/suppliers', {
    method: 'POST',
    body: JSON.stringify({ name: `Fornecedor Teste ${stamp}` }),
  });
  check('fornecedor duplicado recusado', supplierDuplicate.status === 409);

  const settingsResponse = await call('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({
      name: 'Farmácia Demo',
      invoiceFooter: 'Obrigado pela preferência.',
      primaryColor: '#0B6E4F',
      locale: 'pt',
    }),
  });
  check('configurações guardadas', settingsResponse.status === 200);

  const badColor = await call('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ name: 'Farmácia Demo', primaryColor: 'verde' }),
  });
  check('cor inválida recusada', badColor.status === 400, `status ${badColor.status}`);

  for (const [path, label] of [
    ['/dashboard/clientes', 'clientes'],
    ['/dashboard/fornecedores', 'fornecedores'],
    ['/dashboard/configuracoes', 'configurações'],
    ['/dashboard/auditoria', 'auditoria'],
    ['/dashboard/perfil', 'perfil'],
  ]) {
    const page = await call(path);
    check(`página de ${label} abre`, page.status === 200, `status ${page.status}`);
  }

  console.log('\n[5c] Exportações');
  for (const [kind, header] of [
    ['vendas', 'Série'],
    ['stock', 'Validade'],
    ['caixa', 'Diferença total'],
  ]) {
    const response = await call(`/api/exports/${kind}`);
    const text = await response.text();
    check(
      `exportação de ${kind}`,
      response.status === 200 &&
        /text\/csv/.test(response.headers.get('content-type') ?? '') &&
        text.includes(header),
      `status ${response.status}`,
    );
  }

  console.log('\n[5d] Compras');
  const purchase = await call('/api/purchases', {
    method: 'POST',
    body: JSON.stringify({
      supplierId,
      notes: 'Encomenda de teste',
      items: [
        {
          productId,
          quantity: 5,
          unitCost: 300,
          batchNumber: `OC-${stamp}`,
          expiryDate: '2029-06-30',
        },
      ],
    }),
  });
  const purchaseBody = await purchase.json();
  check('encomenda criada', purchase.status === 201, JSON.stringify(purchaseBody));
  check('total da encomenda = 1500', Number(purchaseBody.order?.total) === 1500);
  const orderId = purchaseBody.order?.id;

  const purchasePage = await call(`/dashboard/compras/${orderId}`);
  check('página da encomenda abre', purchasePage.status === 200);

  const receive = await call(`/api/purchases/${orderId}/receive`, {
    method: 'POST',
    body: JSON.stringify({
      lines: [{ productId, receivedQuantity: 5 }],
      finalReceipt: true,
    }),
  });
  const receiveBody = await receive.json();
  check('encomenda recebida', receive.status === 200, JSON.stringify(receiveBody));

  const afterStock = await (
    await call(`/api/products?q=${encodeURIComponent(sku)}`)
  ).json();
  check(
    'stock sobe para 13 (10 − 2 + 5)',
    Number(afterStock.items?.[0]?.stock) === 13,
    JSON.stringify(afterStock.items?.[0]),
  );

  const receiveAgain = await call(`/api/purchases/${orderId}/receive`, {
    method: 'POST',
    body: JSON.stringify({
      lines: [{ productId, receivedQuantity: 5 }],
      finalReceipt: true,
    }),
  });
  check('não recebe duas vezes', receiveAgain.status === 409, `status ${receiveAgain.status}`);

  const toCancel = await call('/api/purchases', {
    method: 'POST',
    body: JSON.stringify({
      supplierId,
      items: [{ productId, quantity: 1, unitCost: 100 }],
    }),
  });
  const cancelId = (await toCancel.json()).order?.id;
  const cancel = await call(`/api/purchases/${cancelId}/cancel`, {
    method: 'POST',
  });
  check('encomenda anulada', cancel.status === 200, `status ${cancel.status}`);

  const receiveCancelled = await call(`/api/purchases/${cancelId}/receive`, {
    method: 'POST',
  });
  check('não recebe encomenda anulada', receiveCancelled.status === 409, `status ${receiveCancelled.status}`);

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  console.log('\n[6] Permissões');
  const tech = await login(email, 'Demo!Teste2026');
  check('novo utilizador entra', tech.status === 200, JSON.stringify(tech.body));
  // Senha definida pelo admin obriga a troca no primeiro acesso (42).
  check(
    'troca de senha inicial obrigatória',
    tech.body?.mustChangePassword === true,
    JSON.stringify(tech.body),
  );
  const changed = await call('/api/auth/password', {
    method: 'POST',
    body: JSON.stringify({
      currentPassword: 'Demo!Teste2026',
      newPassword: 'Demo!Teste2027',
    }),
  });
  check('utilizador troca a senha inicial', changed.status === 200, `status ${changed.status}`);
  cookies.clear();
  const techAgain = await login(email, 'Demo!Teste2027');
  check('novo utilizador entra com a senha própria', techAgain.status === 200, JSON.stringify(techAgain.body));

  const techProduct = await call('/api/products', {
    method: 'POST',
    body: JSON.stringify({ name: 'X', sku: `X-${stamp}`, salePrice: 1 }),
  });
  check('técnico não cria produtos', techProduct.status === 403, `status ${techProduct.status}`);

  const techCash = await call('/api/cash/open', { method: 'POST' });
  check('técnico abre caixa', techCash.status === 201, `status ${techCash.status}`);

  const techClose = await call('/api/cash/close', {
    method: 'POST',
    body: JSON.stringify({ counted: { cash: 0 } }),
  });
  check('técnico fecha caixa', techClose.status === 200, `status ${techClose.status}`);

  const techCustomers = await (await call('/api/customers?limit=5')).json();
  check(
    'lista de clientes do técnico minimizada (sem dívida/notas/limite)',
    (techCustomers.items ?? []).every(
      (item) =>
        !('balance' in item) && !('notes' in item) && !('credit_limit' in item),
    ),
    JSON.stringify(techCustomers.items?.[0]),
  );

  const techVoid = await call('/api/sales/00000000-0000-0000-0000-000000000000/void', {
    method: 'POST',
    body: JSON.stringify({ reason: 'Tentativa sem permissão' }),
  });
  check('técnico não anula vendas', techVoid.status !== 200, `status ${techVoid.status}`);

  const techDashboard = await call('/dashboard');
  const techHtml = (await techDashboard.text()).replace(/<!-- -->/g, '');
  check('painel do vendedor abre', techDashboard.status === 200);
  check('painel do vendedor mostra o turno', techHtml.includes('As minhas últimas vendas'));

  const techUsersPage = await call('/dashboard/utilizadores');
  check('vendedor não entra em utilizadores', techUsersPage.status === 307, `status ${techUsersPage.status}`);

  const techUsers = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'YY',
      email: `y.${stamp.toLowerCase()}@demo.gw`,
      role: 'technician',
      password: 'Demo!Teste2026',
    }),
  });
  check('técnico não cria utilizadores', techUsers.status === 403, `status ${techUsers.status}`);

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  console.log('\n[7] Limpeza');
  await login('admin@demo.gw', 'Demo!Admin2026');
  const deactivateSemSenha = await call(`/api/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive: false }),
  });
  check('desativar sem palavra-passe atual é recusado', deactivateSemSenha.status === 401, `status ${deactivateSemSenha.status}`);

  const deactivate = await call(`/api/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive: false, currentPassword: 'Demo!Admin2026' }),
  });
  check('conta de teste desativada', deactivate.status === 200, `status ${deactivate.status}`);

  const deactivatedLogin = await login(email, 'Demo!Teste2027');
  check('conta desativada não entra', deactivatedLogin.status === 403, `status ${deactivatedLogin.status}`);

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  console.log('\n[8] Consola de suporte');
  const support = await login('suporte@saasfar.gw', 'Demo!Suporte2026');
  check('login do suporte', support.status === 200, JSON.stringify(support.body));

  const supportPage = await call('/dashboard/suporte');
  const supportHtml = (await supportPage.text()).replace(/<!-- -->/g, '');
  check('consola de suporte abre', supportPage.status === 200);
  check('consola lista a farmácia demo', supportHtml.includes('Farmácia Demo'));

  const tenantId = '11111111-1111-1111-1111-111111111111';
  const grant = await call('/api/support/access', {
    method: 'POST',
    body: JSON.stringify({
      tenantId,
      reason: 'Teste automático de acesso de suporte',
      minutes: 15,
    }),
  });
  const grantBody = await grant.json();
  check('acesso de suporte registado', grant.status === 201, JSON.stringify(grantBody));

  const badReason = await call('/api/support/access', {
    method: 'POST',
    body: JSON.stringify({ tenantId, reason: 'x', minutes: 15 }),
  });
  check('motivo curto recusado', badReason.status === 400, `status ${badReason.status}`);

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  const pharmacist = await login('farmaceutico@demo.gw', 'Demo!Farmacia2026');
  check('login do farmacêutico', pharmacist.status === 200);

  const forbidden = await call('/api/support/access', {
    method: 'POST',
    body: JSON.stringify({
      tenantId,
      reason: 'Tentativa sem permissão',
      minutes: 15,
    }),
  });
  check('farmácia não usa consola de suporte', forbidden.status === 403, `status ${forbidden.status}`);

  const supportAsTenant = await call('/dashboard/suporte');
  check('página de suporte redireciona farmácia', supportAsTenant.status === 307, `status ${supportAsTenant.status}`);

  await call('/api/auth/logout', { method: 'POST' });

  console.log(
    failures === 0
      ? '\nTodos os testes de operações passaram.'
      : `\n${failures} teste(s) falharam.`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
