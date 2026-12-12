-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE agent_workflows (workflow_id TEXT PRIMARY KEY,brand_id TEXT NOT NULL,contact_id TEXT NOT NULL,goal TEXT NOT NULL,state TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE agent_tool_runs (brand_id TEXT NOT NULL,key TEXT NOT NULL,workflow_id TEXT NOT NULL,tool_name TEXT NOT NULL,input_hash TEXT NOT NULL,status TEXT NOT NULL,output_json TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(brand_id,key));
CREATE INDEX idx_tool_runs_workflow ON agent_tool_runs(workflow_id,brand_id);
COMMIT;
