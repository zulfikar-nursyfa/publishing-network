import "server-only";

// Highest level first: a site that jumps straight past its limit gets one "limit reached" alert.
const BUDGET_LEVELS = [1, 0.8];

const usd = (value) => `$${value.toFixed(2)}`;

function rows({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

function budgetAlert({ key, websiteId, label, spent, limit, path }) {
  const level = BUDGET_LEVELS.find((share) => limit > 0 && spent >= limit * share);
  if (!level) return [];
  const blocked = level === 1 ? " New AI calls are blocked until next month or a higher limit." : "";
  return [
    {
      key: `${key}:${level * 100}`,
      website_id: websiteId,
      kind: "budget",
      message: `${label}: estimated AI spend ${usd(spent)} of the ${usd(limit)} monthly limit (${Math.round((spent / limit) * 100)}%).${blocked}`,
      path,
    },
  ];
}

/** AI spend at 80% or 100% of a monthly website or network limit. */
export async function findBudgetAlerts(db, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const [sites, network, spend] = await Promise.all([
    db.from("websites").select("id, name, monthly_ai_budget_usd").is("archived_at", null).eq("alerts_muted", false),
    db.from("network_settings").select("monthly_ai_budget_usd").single(),
    db.from("website_ai_spend").select("website_id, estimated_cost_usd, reserved_cost_usd"),
  ]).then((results) => results.map(rows));

  const spendBySite = new Map(
    spend.map((row) => [row.website_id, Number(row.estimated_cost_usd) + Number(row.reserved_cost_usd)]),
  );
  const alerts = [];

  for (const site of sites) {
    alerts.push(
      ...budgetAlert({
        key: `budget:${site.id}:${month}`,
        websiteId: site.id,
        label: site.name,
        spent: spendBySite.get(site.id) ?? 0,
        limit: Number(site.monthly_ai_budget_usd),
        path: `/websites/${site.id}`,
      }),
    );
  }
  if (network.monthly_ai_budget_usd !== null) {
    alerts.push(
      ...budgetAlert({
        key: `budget:network:${month}`,
        websiteId: null,
        label: "Whole network",
        spent: [...spendBySite.values()].reduce((sum, value) => sum + value, 0),
        limit: Number(network.monthly_ai_budget_usd),
        path: "/network",
      }),
    );
  }

  return alerts;
}
