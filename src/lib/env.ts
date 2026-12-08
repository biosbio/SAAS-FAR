import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_APP: z.string().min(1),
  APP_SECRET: z.string().min(32),
  TOTP_ENCRYPTION_KEY: z.string().min(16),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const detalhe = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
  throw new Error(`Configuração inválida (.env.local): ${detalhe}`);
}

export const env = parsed.data;
