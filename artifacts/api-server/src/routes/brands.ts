import { Router } from "express";
import db from "../lib/db.js";
import { performDelete } from "../lib/deletion.js";

const router = Router();
const r2 = (n: number) => Math.round(n * 100) / 100;

const BRAND_SELECT = `
  SELECT b.*, (SELECT COUNT(*) FROM products p WHERE p.brandId = b.id) as productCount
  FROM brands b`;

const discountOrNull = (v: any) => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n < 100 ? r2(n) : undefined; // undefined = invalid
};

router.get("/brands", (_req, res) => {
  res.json(db.prepare(`${BRAND_SELECT} ORDER BY b.name`).all());
});

router.post("/brands", (req, res) => {
  const { name, nameEn } = req.body;
  if (!name) return res.status(400).json({ error: "الاسم مطلوب" });
  const discount = discountOrNull(req.body.discount);
  if (discount === undefined) return res.status(400).json({ error: "نسبة الخصم غير صحيحة" });
  const r = db.prepare("INSERT INTO brands (name, nameEn, discount) VALUES (?, ?, ?)").run(name, nameEn || null, discount);
  res.status(201).json(db.prepare(`${BRAND_SELECT} WHERE b.id = ?`).get(r.lastInsertRowid));
});

router.patch("/brands/:id", (req, res) => {
  const id = Number(req.params.id);
  const { name, nameEn } = req.body;
  const has = Object.prototype.hasOwnProperty.call(req.body, "discount");
  const discount = has ? discountOrNull(req.body.discount) : null;
  if (discount === undefined) return res.status(400).json({ error: "نسبة الخصم غير صحيحة" });
  db.prepare("UPDATE brands SET name = COALESCE(?, name), nameEn = COALESCE(?, nameEn) WHERE id = ?").run(name || null, nameEn !== undefined ? nameEn : null, id);
  if (has) db.prepare("UPDATE brands SET discount = ? WHERE id = ?").run(discount, id);
  res.json(db.prepare(`${BRAND_SELECT} WHERE b.id = ?`).get(id));
});

/**
 * Change the supplier discount of a whole brand at once (e.g. the company raised
 * it from 20% to 25%). For every chosen product of the brand:
 *   supplierDiscount = discount
 *   netPurchasePrice = listPrice × (1 − discount/100)
 *   trueCost         = netPurchasePrice + extraCost
 * Selling prices are NOT touched. Products without a list price are skipped
 * (their cost was entered directly; recomputing would zero it). Past invoices keep
 * the cost they were sold at (sales_invoice_items.costAtSale).
 * `dryRun: true` returns the preview without saving.
 */
router.post("/brands/:id/apply-discount", (req, res) => {
  const id = Number(req.params.id);
  const brand = db.prepare("SELECT * FROM brands WHERE id = ?").get(id) as any;
  if (!brand) return res.status(404).json({ error: "غير موجود" });
  const discount = discountOrNull(req.body?.discount);
  if (discount === undefined || discount === null) return res.status(400).json({ error: "اكتب نسبة خصم صحيحة (أقل من 100)" });
  const dryRun = !!req.body?.dryRun;
  const only: number[] | null = Array.isArray(req.body?.productIds) ? req.body.productIds.map(Number) : null;

  const products = db.prepare(`
    SELECT id, nameAr, sku, listPrice, supplierDiscount, netPurchasePrice, extraCost, trueCost, sellingPrice, isActive
    FROM products WHERE brandId = ? ORDER BY nameAr
  `).all(id) as any[];

  const items = products.map((p) => {
    const skipped = !(p.listPrice > 0);
    const net = skipped ? p.netPurchasePrice : r2(p.listPrice * (1 - discount / 100));
    const cost = skipped ? p.trueCost : r2(net + (p.extraCost || 0));
    const margin = (c: number) => (p.sellingPrice > 0 ? r2(((p.sellingPrice - c) / p.sellingPrice) * 100) : 0);
    return {
      id: p.id, nameAr: p.nameAr, sku: p.sku, isActive: !!p.isActive,
      listPrice: p.listPrice, sellingPrice: p.sellingPrice,
      oldDiscount: p.supplierDiscount, newDiscount: skipped ? p.supplierDiscount : discount,
      oldCost: p.trueCost, newCost: cost, newNetPurchasePrice: net,
      oldMargin: margin(p.trueCost), newMargin: margin(cost),
      skipped, selected: !skipped && (!only || only.includes(p.id)),
    };
  });

  let updated = 0;
  if (!dryRun) {
    const upd = db.prepare(`
      UPDATE products SET supplierDiscount = ?, netPurchasePrice = ?, trueCost = ?, updatedAt = datetime('now')
      WHERE id = ? AND brandId = ?
    `);
    db.exec("BEGIN");
    try {
      for (const it of items) {
        if (!it.selected) continue;
        upd.run(discount, it.newNetPurchasePrice, it.newCost, it.id, id);
        updated++;
      }
      db.prepare("UPDATE brands SET discount = ? WHERE id = ?").run(discount, id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  res.json({
    brandId: id,
    discount,
    dryRun,
    updated,
    skippedCount: items.filter((i) => i.skipped).length,
    items,
  });
});

// Refuses (with a friendly message) when the brand is still used by products.
router.delete("/brands/:id", (req, res) => {
  const err = performDelete("brands", Number(req.params.id));
  if (err === "غير موجود") return res.status(404).json({ error: err });
  if (err) return res.status(400).json({ error: err });
  res.json({ success: true });
});

export default router;
