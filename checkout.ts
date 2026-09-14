import { Pool, PoolClient } from 'pg';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

interface CheckoutItem {
    productId: string;
    locationId: string;
    quantity: number;
    unitPrice: number;
}

interface CheckoutArgs {
    businessId: string;
    source: 'web' | 'pos' | 'api';
    items: CheckoutItem[];
    totalAmount: number;
}

interface CheckoutResult {
    success: boolean;
    orderId?: string;
    error?: string;
}


// processCheckout
//
// Atomically reserves inventory and creates an order in a single transaction.
//
// Why SELECT ... FOR UPDATE on ledger rows?
//   Multiple checkout surfaces (web, POS, API) can fire simultaneously for the
//   same product. By locking the ledger row (not the product catalog row), we
//   ensure only one transaction can decrement stock at a time — without blocking
//   unrelated catalog reads or other products' checkouts.
//
//   The lock is held only for the duration of this transaction (milliseconds),
//   then released automatically on COMMIT or ROLLBACK. 
export async function processCheckout(args: CheckoutArgs): Promise<CheckoutResult> {
    const client: PoolClient = await pool.connect();

    try {
        await client.query('BEGIN');

        const orderId = crypto.randomUUID();

        //  Step 1: Lock all relevant ledger rows in a deterministic order
        // Ordering by (product_id, location_id) prevents deadlocks when two
        // concurrent transactions try to lock the same set of rows in different
        // order (classic deadlock scenario).
        const productIds = args.items.map(i => i.productId);
        const locationIds = args.items.map(i => i.locationId);

        const lockResult = await client.query<{
            id: string;
            product_id: string;
            location_id: string;
            quantity_on_hand: number;
        }>(
            `SELECT id, product_id, location_id, quantity_on_hand
             FROM inventory_ledger
             WHERE (product_id, location_id) = ANY(
                 SELECT unnest($1::uuid[]), unnest($2::uuid[])
             )
             ORDER BY product_id, location_id
             FOR UPDATE`,
            [productIds, locationIds]
        );

        // Step 2: Build a lookup map from locked rows
        const ledgerMap = new Map<string, { id: string; quantity_on_hand: number }>();
        for (const row of lockResult.rows) {
            ledgerMap.set(`${row.product_id}:${row.location_id}`, {
                id: row.id,
                quantity_on_hand: row.quantity_on_hand,
            });
        }

        //  Step 3: Validate sufficient stock for every item
        for (const item of args.items) {
            const key = `${item.productId}:${item.locationId}`;
            const ledger = ledgerMap.get(key);

            if (!ledger) {
                await client.query('ROLLBACK');
                return { success: false, error: `No stock record found for product ${item.productId} at location ${item.locationId}` };
            }

            if (ledger.quantity_on_hand < item.quantity) {
                await client.query('ROLLBACK');
                return { success: false, error: `Insufficient stock for product ${item.productId}. Available: ${ledger.quantity_on_hand}, requested: ${item.quantity}` };
            }
        }

        // Step 4: Create the order
        await client.query(
            `INSERT INTO orders (id, business_id, status, total_amount, source)
             VALUES ($1, $2, 'confirmed', $3, $4)`,
            [orderId, args.businessId, args.totalAmount, args.source]
        );

        // Step 5: Insert order items + decrement ledger atomically
        for (const item of args.items) {
            const key = `${item.productId}:${item.locationId}`;
            const ledger = ledgerMap.get(key)!;

            // Insert the order line item
            await client.query(
                `INSERT INTO order_items (id, order_id, product_id, location_id, quantity, unit_price)
                 VALUES ($1, $2, $3, $4, $5, $6)`,
                [crypto.randomUUID(), orderId, item.productId, item.locationId, item.quantity, item.unitPrice]
            );

            // Decrement stock on the ledger row (already locked above)
            await client.query(
                `UPDATE inventory_ledger
                 SET quantity_on_hand = quantity_on_hand - $1,
                     updated_at       = NOW()
                 WHERE id = $2`,
                [item.quantity, ledger.id]
            );
        }

        await client.query('COMMIT');
        return { success: true, orderId };

    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}
