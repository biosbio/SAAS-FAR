-- =============================================================================
-- SAAS-FAR — 12. Receita opcional na venda (2026-12-22)
-- Decisão do dono (realidade da Guiné-Bissau): produto sujeito a receita
-- continua assinalado, mas a venda NÃO é bloqueada por falta de receita —
-- vende-se se o cliente disser nome do remédio, quantidade e miligramas
-- exatos, sem mostrar receita, ou apresentando foto. O registo é opcional;
-- a venda guarda como a receita foi apresentada, para auditoria do dono:
--   not_required  — nenhum produto sujeito a receita
--   presented     — dados da receita registados
--   photo         — cliente apresentou foto da receita
--   not_presented — vendido sem receita apresentada
-- Para bases já criadas; bases novas já trazem isto no 01-schema.sql.
-- Idempotente: correr outra vez não faz mal.
-- =============================================================================

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS prescription_presentation text
    NOT NULL DEFAULT 'not_required';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'sales_prescription_presentation_chk') THEN
    ALTER TABLE sales
      ADD CONSTRAINT sales_prescription_presentation_chk CHECK (
        prescription_presentation IN
          ('not_required', 'presented', 'photo', 'not_presented')
      );
  END IF;
END $$;

-- Vendas antigas com receita registada contam como apresentadas.
UPDATE sales
   SET prescription_presentation = 'presented'
 WHERE prescription_id IS NOT NULL
   AND prescription_presentation = 'not_required';

-- Registo parcial de receita: médico pode ficar por preencher
-- (ex.: só licença/data/notas). Se vier, mantém o mínimo de 3 caracteres.
ALTER TABLE prescriptions ALTER COLUMN doctor_name DROP NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conname = 'prescriptions_doctor_name_chk') THEN
    ALTER TABLE prescriptions
      ADD CONSTRAINT prescriptions_doctor_name_chk CHECK (
        doctor_name IS NULL OR length(trim(doctor_name)) >= 3
      );
  END IF;
END $$;
