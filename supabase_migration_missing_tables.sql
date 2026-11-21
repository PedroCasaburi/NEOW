-- ============================================================
-- INDUSTRIAL SAFETY MONITOR — MIGRAÇÃO DE TABELAS FALTANTES
-- Execute este script no SQL Editor do Supabase:
-- https://supabase.com/dashboard/project/bnvamkncugxbmfuacwlb/sql/new
-- ============================================================
-- Diagnóstico: As tabelas abaixo não estavam no schema cache do Supabase.
-- Este script é idempotente (seguro rodar múltiplas vezes com IF NOT EXISTS).
-- ============================================================

-- ============================================================
-- 9. TABELA DE RECUPERAÇÃO DE SENHA (OTP com Hash Seguro)
-- ============================================================
CREATE TABLE IF NOT EXISTS password_resets (
    id TEXT PRIMARY KEY DEFAULT ('PR-' || substr(md5(random()::text), 1, 10)),
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL,
    used BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_resets_email ON password_resets (email);
CREATE INDEX IF NOT EXISTS idx_password_resets_expires ON password_resets (expires_at);
CREATE INDEX IF NOT EXISTS idx_password_resets_used ON password_resets (used);

ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'password_resets' 
    AND policyname = 'Allow public access to password_resets'
  ) THEN
    CREATE POLICY "Allow public access to password_resets" 
    ON password_resets FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- Adicionar tabela password_resets à publicação de Realtime
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE password_resets;
  EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN undefined_object THEN
      -- Cria a publicação se não existir
      CREATE PUBLICATION supabase_realtime;
      ALTER PUBLICATION supabase_realtime ADD TABLE password_resets;
  END;
END $$;

ALTER TABLE password_resets REPLICA IDENTITY FULL;

-- ============================================================
-- 8. TABELA DE AUDITORIA DE CIBERSEGURANÇA E CONFORMIDADE (LGPD)
-- ============================================================
CREATE TABLE IF NOT EXISTS security_audit_logs (
    id TEXT PRIMARY KEY DEFAULT ('AUD-' || substr(md5(random()::text), 1, 10)),
    timestamp BIGINT NOT NULL,
    action TEXT NOT NULL,
    actor_username TEXT NOT NULL,
    target TEXT,
    details TEXT,
    ip TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON security_audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON security_audit_logs (actor_username);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON security_audit_logs (action);

ALTER TABLE security_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'security_audit_logs' 
    AND policyname = 'Allow public access to security_audit_logs'
  ) THEN
    CREATE POLICY "Allow public access to security_audit_logs" 
    ON security_audit_logs FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- ============================================================
-- 10. TABELA DE CONFIGURAÇÕES DA APLICAÇÃO (Admin Master / FAQ Forms)
-- ============================================================
CREATE TABLE IF NOT EXISTS app_settings (
    id TEXT PRIMARY KEY DEFAULT ('SET-' || substr(md5(random()::text), 1, 8)),
    key TEXT UNIQUE NOT NULL,
    value TEXT,
    description TEXT,
    updated_by TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_settings_key ON app_settings (key);

ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies 
    WHERE tablename = 'app_settings' 
    AND policyname = 'Allow public access to app_settings'
  ) THEN
    CREATE POLICY "Allow public access to app_settings" 
    ON app_settings FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

-- Adicionar à publicação Realtime para comunicação bidirecional
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE app_settings;
  EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN undefined_object THEN NULL;
  END;
END $$;

ALTER TABLE app_settings REPLICA IDENTITY FULL;

-- Seed: URL padrão vazia para o Google Forms (Admin Master vai preencher pelo painel)
INSERT INTO app_settings (key, value, description)
VALUES ('faq_forms_url', '', 'URL do Google Forms para solicitações e FAQ dos usuários. Configurável pelo Admin Master.')
ON CONFLICT (key) DO NOTHING;

-- ============================================================
-- COLUNAS ADICIONAIS NA TABELA USERS (revogação de sessão)
-- ============================================================
DO $$
BEGIN
  BEGIN
    ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 1;
  EXCEPTION WHEN duplicate_column THEN NULL;
  END;
  BEGIN
    ALTER TABLE users ADD COLUMN last_password_change TIMESTAMPTZ DEFAULT NOW();
  EXCEPTION WHEN duplicate_column THEN NULL;
  END;
END $$;

-- ============================================================
-- INTEGRIDADE ESTRITA 1:1 ENTRE FUNCIONÁRIOS E CAPACETES (SEM SEED DATA)
-- ============================================================
WITH ranked_helmets AS (
    SELECT id, assigned_employee_id,
           ROW_NUMBER() OVER (PARTITION BY assigned_employee_id ORDER BY id) AS rn
    FROM helmets
    WHERE assigned_employee_id IS NOT NULL
)
UPDATE helmets
SET assigned_employee_id = NULL, status = 'AVAILABLE'
WHERE id IN (SELECT id FROM ranked_helmets WHERE rn > 1);

WITH ranked_employees AS (
    SELECT id, assigned_helmet_id,
           ROW_NUMBER() OVER (PARTITION BY assigned_helmet_id ORDER BY id) AS rn
    FROM employees
    WHERE assigned_helmet_id IS NOT NULL
)
UPDATE employees
SET assigned_helmet_id = NULL
WHERE id IN (SELECT id FROM ranked_employees WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS idx_helmets_unique_employee_1to1
    ON helmets (assigned_employee_id)
    WHERE assigned_employee_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_unique_helmet_1to1
    ON employees (assigned_helmet_id)
    WHERE assigned_helmet_id IS NOT NULL;

-- ============================================================
-- ROTINA DE HIGIENIZAÇÃO (HOUSEKEEPING) — LIMPEZA AUTOMÁTICA
-- ============================================================
CREATE OR REPLACE FUNCTION purge_expired_password_resets()
RETURNS void AS $$
BEGIN
    DELETE FROM password_resets
    WHERE expires_at < NOW() - INTERVAL '1 day'
       OR (used = TRUE AND created_at < NOW() - INTERVAL '1 hour');
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- EXPURGO DE DADOS DE INICIALIZAÇÃO LEGADOS (SEED DATA)
-- Mantém exclusivamente os dados reais cadastrados posteriormente
-- ============================================================
DELETE FROM accident_events WHERE id IN ('ACC-001', 'ACC-2026-001');
DELETE FROM helmets WHERE serial_number IN ('CAP-2026-ESP01', 'CAP-2026-ESP02', 'CAP-2026-ESP03', 'CAP-2026-ESP04')
   OR mac_address IN ('24:6F:28:B4:7E:10', '24:6F:28:B4:7E:11', '24:6F:28:B4:7E:12', '24:6F:28:B4:7E:13');
DELETE FROM employees WHERE matricula IN ('IND-1044', 'IND-1045', 'IND-1046', 'IND-1047', 'IND-1048')
   OR role_function = 'Operador Industrial / Protótipo ESP32';
DELETE FROM users WHERE email IN ('adminmaster@industrial.com', 'gbxm.seguranca@industrial.com', 'visualizador@industrial.com');
DELETE FROM companies WHERE id = 'COMP-001'
   AND NOT EXISTS (SELECT 1 FROM users WHERE company_id = 'COMP-001')
   AND NOT EXISTS (SELECT 1 FROM employees WHERE company_id = 'COMP-001')
   AND NOT EXISTS (SELECT 1 FROM helmets WHERE company_id = 'COMP-001');

-- ============================================================
-- VERIFICAÇÃO FINAL — confirma todas as tabelas
-- ============================================================
SELECT 
    table_name,
    (SELECT COUNT(*) FROM information_schema.columns 
     WHERE table_name = t.table_name AND table_schema = 'public') AS colunas
FROM information_schema.tables t
WHERE table_schema = 'public'
  AND table_type = 'BASE TABLE'
ORDER BY table_name;

SELECT 'MIGRAÇÃO CONCLUÍDA COM SUCESSO! Todas as tabelas do Industrial Safety Monitor estão ativas.' AS status;
