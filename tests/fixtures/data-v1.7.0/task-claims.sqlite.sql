-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE task_claims (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        chat_id TEXT,
        assignee_id TEXT,
        assignee_name TEXT,
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        capabilities_json TEXT NOT NULL,
        steal_reason TEXT,
        checkpoint_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE TABLE task_dependencies (
        task_id TEXT NOT NULL,
        depends_on_id TEXT NOT NULL,
        PRIMARY KEY (task_id, depends_on_id)
      );
CREATE INDEX idx_task_claims_brand_status ON task_claims(brand_id, status);
CREATE INDEX idx_task_claims_assignee ON task_claims(assignee_id, status);
COMMIT;
