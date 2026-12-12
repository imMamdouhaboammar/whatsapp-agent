-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE brand_sources (source_id TEXT PRIMARY KEY, brand_id TEXT NOT NULL, type TEXT NOT NULL, locator TEXT NOT NULL, authority TEXT NOT NULL, locale TEXT, retired INTEGER NOT NULL DEFAULT 0, UNIQUE(brand_id,type,locator));
CREATE TABLE brand_source_versions (version_id TEXT PRIMARY KEY, source_id TEXT NOT NULL, hash TEXT NOT NULL, current INTEGER NOT NULL, last_checked INTEGER NOT NULL, FOREIGN KEY(source_id) REFERENCES brand_sources(source_id));
CREATE TABLE knowledge_chunks (id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, version_id TEXT NOT NULL, content TEXT NOT NULL, location TEXT NOT NULL, embedding_json TEXT);
CREATE VIRTUAL TABLE knowledge_fts USING fts5(normalized_content, tokenize='unicode61');
CREATE INDEX idx_knowledge_scope ON knowledge_chunks(source_id,version_id);
COMMIT;
