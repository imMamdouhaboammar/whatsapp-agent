-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE sales_deals (
        brand_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        stage TEXT NOT NULL,
        intent_score INTEGER NOT NULL,
        detected_signals_json TEXT NOT NULL,
        active_objection TEXT,
        recommended_skus_json TEXT NOT NULL,
        quoted_total_cents INTEGER,
        discount_applied_pct INTEGER NOT NULL DEFAULT 0,
        next_best_action TEXT NOT NULL,
        turn_count INTEGER NOT NULL DEFAULT 1,
        last_updated_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, chat_id)
      );
CREATE TABLE sales_configs (
        brand_id TEXT PRIMARY KEY,
        enabled INTEGER NOT NULL DEFAULT 0,
        persona_style TEXT NOT NULL,
        dialect TEXT NOT NULL,
        max_discount_pct INTEGER NOT NULL,
        require_approval_above_cents INTEGER NOT NULL,
        auto_followup_hours INTEGER NOT NULL,
        value_proposition TEXT NOT NULL,
        guarantee_statement TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
CREATE INDEX idx_sales_deals_brand ON sales_deals(brand_id, last_updated_at DESC);
COMMIT;
