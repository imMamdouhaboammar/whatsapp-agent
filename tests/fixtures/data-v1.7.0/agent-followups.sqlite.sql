-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE engagement_triggers(trigger_id TEXT PRIMARY KEY,brand_id TEXT NOT NULL,contact_id TEXT NOT NULL,reason TEXT NOT NULL,due_at INTEGER NOT NULL,source_workflow_id TEXT NOT NULL,consent_ref TEXT,template_ref TEXT,status TEXT NOT NULL,receipt_id TEXT,updated_at INTEGER NOT NULL,decision_reason TEXT);
CREATE TABLE engagement_optouts(brand_id TEXT NOT NULL,contact_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(brand_id,contact_id));
CREATE INDEX idx_followup_due ON engagement_triggers(status,due_at);
COMMIT;
