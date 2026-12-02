-- Persist the result of the latest SABI lookup for each approved company.
ALTER TABLE companies ADD COLUMN sabi_import_status TEXT NOT NULL DEFAULT 'pending'
  CHECK (sabi_import_status IN ('pending','imported','no_decisor','not_found'));
