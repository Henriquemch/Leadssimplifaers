-- Store structured rejection metadata for searchable rejected-company history.
ALTER TABLE companies ADD COLUMN rejected_reason TEXT;
ALTER TABLE companies ADD COLUMN rejected_at TEXT;
CREATE INDEX IF NOT EXISTS idx_companies_rejected_at ON companies(qualification_status, rejected_at DESC);
