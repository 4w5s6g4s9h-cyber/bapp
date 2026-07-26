/* ============================================================
   dca.js — DCA-plannen (dollar-cost averaging)
   Meerdere plannen met een vast maandbedrag. Legacy-plannen met een
   variabel modelbedrag worden fail-closed gepauzeerd totdat de gebruiker
   ze expliciet omzet. Vervallen termijnen worden bij het openen van de app
   automatisch als transacties uitgevoerd.
   ============================================================ */

const DCA_KEY = 'vermogen_dca_v1';

function loadDcaPlans() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DCA_KEY)) || [];
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, 100).map((plan, index) => {
      const asset = normalizeAssetId(plan?.asset);
      const amount = Number(plan?.amount), day = Number(plan?.day);
      const created = new Date(plan?.createdAt);
      if (!asset || !Number.isFinite(amount) || amount < 10 || amount > 1e7
          || !Number.isInteger(day) || day < 1 || day > 28 || !Number.isFinite(created.getTime())) return null;
      const lastRun = plan.lastRun && Number.isFinite(new Date(plan.lastRun).getTime()) ? new Date(plan.lastRun).toISOString() : null;
      const migrationRequired = plan.mode === 'ai' || plan.migrationRequired === true;
      const resumeAfterMigration = plan.resumeAfterMigration === true
        || (plan.resumeAfterMigration === undefined && plan.active !== false);
      return {
        id: cleanDisplayText(plan.id || `plan-${index}`, 100),
        name: cleanDisplayText(plan.name || `${asset} DCA`, 80),
        asset, amount, day, mode: 'fixed',
        active: migrationRequired ? false : plan.active !== false,
        createdAt: created.toISOString(), lastRun,
        ...(migrationRequired ? { migrationRequired: true, resumeAfterMigration } : {}),
        ...(plan.blockedAt ? { blockedAt: String(plan.blockedAt) } : {}),
      };
    }).filter(Boolean);
  }
  catch (e) { return []; }
}
function saveDcaPlans(plans) {
  if (!Array.isArray(plans)) throw new Error('DCA-plannen moeten een lijst zijn.');
  localStorage.setItem(DCA_KEY, JSON.stringify(plans));
  notifyPersistentChange('dca');
}

/** Eerstvolgende uitvoerdatum van een plan (na `after`). */
function nextDcaDate(plan, after = new Date()) {
  const d = new Date(after.getFullYear(), after.getMonth(), plan.day, 12);
  if (d <= after) d.setMonth(d.getMonth() + 1);
  return d;
}

/**
 * Voert alle vervallen termijnen uit (sinds aanmaak/laatste run t/m nu).
 * Retourneert de aangemaakte transacties.
 */
function executeDuePlans(txs) {
  const plans = loadDcaPlans();
  const created = [];
  const now = new Date();

  for (const plan of plans) {
    if (!plan.active) continue;
    let cursor = new Date(plan.lastRun || plan.createdAt);
    let guard = 0;
    while (guard++ < 60) {
      const due = nextDcaDate(plan, cursor);
      if (due > now) break;
      const dueIdx = Math.max(0, dateToIndexUnclamped(due));
      const nowIdx = Math.min(HISTORY_DAYS - 1, dateToIndexUnclamped(now));
      let idx = -1;
      for (let candidate = dueIdx; candidate <= nowIdx; candidate++) {
        if (isObservedPrice(plan.asset, candidate)) { idx = candidate; break; }
      }
      const price = idx >= 0 && MARKET.prices[plan.asset] ? MARKET.prices[plan.asset][idx] : null;
      if (price && price > 0) {
        const amount = plan.amount;
        const executionDate = MARKET.dates[idx];
        created.push({
          id: `dca-${plan.id}-${due.getFullYear()}${String(due.getMonth() + 1).padStart(2, '0')}`,
          date: executionDate.toISOString(),
          type: 'buy',
          asset: plan.asset,
          qty: amount / price,
          price: +price.toPrecision(12),
          external: true,
          dca: { plan: plan.name, mult: 1 },
        });
        delete plan.blockedAt;
      } else {
        // Geen fictieve transactie boeken op carried/gereconstrueerde data.
        // Laat de termijn openstaan tot de eerste waargenomen koers op of na
        // de plandatum beschikbaar is (bij een weekend doorgaans maandag).
        plan.blockedAt = due.toISOString();
        break;
      }
      plan.lastRun = due.toISOString();
      cursor = due;
    }
  }
  if (created.length) {
    // dubbele uitvoeringen voorkomen (zelfde plan+maand)
    const existing = new Set(txs.map(t => t.id));
    const fresh = created.filter(t => !existing.has(t.id));
    txs.push(...fresh);
    saveTransactions(txs);
    saveDcaPlans(plans);
    return fresh;
  }
  saveDcaPlans(plans);
  return [];
}

/** Statistieken van een plan: wat hebben de DCA-transacties opgeleverd? */
function dcaPlanStats(plan, txs) {
  const mine = txs.filter(t => String(t.id).startsWith(`dca-${plan.id}-`));
  const invested = mine.reduce((s, t) => s + t.qty * t.price, 0);
  const qty = mine.reduce((s, t) => s + t.qty, 0);
  const price = MARKET.prices[plan.asset] ? lastPrice(plan.asset) : 0;
  const value = qty * price;
  return { runs: mine.length, invested, qty, value, ret: invested > 0 ? (value / invested - 1) * 100 : 0 };
}

/**
 * Simulatie: wat had dit plan de afgelopen `months` maanden gedaan?
 * Retourneert {fixed} met {invested, value, ret, buys:[{idx, amount}]}.
 */
function simulateDca(assetId, amount, day, months = 12) {
  const prices = MARKET.prices[assetId];
  if (!prices || !isFreshPrice(assetId)) return null;
  const now = new Date();

  const runFixed = () => {
    let qty = 0, invested = 0;
    const buys = [];
    for (let m = months; m >= 1; m--) {
      const d = new Date(now.getFullYear(), now.getMonth() - m, day, 12);
      const dueIdx = dateToIndex(d.toISOString());
      let idx = -1;
      for (let candidate = dueIdx; candidate <= Math.min(HISTORY_DAYS - 1, dueIdx + 7); candidate++) {
        if (isObservedPrice(assetId, candidate)) { idx = candidate; break; }
      }
      const p = idx >= 0 ? prices[idx] : null;
      if (!p || p <= 0) continue;
      const amt = amount;
      qty += amt / p;
      invested += amt;
      buys.push({ idx, amount: amt, mult: 1 });
    }
    const value = qty * prices[HISTORY_DAYS - 1];
    return { invested, value, ret: invested > 0 ? (value / invested - 1) * 100 : 0, buys };
  };
  const fixed = runFixed();
  return fixed.buys.length ? { fixed } : null;
}
