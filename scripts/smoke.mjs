/**
 * Smoke test HTTP de ponta a ponta.
 * Requer o servidor de desenvolvimento em APP_URL (por omissão localhost:3000)
 * e a base de dados com o seed aplicado.
 */
import crypto from 'node:crypto';
import pg from 'pg';

const BASE = process.env.APP_URL ?? 'http://localhost:3000';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

let failures = 0;
const cookies = new Map();

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function storeCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  for (const line of raw) {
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
    headers.set(
      'cookie',
      [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    );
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

function base32Decode(input) {
  const clean = input.replace(/=+$/, '').replace(/\s+/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error('base32 inválido');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function totp(secret, time = Date.now()) {
  const counter = Math.floor(time / 1000 / 30);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(message).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    (hmac[offset + 1] << 16) |
    (hmac[offset + 2] << 8) |
    hmac[offset + 3];
  return String(binary % 1_000_000).padStart(6, '0');
}

/**
 * O teste ativa 2FA no gerente. Repõe o estado do seed no início e no fim
 * para que possa ser executado repetidamente.
 */
async function resetManagerMfa() {
  if (!process.env.DATABASE_URL) return;

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `UPDATE users
          SET mfa_enabled = false,
              mfa_enforced = false,
              mfa_enabled_at = NULL,
              totp_last_counter = NULL,
              mfa_secret_enc = NULL
        WHERE email = 'gerente@demo.gw'`,
    );
  } finally {
    await client.end();
  }
}

async function main() {
  console.log(`Smoke test contra ${BASE}`);

  await resetManagerMfa();

  console.log('\n[1] Saúde do serviço');
  const health = await call('/api/health');
  const healthBody = await health.json();
  check('GET /api/health devolve 200', health.status === 200, `status ${health.status}`);
  check('base de dados ligada', healthBody.ok === true);

  console.log('\n[2] Login inválido');
  const bad = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@demo.gw', password: 'errada' }),
  });
  check('palavra-passe errada devolve 401', bad.status === 401, `status ${bad.status}`);

  console.log('\n[3] Login do administrador');
  const login = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@demo.gw', password: 'Demo!Admin2026' }),
  });
  const loginBody = await login.json();
  check('login devolve 200', login.status === 200, `status ${login.status}`);
  check('sem 2FA pendente', loginBody.mfaRequired === false);
  check('cookie de sessão emitido', cookies.has('saasfar_session'));

  console.log('\n[4] Área protegida');
  const dashboard = await call('/dashboard');
  const dashboardHtml = await dashboard.text();
  check('GET /dashboard devolve 200', dashboard.status === 200, `status ${dashboard.status}`);
  check('mostra o nome do utilizador', dashboardHtml.includes('Admin Demo'));
  check('mostra o painel de vendas', dashboardHtml.includes('Vendas hoje'));

  console.log('\n[5] Sem sessão não há acesso');
  const saved = new Map(cookies);
  cookies.clear();
  const blocked = await call('/dashboard');
  check('sem cookie redireciona para /login', blocked.status === 307 || blocked.status === 302, `status ${blocked.status}`);
  for (const [k, v] of saved) cookies.set(k, v);

  console.log('\n[6] Logout');
  const logout = await call('/api/auth/logout', { method: 'POST' });
  check('logout devolve 200', logout.status === 200);
  const afterLogout = await call('/dashboard');
  check('sessão revogada', afterLogout.status === 307 || afterLogout.status === 302, `status ${afterLogout.status}`);

  console.log('\n[7] Fluxo 2FA completo (gerente)');
  const first = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'gerente@demo.gw', password: 'Demo!Gerente2026' }),
  });
  const firstBody = await first.json();
  check('login inicial sem 2FA', firstBody.ok === true, JSON.stringify(firstBody));

  // Enrollment exige sempre a palavra-passe atual (sem janela de sessão nova).
  const setupSemSenha = await call('/api/auth/mfa/setup', { method: 'POST' });
  check('setup 2FA sem palavra-passe atual é recusado', setupSemSenha.status === 401, `status ${setupSemSenha.status}`);

  const setup = await call('/api/auth/mfa/setup', {
    method: 'POST',
    body: JSON.stringify({ currentPassword: 'Demo!Gerente2026' }),
  });
  const setupBody = await setup.json();
  check('segredo gerado', typeof setupBody.secret === 'string' && setupBody.secret.length >= 16);
  check('otpauth válido', String(setupBody.otpauth ?? '').startsWith('otpauth://totp/'));

  const enableSemSenha = await call('/api/auth/mfa/enable', {
    method: 'POST',
    body: JSON.stringify({ code: totp(setupBody.secret) }),
  });
  check('ativar 2FA sem palavra-passe atual é recusado', enableSemSenha.status === 401, `status ${enableSemSenha.status}`);

  const wrongCode = await call('/api/auth/mfa/enable', {
    method: 'POST',
    body: JSON.stringify({ code: '000000', currentPassword: 'Demo!Gerente2026' }),
  });
  check('código errado é recusado', wrongCode.status === 401, `status ${wrongCode.status}`);

  const enable = await call('/api/auth/mfa/enable', {
    method: 'POST',
    body: JSON.stringify({ code: totp(setupBody.secret), currentPassword: 'Demo!Gerente2026' }),
  });
  check('ativação de 2FA aceita código válido', enable.status === 200, `status ${enable.status}`);

  const managerDashboard = await call('/dashboard');
  check('entra no painel após ativar 2FA', managerDashboard.status === 200, `status ${managerDashboard.status}`);

  await call('/api/auth/logout', { method: 'POST' });
  cookies.clear();

  const second = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'gerente@demo.gw', password: 'Demo!Gerente2026' }),
  });
  const secondBody = await second.json();
  check('login pede código de 2FA', secondBody.mfaRequired === true, JSON.stringify(secondBody));

  const mfaBlocked = await call('/dashboard');
  check('painel bloqueado antes do código', mfaBlocked.status === 307 || mfaBlocked.status === 302, `status ${mfaBlocked.status}`);

  // Código da janela seguinte: reutilizar o do enable é replay e o
  // servidor recusa (auditoria 40).
  const verify = await call('/api/auth/mfa/verify', {
    method: 'POST',
    body: JSON.stringify({ code: totp(setupBody.secret, Date.now() + 30000) }),
  });
  check('verificação de 2FA aceite', verify.status === 200, `status ${verify.status}`);

  const finalDashboard = await call('/dashboard');
  check('entra no painel com 2FA', finalDashboard.status === 200, `status ${finalDashboard.status}`);

  await call('/api/auth/logout', { method: 'POST' });

  console.log('\n[8] Rejeições de conta');
  const unknown = await call('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'ninguem@demo.gw', password: 'x' }),
  });
  check('e-mail desconhecido devolve 401', unknown.status === 401, `status ${unknown.status}`);

  console.log(
    failures === 0
      ? '\nTodos os testes passaram.'
      : `\n${failures} teste(s) falharam.`,
  );

  await resetManagerMfa();

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
