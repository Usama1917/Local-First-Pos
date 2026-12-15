import db from "./db.js";

/**
 * Profit per calendar day. Same money rules as the profit report
 * (routes/reports.ts computeProfit) and the per-invoice profit
 * (lib/invoice-profit.ts), grouped by day:
 *
 *   revenue    = invoice totals − returned goods + exchange items      (returns count on the day they happen)
 *   cost       = cost at sale − restocked returns' cost + exchange items' cost
 *   profit     = revenue − cost − craftsman commission                 («صافي ربح المبيعات»)
 *   netProfit  = profit − that day's operating expenses                («بعد المصروفات»)
 *
 * Dates use date(createdAt) like the dashboard's other «today» figures.
 */
const LIVE = "si.status NOT IN ('draft','cancelled','amended')";
const r2 = (n: number) => Math.round((n || 0) * 100) / 100;

export interface DayProfit {
  date: string;
  invoiceCount: number;
  revenue: number;
  cost: number;
  commission: number;
  profit: number;
  expenses: number;
  netProfit: number;
  margin: number;
  zeroCostLines: number;
}

export function dailyProfit(from: string, to: string): DayProfit[] {
  const inv = db.prepare(`
    SELECT date(si.createdAt) as d, COUNT(*) as n,
           COALESCE(SUM(si.total), 0) as revenue,
           COALESCE(SUM(si.craftsmanCommission), 0) as commission
    FROM sales_invoices si
    WHERE ${LIVE} AND date(si.createdAt) BETWEEN ? AND ?
    GROUP BY d
  `).all(from, to) as any[];

  const sold = db.prepare(`
    SELECT date(si.createdAt) as d,
           COALESCE(SUM(sii.quantity * COALESCE(sii.costAtSale, p.trueCost, 0)), 0) as cost,
           COUNT(CASE WHEN COALESCE(sii.costAtSale, p.trueCost, 0) <= 0 THEN 1 END) as zeroCostLines
    FROM sales_invoice_items sii
    JOIN sales_invoices si ON sii.invoiceId = si.id
    LEFT JOIN products p ON sii.productId = p.id
    WHERE ${LIVE} AND date(si.createdAt) BETWEEN ? AND ?
    GROUP BY d
  `).all(from, to) as any[];

  const ret = db.prepare(`
    SELECT date(r.createdAt) as d,
      COALESCE(SUM(CASE WHEN ri.kind = 'returned' THEN ri.total ELSE 0 END), 0) as returnedRevenue,
      COALESCE(SUM(CASE WHEN ri.kind = 'new' THEN ri.total ELSE 0 END), 0) as exchangeRevenue,
      COALESCE(SUM(CASE WHEN ri.kind = 'returned' AND ri.restock = 1
                        THEN ri.quantity * COALESCE(ri.costAtSale, p.trueCost, 0) ELSE 0 END), 0) as recoveredCost,
      COALESCE(SUM(CASE WHEN ri.kind = 'new'
                        THEN ri.quantity * COALESCE(ri.costAtSale, p.trueCost, 0) ELSE 0 END), 0) as exchangeCost
    FROM return_items ri
    JOIN returns r ON ri.returnId = r.id
    LEFT JOIN products p ON ri.productId = p.id
    WHERE date(r.createdAt) BETWEEN ? AND ?
    GROUP BY d
  `).all(from, to) as any[];

  const exp = db.prepare(`
    SELECT date as d, COALESCE(SUM(amount), 0) as total
    FROM expenses WHERE date BETWEEN ? AND ?
    GROUP BY date
  `).all(from, to) as any[];

  const days = new Map<string, any>();
  const day = (d: string) => {
    if (!days.has(d)) {
      days.set(d, { n: 0, revenue: 0, commission: 0, cost: 0, zero: 0, returnedRevenue: 0, exchangeRevenue: 0, recoveredCost: 0, exchangeCost: 0, expenses: 0 });
    }
    return days.get(d);
  };
  for (const r of inv) Object.assign(day(r.d), { n: r.n, revenue: r.revenue, commission: r.commission });
  for (const r of sold) Object.assign(day(r.d), { cost: r.cost, zero: r.zeroCostLines });
  for (const r of ret) Object.assign(day(r.d), r, { d: undefined });
  for (const r of exp) day(r.d).expenses = r.total;

  return [...days.entries()]
    .sort(([a], [b]) => b.localeCompare(a)) // newest first
    .map(([date, x]) => {
      const revenue = x.revenue - x.returnedRevenue + x.exchangeRevenue;
      const cost = x.cost - x.recoveredCost + x.exchangeCost;
      const profit = revenue - cost - x.commission;
      return {
        date,
        invoiceCount: x.n,
        revenue: r2(revenue),
        cost: r2(cost),
        commission: r2(x.commission),
        profit: r2(profit),
        expenses: r2(x.expenses),
        netProfit: r2(profit - x.expenses),
        margin: revenue > 0 ? r2((profit / revenue) * 100) : 0,
        zeroCostLines: x.zero,
      };
    });
}

/** First day the shop recorded anything that affects profit (sale, return or expense). */
export function firstActivityDate(): string | null {
  const row = db.prepare(`
    SELECT MIN(d) as d FROM (
      SELECT MIN(date(createdAt)) as d FROM sales_invoices WHERE status NOT IN ('draft','cancelled','amended')
      UNION ALL SELECT MIN(date(createdAt)) FROM returns
      UNION ALL SELECT MIN(date) FROM expenses
    )
  `).get() as any;
  return row?.d || null;
}

export function sumDays(days: DayProfit[]) {
  const s = (k: keyof DayProfit) => r2(days.reduce((t, d) => t + (Number(d[k]) || 0), 0));
  const revenue = s("revenue");
  const profit = s("profit");
  return {
    dayCount: days.length,
    invoiceCount: days.reduce((t, d) => t + d.invoiceCount, 0),
    revenue,
    cost: s("cost"),
    commission: s("commission"),
    profit,
    expenses: s("expenses"),
    netProfit: s("netProfit"),
    margin: revenue > 0 ? r2((profit / revenue) * 100) : 0,
    zeroCostLines: days.reduce((t, d) => t + d.zeroCostLines, 0),
  };
}
