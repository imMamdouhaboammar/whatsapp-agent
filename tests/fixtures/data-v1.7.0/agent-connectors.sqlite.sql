-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE brand_sheet_connectors(brand_id TEXT PRIMARY KEY,sheet_id TEXT NOT NULL,gid TEXT,enabled INTEGER NOT NULL DEFAULT 1,updated_at INTEGER NOT NULL);
COMMIT;
