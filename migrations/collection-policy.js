export const hasPolicies = "EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='collection_policies')"

async function policiesInstalled(db) {
  return !!(await db.prepare('SELECT ' + hasPolicies + ' AS installed').first('installed'))
}

export async function enablePolicies(db) {
  if (await policiesInstalled(db)) return
  try {
    await db.batch([
      db.prepare(`CREATE TABLE collection_policies (
        market TEXT NOT NULL, treasury TEXT NOT NULL, current TEXT CHECK(json_valid(current) OR current IS NULL),
        draft TEXT CHECK(json_valid(draft) OR draft IS NULL), session TEXT, challenge TEXT, expires INTEGER,
        lease TEXT, lease_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(market,treasury))`),
      db.prepare(`CREATE UNIQUE INDEX policy_owner ON collection_policies(market,
        coalesce(json_extract(current,'$.policy.shopId'),json_extract(draft,'$.policy.shopId')))`),
      db.prepare('ALTER TABLE orders ADD COLUMN collection_policy TEXT CHECK(collection_policy IS NULL OR json_valid(collection_policy))'),
      db.prepare('ALTER TABLE orders ADD COLUMN policy_released INTEGER NOT NULL DEFAULT 0 CHECK(policy_released IN (0,1))'),
      db.prepare(`CREATE TRIGGER policy_order_guard BEFORE INSERT ON orders
        WHEN NEW.collection_policy IS NOT NULL
        BEGIN
          SELECT RAISE(ABORT,'policy_inactive') WHERE NEW.payment_mode<>'hosted' OR NEW.origin='deposit' OR
            json_extract(NEW.collection_policy,'$.enabled') IS NOT 1 OR
            CAST(json_extract(NEW.collection_policy,'$.policy.deadline') AS INTEGER)*1000<=NEW.expires;
        END`),
      db.prepare(`CREATE TRIGGER policy_delivery AFTER UPDATE OF state ON orders
        WHEN NEW.collection_policy IS NOT NULL AND NEW.state='delivered' AND OLD.state<>'delivered'
          AND NEW.sweep_due IS NOT NULL
        BEGIN
          UPDATE orders SET sweep_due=NEW.updated,sweep_attempts=0 WHERE id=NEW.id;
        END`),
      db.prepare(`CREATE TRIGGER policy_immutable BEFORE UPDATE OF collection_policy,policy_released ON orders
        WHEN NEW.collection_policy IS NOT OLD.collection_policy OR NEW.policy_released<OLD.policy_released OR
          (NEW.policy_released=1 AND (NEW.collection_policy IS NULL OR NEW.state<>'delivered' OR NEW.verified IS NULL))
        BEGIN SELECT RAISE(ABORT,'policy_changed'); END`),
    ])
  } catch (error) {
    if (!/already exists/i.test(error?.message) || !(await policiesInstalled(db))) throw error
  }
}

export function policyAtCheckout(ctx, shop, marketId) {
  if (shop.paymentMode !== 'hosted') return { columns: '', value: '', guard: '', args: [] }
  if (!ctx.policySchema)
    return { columns: '', value: '', guard: ' AND NOT ' + hasPolicies, args: [] }
  return {
    columns: ',collection_policy',
    value: `,(SELECT CASE WHEN coalesce(json_extract(draft,'$.signatureHash'),
      json_extract(draft,'$.submitted.signatureHash')) IS NOT NULL
      AND json_extract(draft,'$.acknowledged') IS NOT 1 THEN draft
      WHEN json_extract(current,'$.enabled')=1 THEN current END
      FROM collection_policies WHERE market=? AND treasury=?)`,
    guard: '',
    args: [marketId, shop.treasury],
  }
}
