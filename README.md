# Inventory Ledger Pattern - Concurrent Checkout Without Lock Contention

## The Problem

Most e-commerce systems store `inventory_count` directly on the `products` table:

```sql
UPDATE products SET inventory_count = inventory_count - 1 WHERE id = $1;
```

This works fine for single-threaded traffic. It breaks under concurrent load.

When a web checkout and a POS checkout hit the same product simultaneously,
both transactions try to `UPDATE` the same product row. This causes:

- **Lock contention** - one transaction waits for the other to release the row lock
- **Deadlocks** - under higher concurrency, two transactions can lock each other out
- **Overselling** - if the inventory check and decrement aren't atomic, you sell stock you don't have

## The Solution - Fulfillment-Level Ledger Rows

Move inventory entirely off the product row into isolated `inventory_ledger` rows,
one per product per location. Checkouts take a pessimistic row-level lock
(`SELECT ... FOR UPDATE`) on the **ledger row**, not the catalog row.

**Result:**
- Web checkout and POS checkout no longer compete for the same row
- Catalog reads (product listings, search) are never blocked by checkout transactions
- Concurrent checkouts commit in single-digit milliseconds without contention

## Files

| File | Purpose |
|---|---|
| `schema.sql` | Table definitions - products, ledger, orders |
| `checkout.ts` | Core checkout logic with `SELECT ... FOR UPDATE` |

## Key Tradeoff

| Approach | Pros | Cons |
|---|---|---|
| `inventory_count` on product row | Simple queries | Lock contention under concurrency |
| **Ledger rows (this pattern)** | Zero catalog contention, safe concurrent checkout | More SQL, stricter migration discipline |

The ledger approach is correct for any system where multiple surfaces
(web, POS, API) can decrement stock simultaneously.
