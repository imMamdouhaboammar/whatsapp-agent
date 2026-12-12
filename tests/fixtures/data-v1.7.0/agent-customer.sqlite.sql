-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE customer_facts(brand_id TEXT NOT NULL,contact_id TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,source_message_id TEXT NOT NULL,confidence REAL NOT NULL,verified_at INTEGER NOT NULL,expires_at INTEGER,PRIMARY KEY(brand_id,contact_id,key));
CREATE TABLE customer_cases(case_id TEXT PRIMARY KEY,brand_id TEXT NOT NULL,contact_id TEXT NOT NULL,intent TEXT NOT NULL,source_message_id TEXT NOT NULL,status TEXT NOT NULL,provider_receipt_id TEXT,updated_at INTEGER NOT NULL);
CREATE INDEX idx_cases_customer ON customer_cases(brand_id,contact_id);
COMMIT;
