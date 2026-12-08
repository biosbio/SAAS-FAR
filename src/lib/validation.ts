import { z } from 'zod';

/**
 * UUID "de base de dados": aceita qualquer hexadecimal no formato 8-4-4-4-12.
 * Os identificadores do seed não seguem a versão/variante RFC (são fixos para
 * leitura humana), mas o Postgres aceita-os como uuid. A validação estrita do
 * zod (`z.uuid()`) rejeitaria esses registos.
 */
export const idSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    'Identificador inválido.',
  );
