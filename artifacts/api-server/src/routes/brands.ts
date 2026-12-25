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
  const saleDiscount = discountOrNull(req.body.saleDiscount);
  if (discount === undefined || saleDiscount === undefined) return res.status(400).json({ error: "نسبة الخصم غير صحيحة" });
  const r = db.prepare("INSERT INTO brands (name, nameEn, discount, saleDiscount) VALUES (?, ?, ?, ?)").run(name, nameEn || null, discount, saleDiscount);
  res.status(201).json(db.prepare(`${BRAND_SELECT} WHERE b.id = ?`).get(r.lastInsertRowid));
});

router.patch("/brands/:id", (req, res) => {
  const id = Number(req.params.id);
  const { name, nameEn } = req.body;
  const updates: [string, number | null][] = [];
  for (const key of ["discount", "saleDiscount"]) {
    if (!Object.prototype.hasOwnProperty.call(req.body, key)) continue;
    const v = discountOrNull(req.body[key]);
    if (v === undefined) return res.status(400).json({ error: "نسبة الخصم غير صحيحة" });
    updates.push([key, v]);
  }
  db.prepare("UPDATE brands SET name = COALESCE(?, name), nameEn = COALESCE(?, nameEn) WHERE id = ?").run(name || null, nameEn !== undefined ? nameEn : null, id);
  for (const [key, v] of updates) db.prepare(`UPDATE brands SET ${key} = ? WHERE id = ?`).run(v, id);
  res.json(db.prepare(`${BRAND_SELECT} WHERE b.id = ?`).get(id));
});

/**
 * Change the discounts of a whole brand at once. Both are % off the list price and
 * a negative one is an addition. Each is optional; an omitted one changes nothing.
 *   discount (تجاري)  → supplierDiscount, netPurchasePrice = list × (1 − d/100), trueCost = net + extraCost
 *   saleDiscount (بيع) → saleDiscount, sellingPrice = list × (1 − s/100)
 * Products without a list price are skipped (recomputing would zero them). Past
 * invoices keep the price and cost they were sold at.
 * `dryRun: true` returns the preview without saving.
 */
router.post("/brands/:id/apply-discount", (req, res) => {
  const id = Number(req.params.id);
  const brand = db.prepare("SELECT * FROM brands WHERE id = ?").get(id) as any;
  if (!brand) return res.status(404).json({ error: "غير موجود" });
  const discount = discountOrNull(req.body?.discount);
  const saleDiscount = discountOrNull(req.body?.saleDiscount);
  const dryRun = !!req.body?.dryRun;
  if (discount === undefined || saleDiscount === undefined || (!dryRun && discount === null && saleDiscount === null)) {
    return res.status(400).json({ error: "اكتب نسبة خصم صحيحة (أقل من 100)" });
  }
  const only: number[] | null = Array.isArray(req.body?.productIds) ? req.body.productIds.map(Number) : null;

  const products = db.prepare(`
    SELECT id, nameAr, sku, listPrice, supplierDiscount, saleDiscount, netPurchasePrice, extraCost, trueCost, sellingPrice, isActive
    FROM products WHERE brandId = ? ORDER BY nameAr
  `).all(id) as any[];

  const items = products.map((p) => {
    const skipped = !(p.listPrice > 0);
    const setCost = !skipped && discount !== null;
    const setSale = !skipped && saleDiscount !== null;
    const net = setCost ? r2(p.listPrice * (1 - discount / 100)) : p.netPurchasePrice;
    const cost = setCost ? r2(net + (p.extraCost || 0)) : p.trueCost;
    const price = setSale ? r2(p.listPrice * (1 - saleDiscount / 100)) : p.sellingPrice;
    const margin = (sell: number, c: number) => (sell > 0 ? r2(((sell - c) / sell) * 100) : 0);
    return {
      id: p.id, nameAr: p.nameAr, sku: p.sku, isActive: !!p.isActive,
      listPrice: p.listPrice,
      oldDiscount: p.supplierDiscount, newDiscount: setCost ? discount : p.supplierDiscount,
      oldCost: p.trueCost, newCost: cost, newNetPurchasePrice: net,
      oldSaleDiscount: p.saleDiscount, newSaleDiscount: setSale ? saleDiscount : p.saleDiscount,
      sellingPrice: p.sellingPrice, newSellingPrice: price,
      oldMargin: margin(p.sellingPrice, p.trueCost), newMargin: margin(price, cost),
      skipped, selected: !skipped && (!only || only.includes(p.id)),
    };
  });

  let updated = 0;
  if (!dryRun) {
    const upd = db.prepare(`
      UPDATE products SET supplierDiscount = ?, netPurchasePrice = ?, trueCost = ?, saleDiscount = ?, sellingPrice = ?, updatedAt = datetime('now')
      WHERE id = ? AND brandId = ?
    `);
    db.exec("BEGIN");
    try {
      for (const it of items) {
        if (!it.selected) continue;
        upd.run(it.newDiscount, it.newNetPurchasePrice, it.newCost, it.newSaleDiscount, it.newSellingPrice, it.id, id);
        updated++;
      }
      db.prepare("UPDATE brands SET discount = COALESCE(?, discount), saleDiscount = COALESCE(?, saleDiscount) WHERE id = ?").run(discount, saleDiscount, id);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }

  res.json({
    brandId: id,
    discount,
    saleDiscount,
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
