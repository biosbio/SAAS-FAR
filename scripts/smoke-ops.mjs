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
    body: JSON.stringify({ counted: {}, notes: 'Fecho automático antes do teste' }),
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
  const userResponse = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: `Técnico Teste ${stamp}`,
      email,
      role: 'technician',
      password: 'Demo!Teste2026',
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
    }),
  });
  check('palavra-passe fraca recusada', weak.status === 400, `status ${weak.status}`);

  const usersPage = await call('/dashboard/utilizadores');
  const usersHtml = (await usersPage.text()).replace(/<!-- -->/g, '');
  check('página de utilizadores abre', usersPage.status === 200);
  check('lista mostra o novo utilizador', usersHtml.includes(email));

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  console.log('\n[6] Permissões');
  const tech = await login(email, 'Demo!Teste2026');
  check('novo utilizador entra', tech.status === 200, JSON.stringify(tech.body));

  const techProduct = await call('/api/products', {
    method: 'POST',
    body: JSON.stringify({ name: 'X', sku: `X-${stamp}`, salePrice: 1 }),
  });
  check('técnico não cria produtos', techProduct.status === 403, `status ${techProduct.status}`);

  const techCash = await call('/api/cash/open', { method: 'POST' });
  check('técnico não abre caixa', techCash.status === 403, `status ${techCash.status}`);

  const techUsers = await call('/api/users', {
    method: 'POST',
    body: JSON.stringify({
      fullName: 'Y',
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
  const deactivate = await call(`/api/users/${userId}`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive: false }),
  });
  check('conta de teste desativada', deactivate.status === 200, `status ${deactivate.status}`);

  const deactivatedLogin = await login(email, 'Demo!Teste2026');
  check('conta desativada não entra', deactivatedLogin.status === 403, `status ${deactivatedLogin.status}`);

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
