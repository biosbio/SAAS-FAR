/**
 * Smoke test do núcleo de vendas: catálogo → venda → stock → idempotência →
 * anulação → reposição de stock.
 */
import crypto from 'node:crypto';

const BASE = process.env.APP_URL ?? 'http://localhost:3000';
const cookies = new Map();
let failures = 0;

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

async function stockOf(productId) {
  const response = await call('/api/products?q=Paracetamol&limit=5');
  const data = await response.json();
  const product = data.items.find((item) => item.id === productId);
  return product ? Number(product.stock) : null;
}

async function main() {
  console.log(`Smoke de vendas contra ${BASE}`);

  console.log('\n[1] Entrar');
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'farmaceutico@demo.gw', password: 'Demo!Farmacia2026' }),
  });
  check('login do farmacêutico', login.status === 200);

  console.log('\n[2] Catálogo');
  const productsResponse = await call('/api/products?q=Paracetamol');
  const products = await productsResponse.json();
  check('pesquisa devolve resultados', productsResponse.status === 200 && products.items.length > 0);

  const product = products.items[0];
  const before = Number(product.stock);
  check('produto de teste tem stock', before >= 2, `stock ${before}`);

  console.log('\n[3] Criar venda');
  const localId = crypto.randomUUID();
  const saleResponse = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 2 }],
      payments: [{ method: 'cash', amount: 700 }],
      localId,
    }),
  });
  const saleBody = await saleResponse.json();
  check('venda criada (201)', saleResponse.status === 201, JSON.stringify(saleBody));
  check('número atribuído', typeof saleBody.sale?.number === 'string');
  check('total 700 XOF', Number(saleBody.sale?.total) === 700, saleBody.sale?.total);

  const afterSale = await stockOf(product.id);
  check('stock desceu 2 unidades', afterSale === before - 2, `${before} → ${afterSale}`);

  console.log('\n[4] Idempotência');
  const retry = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 2 }],
      payments: [{ method: 'cash', amount: 700 }],
      localId,
    }),
  });
  const retryBody = await retry.json();
  check('repetição devolve a mesma venda', retryBody.sale?.id === saleBody.sale.id);

  const afterRetry = await stockOf(product.id);
  check('repetição não mexe no stock', afterRetry === afterSale, `${afterSale} → ${afterRetry}`);

  console.log('\n[5] Recibo');
  const receipt = await call(`/dashboard/vendas/${saleBody.sale.id}`);
  const receiptHtml = (await receipt.text()).replace(/<!-- -->/g, '');
  check('recibo abre', receipt.status === 200);
  check('recibo mostra o número', receiptHtml.includes(`${saleBody.sale.series}/${saleBody.sale.number}`));

  console.log('\n[6] Pagamentos inválidos');
  const badTotal = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 1 }],
    }),
  });
  check('total errado é recusado', badTotal.status === 400, `status ${badTotal.status}`);

  const noReference = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1 }],
      payments: [{ method: 'orange_money', amount: 350 }],
    }),
  });
  check('pagamento digital sem referência é recusado', noReference.status === 400, `status ${noReference.status}`);

  const tooMuch = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1000 }],
      payments: [{ method: 'cash', amount: 350_000 }],
    }),
  });
  check('stock insuficiente é recusado', tooMuch.status === 409, `status ${tooMuch.status}`);

  console.log('\n[6b] Pagamentos mistos e troco');
  const mixed = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1 }],
      payments: [
        { method: 'cash', amount: 500 },
        { method: 'orange_money', amount: 200, reference: 'OM-TESTE-1' },
      ],
      change: 350,
      localId: crypto.randomUUID(),
    }),
  });
  const mixedBody = await mixed.json();
  check('venda mista aceite', mixed.status === 201, JSON.stringify(mixedBody));
  check('troco de 350 devolvido', Number(mixedBody.sale?.change) === 350, mixedBody.sale?.change);
  // Digital não é auto-confirmado pelo vendedor: fica por validar.
  check(
    'digital por validar (200)',
    Number(mixedBody.sale?.pendingValidation) === 200,
    JSON.stringify(mixedBody.sale),
  );

  const mixedReceipt = await call(`/dashboard/vendas/${mixedBody.sale?.id}`);
  const mixedHtml = (await mixedReceipt.text()).replace(/<!-- -->/g, '');
  check('recibo mostra o troco', mixedHtml.includes('Troco'));
  check('recibo mostra digital por validar', mixedHtml.includes('por validar'));

  await call(`/api/sales/${mixedBody.sale?.id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Limpeza do teste de pagamento misto' }),
  });

  const tooMuchChange = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1 }],
      payments: [{ method: 'orange_money', amount: 700, reference: 'OM-TESTE-2' }],
      change: 350,
    }),
  });
  check('troco fora do dinheiro é recusado', tooMuchChange.status === 400, `status ${tooMuchChange.status}`);

  console.log('\n[6c] Receita médica');
  const amox = await (await call('/api/products?q=Amoxicilina&limit=5')).json();
  const amoxProduct = amox.items?.find((item) => item.requires_prescription);
  check('produto sujeito a receita existe', Boolean(amoxProduct));

  const noPrescription = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: amoxProduct.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 1200 }],
    }),
  });
  check('venda sem receita é recusada', noPrescription.status === 400, `status ${noPrescription.status}`);

  const withPrescription = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: amoxProduct.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 1200 }],
      prescription: {
        doctorName: 'Dr. Teste Automático',
        doctorLicense: 'OMB-12345',
        issuedAt: '2026-11-20',
      },
      localId: crypto.randomUUID(),
    }),
  });
  const withPrescriptionBody = await withPrescription.json();
  check('venda com receita aceite', withPrescription.status === 201, JSON.stringify(withPrescriptionBody));

  const prescriptionReceipt = await call(`/dashboard/vendas/${withPrescriptionBody.sale?.id}`);
  const prescriptionHtml = (await prescriptionReceipt.text()).replace(/<!-- -->/g, '');
  check('recibo mostra o prescritor', prescriptionHtml.includes('Dr. Teste Automático'));

  await call(`/api/sales/${withPrescriptionBody.sale?.id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Limpeza do teste de receita' }),
  });

  console.log('\n[7] Anular');
  // Separação de funções: quem vendeu não anula; entra o administrador.
  const ownVoid = await call(`/api/sales/${saleBody.sale.id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Tentativa de anular a própria venda' }),
  });
  check('anular a própria venda recusado', ownVoid.status === 403, `status ${ownVoid.status}`);
  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();
  const adminLogin = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@demo.gw', password: 'Demo!Admin2026' }),
  });
  check('login do administrador para anular', adminLogin.status === 200);
  await call('/api/cash/open', { method: 'POST' });
  const voidResponse = await call(`/api/sales/${saleBody.sale.id}/void`, {
    method: 'POST',
    body: JSON.stringify({
      reason: 'Teste automático de anulação',
      refundMethod: 'cash',
    }),
  });
  check('anulação aceite', voidResponse.status === 200);

  const afterVoid = await stockOf(product.id);
  // A venda mista de 6b consumiu 1 unidade que continua vendida.
  check('stock reposto', afterVoid === before - 1, `${afterSale} → ${afterVoid} (esperado ${before - 1})`);

  const voidAgain = await call(`/api/sales/${saleBody.sale.id}/void`, {
    method: 'POST',
    body: JSON.stringify({
      reason: 'Segunda anulação de teste',
      refundMethod: 'cash',
    }),
  });
  check('segunda anulação recusada', voidAgain.status === 409, `status ${voidAgain.status}`);

  console.log('\n[8] Páginas');
  for (const [path, label] of [
    ['/dashboard/vendas', 'lista de vendas'],
    ['/dashboard/produtos', 'produtos'],
    ['/dashboard/stock', 'stock'],
    ['/dashboard/relatorios', 'relatórios'],
  ]) {
    const response = await call(path);
    check(`${label} abre`, response.status === 200, `status ${response.status}`);
  }

  console.log('\n[9] Permissões');
  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  const techLogin = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'tecnico@demo.gw', password: 'Demo!Tecnico2026' }),
  });
  check('login do técnico', techLogin.status === 200);

  const techVoid = await call(`/api/sales/${saleBody.sale.id}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason: 'Tentativa sem permissão' }),
  });
  check('técnico não pode anular', techVoid.status === 403, `status ${techVoid.status}`);

  const techProducts = await call('/api/products?q=Paracetamol');
  const techProductsBody = await techProducts.json();
  const techCreate = await call('/api/sales', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amount: 350 }],
      localId: crypto.randomUUID(),
    }),
  });
  check('técnico pode vender', techCreate.status === 201, `status ${techCreate.status}`);
  const techSale = await techCreate.json();
  check('catálogo visível ao técnico', techProducts.status === 200 && techProductsBody.items.length > 0);

  if (techSale.sale) {
    const techVoid2 = await call(`/api/sales/${techSale.sale.id}/void`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Limpeza do teste' }),
    });
    check('técnico continua sem poder anular', techVoid2.status === 403);
  }

  await call('/api/auth/logout', { method: 'POST' });

  console.log(
    failures === 0
      ? '\nTodos os testes de vendas passaram.'
      : `\n${failures} teste(s) falharam.`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
