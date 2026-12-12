-- Written by release v1.7.0: createFableWhatsAppAgent with autoConnect off, then one inbound message. #248 upgrade fixture.
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE sales_catalog (
        brand_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        price_cents INTEGER NOT NULL,
        currency TEXT NOT NULL,
        stock_count INTEGER NOT NULL,
        benefits_json TEXT NOT NULL,
        anchor_price_cents INTEGER,
        bundle_with_json TEXT,
        objection_hooks_json TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (brand_id, sku)
      );
CREATE INDEX idx_sales_catalog_brand ON sales_catalog(brand_id, active);
COMMIT;
