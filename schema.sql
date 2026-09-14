-- ============================================================
-- Inventory Ledger Pattern — Schema
-- Stock lives in inventory_ledger, NOT on the products table.
-- One row per product per fulfillment location.
-- ============================================================

CREATE TABLE products (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    -- Intentionally no inventory_count column.
    -- Stock is owned by the ledger, keeping catalog rows
    -- free from checkout lock contention.
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE fulfillment_locations (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id UUID NOT NULL,
    name        TEXT NOT NULL,  -- e.g. "Main Warehouse", "POS Register 1", "Online"
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The inventory ledger.
-- This is the row locked during checkout (SELECT ... FOR UPDATE),
-- never the product catalog row.
CREATE TABLE inventory_ledger (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id       UUID NOT NULL REFERENCES products(id),
    location_id      UUID NOT NULL REFERENCES fulfillment_locations(id),
    quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE(product_id, location_id)  -- one ledger row per product per location
);

CREATE TABLE orders (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  UUID NOT NULL,
    status       TEXT NOT NULL DEFAULT 'pending',  -- pending | confirmed | cancelled
    total_amount NUMERIC(10, 2) NOT NULL,
    source       TEXT NOT NULL,  -- 'web' | 'pos' | 'api'
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE order_items (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id    UUID NOT NULL REFERENCES orders(id),
    product_id  UUID NOT NULL REFERENCES products(id),
    location_id UUID NOT NULL REFERENCES fulfillment_locations(id),
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC(10, 2) NOT NULL
);

-- Fast ledger lookup during checkout
CREATE INDEX idx_inventory_ledger_product_location
    ON inventory_ledger(product_id, location_id);
