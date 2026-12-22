/**
 * Cria a PRIMEIRA conta de suporte (support_operator) numa base nova.
 *
 * Porquê: em produção o seed demo nunca corre, e sem conta de suporte
 * ninguém entra na consola para criar a primeira farmácia (onboarding).
 * Este script fecha esse arranque sem senhas conhecidas no repositório:
 * gera uma senha temporária forte, mostra-a UMA vez no terminal e a
 * conta nasce com troca de senha obrigatória + MFA obrigatório.
 *
 * Segurança:
 * - Recusa correr se já existir qualquer conta de suporte ativa: não é
 *   uma porta para criar contas de suporte extra nem para repor senhas.
 * - A ligação de administração vem só de variável de ambiente
 *   (DATABASE_URL_ADMIN), nunca de argumento (argumentos aparecem em
 *   listas de processos e históricos) e nunca é impressa.
 * - No Supabase, DATABASE_URL_ADMIN é a ligação direta/session pooler
 *   como `postgres` (dono, só para migrações/manutenção — a app nunca
 *   usa este login). Com pooler partilhado, o utilizador é
 *   `postgres.<project-ref>`.
 *
 * Uso (uma vez, no deployment, depois das migrações 01–14 sem seed):
 *   DATABASE_URL_ADMIN='postgresql://...' \
 *   SUPPORT_EMAIL='dono@exemplo.gw' SUPPORT_NAME='Nome do dono' \
 *   node scripts/criar-conta-suporte.mjs
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import pg from 'pg';

export function generateTemporaryPassword() {
  // Sem caracteres ambíguos (0/O, 1/l/I), como no onboarding.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(16);
  const body = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  return `${body.slice(0, 8)}-${body.slice(8)}9a`;
}

export function validateInput({ email, name, databaseUrl }) {
  if (!databaseUrl) {
    return 'Falta DATABASE_URL_ADMIN (ligação de administração/dono da base, só por variável de ambiente).';
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'SUPPORT_EMAIL inválido.';
  }
  if (email.toLowerCase().endsWith('@demo.gw') || email.toLowerCase() === 'suporte@saasfar.gw') {
    return 'Não use um e-mail demo/conhecido para a conta de suporte real.';
  }
  if (!name || name.trim().length < 3) {
    return 'SUPPORT_NAME deve ter pelo menos 3 caracteres.';
  }
  return null;
}

async function main() {
  const email = (process.env.SUPPORT_EMAIL ?? '').trim().toLowerCase();
  const name = (process.env.SUPPORT_NAME ?? '').trim();
  const databaseUrl = process.env.DATABASE_URL_ADMIN ?? '';

  const problem = validateInput({ email, name, databaseUrl });
  if (problem) {
    console.error(`Recusado: ${problem}`);
    process.exit(1);
  }

  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await bcrypt.hash(temporaryPassword, 12);

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    // Serializa arranques concorrentes: só um pode criar a primeira conta.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('saasfar:bootstrap-support'))",
    );
    const existing = await client.query(
      `SELECT email FROM users
        WHERE role = 'support_operator' AND deleted_at IS NULL
        LIMIT 1`,
    );
    if (existing.rowCount !== 0) {
      await client.query('ROLLBACK');
      console.error(
        'Recusado: já existe uma conta de suporte nesta base. ' +
          'Este script só cria a primeira; não repõe senhas nem cria contas extra.',
      );
      process.exit(1);
    }

    const inserted = await client.query(
      `INSERT INTO users
         (tenant_id, email, password_hash, full_name, role,
          mfa_enforced, must_change_password)
       VALUES (NULL, $1, $2, $3, 'support_operator', true, true)
       RETURNING id`,
      [email, passwordHash, name],
    );

    await client.query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, entity, entity_id, after_data, reason)
       VALUES (NULL, $1, 'support_operator', 'support.bootstrap_created',
               'user', $1, $2::jsonb,
               'Primeira conta de suporte criada no deployment (script de arranque).')`,
      [inserted.rows[0].id, JSON.stringify({ email, fullName: name })],
    );

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }

  console.log('Conta de suporte criada.');
  console.log(`  E-mail: ${email}`);
  console.log(`  Senha temporária (mostrada uma única vez): ${temporaryPassword}`);
  console.log(
    'No primeiro login: trocar a senha e ativar o MFA. ' +
      'Depois disso, esta senha temporária deixa de servir.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    // Nunca imprimir a ligação nem segredos: só a mensagem do erro.
    console.error(`Falhou: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    process.exit(1);
  });
}
