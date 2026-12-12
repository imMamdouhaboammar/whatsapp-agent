-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE agent_evaluations(brand_id TEXT NOT NULL,scenario_id TEXT NOT NULL,intent TEXT NOT NULL,resolved INTEGER NOT NULL,supported INTEGER NOT NULL,missing_source TEXT,question_hash TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(brand_id,scenario_id));
CREATE INDEX idx_evaluation_gaps ON agent_evaluations(brand_id,intent,missing_source);
COMMIT;
