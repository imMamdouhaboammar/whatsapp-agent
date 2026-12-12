-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE rsi_transitions (
        id TEXT PRIMARY KEY,
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        intent TEXT NOT NULL,
        action TEXT NOT NULL,
        state_before_json TEXT NOT NULL,
        predicted_state_json TEXT NOT NULL,
        observed_state_json TEXT NOT NULL,
        prediction_error REAL NOT NULL,
        surprise REAL NOT NULL,
        feedback_type TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
CREATE TABLE rsi_generations (
        generation_id INTEGER PRIMARY KEY AUTOINCREMENT,
        parent_generation_id INTEGER,
        brand_id TEXT NOT NULL,
        status TEXT NOT NULL,
        mutation_summary TEXT NOT NULL,
        predicted_gain REAL NOT NULL,
        observed_pass_rate REAL NOT NULL,
        baseline_pass_rate REAL NOT NULL,
        prediction_error_before REAL NOT NULL,
        prediction_error_after REAL NOT NULL,
        opf_diagnostics_json TEXT,
        created_at INTEGER NOT NULL
      );
CREATE TABLE rsi_world_weights (
        brand_id TEXT NOT NULL,
        transition_key TEXT NOT NULL,
        delta_json TEXT NOT NULL,
        override_prob REAL NOT NULL,
        sample_count INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, transition_key)
      );
CREATE INDEX idx_rsi_transitions_brand ON rsi_transitions(brand_id, created_at DESC);
CREATE INDEX idx_rsi_generations_brand ON rsi_generations(brand_id, generation_id DESC);
COMMIT;
