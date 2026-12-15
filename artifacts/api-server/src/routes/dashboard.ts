import { Router } from "express";
import db from "../lib/db.js";
import { dailyProfit, firstActivityDate, sumDays } from "../lib/daily-profit.js";

const router = Router();

router.get("/dashboard/summary", (_req, res) => {
  const today = new Date().toISOString().split("T")[0];

  // cash = money actually collected today (incl. partial payments on credit sales);
  // credit = amount still owed today. cash + credit = total, so the tiles reconcile.
  const todayInvoices = db.prepare(`
    SELECT
      COUNT(*) as count,
      COALESCE(SUM(total), 0) as total,
      COALESCE(SUM(paidAmount), 0) as cash,
      COALESCE(SUM(remainingAmount), 0) as credit
    FROM sales_invoices
    WHERE status NOT IN ('draft','cancelled','amended') AND date(createdAt) = ?
  `).get(today) as any;

  // Sum of POSITIVE per-customer balances, using the SAME formula as /debts/customers
  // (opening balance + unpaid invoices + account-settled returns − recorded payments).
  const totalReceivables = db.prepare(`
    SELECT COALESCE(SUM(bal), 0) as total FROM (
      SELECT (
        COALESCE(c.openingBalance, 0)
        + COALESCE((SELECT SUM(si.remainingAmount) FROM sales_invoices si WHERE si.customerId = c.id AND si.status IN ('finalized','partially_paid','credit','paid')), 0)
        + COALESCE((SELECT SUM(r.netAmount) FROM returns r WHERE r.customerId = c.id AND r.settlementType = 'account'), 0)
        - COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.customerId = c.id), 0)
      ) as bal
      FROM customers c WHERE c.isActive = 1
    ) WHERE bal > 0
  `).get() as any;

  const totalPayables = db.prepare(`
    SELECT COALESCE(SUM(bal), 0) as total FROM (
      SELECT (
        COALESCE(s.openingBalance, 0)
        + COALESCE((SELECT SUM(pi.remainingAmount) FROM purchase_invoices pi WHERE pi.supplierId = s.id AND pi.status IN ('finalized','partially_paid','credit','paid')), 0)
        - COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplierId = s.id), 0)
      ) as bal
      FROM suppliers s WHERE s.isActive = 1
    ) WHERE bal > 0
  `).get() as any;

  const settings = db.prepare("SELECT * FROM settings WHERE id = 1").get() as any;
  const lowStockCount = db.prepare(`
    SELECT COUNT(*) as count FROM products WHERE isActive = 1 AND currentStock <= minStock
  `).get() as any;

  const pendingQuotations = db.prepare(`
    SELECT COUNT(*) as count FROM quotations WHERE status IN ('draft', 'confirmed')
  `).get() as any;

  const stockValue = db.prepare(`
    SELECT COALESCE(SUM(currentStock * trueCost), 0) as value FROM products WHERE isActive = 1
  `).get() as any;

  // Today's profit — same per-day formula as the profit log below.
  const todayProfit = dailyProfit(today, today)[0];

  res.json({
    todayProfit: todayProfit?.profit || 0,
    todayProfitMargin: todayProfit?.margin || 0,
    todayExpenses: todayProfit?.expenses || 0,
    todayNetProfit: todayProfit?.netProfit || 0,
    todayZeroCostLines: todayProfit?.zeroCostLines || 0,
    todaySales: todayInvoices.total || 0,
    todayCash: todayInvoices.cash || 0,
    todayCredit: todayInvoices.credit || 0,
    todayInvoicesCount: todayInvoices.count || 0,
    totalReceivables: totalReceivables.total || 0,
    totalPayables: totalPayables.total || 0,
    lowStockCount: lowStockCount.count || 0,
    pendingQuotations: pendingQuotations.count || 0,
    stockValue: stockValue.value || 0,
  });
});

// «سجل الأرباح»: profit of every day from the first day the shop used the system
// (or a narrower dateFrom/dateTo). Days with no sales, returns or expenses are omitted.
router.get("/dashboard/profit-log", (req, res) => {
  const { dateFrom, dateTo } = req.query as any;
  const isDate = (v: any) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const today = new Date().toISOString().split("T")[0];
  const firstDate = firstActivityDate();
  const from = isDate(dateFrom) ? dateFrom : firstDate || today;
  const to = isDate(dateTo) ? dateTo : today;
  const days = dailyProfit(from, to);
  res.json({ firstDate, dateFrom: from, dateTo: to, days, totals: sumDays(days) });
});

router.get("/dashboard/recent-invoices", (_req, res) => {
  const invoices = db.prepare(`
    SELECT si.*, c.name as customerName, cr.name as craftsmanName
    FROM sales_invoices si
    LEFT JOIN customers c ON si.customerId = c.id
    LEFT JOIN craftsmen cr ON si.craftsmanId = cr.id
    WHERE si.status != 'draft'
    ORDER BY si.createdAt DESC
  `).all();
  res.json(invoices);
});

router.get("/dashboard/recent-quotations", (_req, res) => {
  const quotations = db.prepare(`
    SELECT q.*, c.name as customerName, cr.name as craftsmanName
    FROM quotations q
    LEFT JOIN customers c ON q.customerId = c.id
    LEFT JOIN craftsmen cr ON q.craftsmanId = cr.id
    ORDER BY q.createdAt DESC LIMIT 10
  `).all();
  res.json(quotations);
});

router.get("/dashboard/low-stock", (_req, res) => {
  const products = db.prepare(`
    SELECT p.*, c.name as categoryName, b.name as brandName, s.name as supplierName, u.name as unitName,
    CASE WHEN p.currentStock <= p.minStock THEN 1 ELSE 0 END as isLowStock
    FROM products p
    LEFT JOIN categories c ON p.categoryId = c.id
    LEFT JOIN brands b ON p.brandId = b.id
    LEFT JOIN suppliers s ON p.supplierId = s.id
    LEFT JOIN units u ON p.unitId = u.id
    WHERE p.isActive = 1 AND p.currentStock <= p.minStock
    ORDER BY p.currentStock ASC
  `).all();
  res.json(products);
});

export default router;
