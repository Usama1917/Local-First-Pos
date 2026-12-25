import db from "./db.js";

/**
 * Arabic-tolerant product search. The same word gets typed many ways (أسود/اسود,
 * بوصة/بوصه, ٢/2, 1بوصه/1 بوصة), so both sides are normalised before comparing, and
 * the words may come in any order. A plain LIKE made saved products look missing.
 */
export function normalizeSearch(value: unknown): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640\u200B-\u200F]/g, "") // tashkeel, tatweel, invisible marks
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/(\p{L})(?=\d)|(\d)(?=\p{L})/gu, "$& ") // 1بوصه = 1 بوصه
    .replace(/\s+/g, " ")
    .trim();
}

db.function("search_norm", { deterministic: true }, (v) => normalizeSearch(v));

/**
 * WHERE/ORDER BY pieces for a product search. Needs aliases `p` (products) and `b`
 * (brands, LEFT JOINed). Every word must appear in the name or brand; the code is
 * matched as a whole so a lone "1" doesn't match every SKU. Best matches come first.
 */
export function productSearch(raw: string, barcode: "exact" | "partial") {
  const phrase = normalizeSearch(raw);
  const code = raw.trim();
  const words = phrase.split(" ").filter(Boolean);
  const haystack = "search_norm(p.nameAr || ' ' || COALESCE(p.nameEn, '') || ' ' || COALESCE(b.name, ''))";
  const byName = words.length ? words.map(() => `instr(${haystack}, ?) > 0`).join(" AND ") : "0";
  const byBarcode = barcode === "exact" ? "p.barcode = ?" : "instr(p.barcode, ?) > 0";
  return {
    where: `((${byName}) OR (? <> '' AND instr(search_norm(p.sku), ?) > 0) OR (? <> '' AND ${byBarcode}))`,
    whereParams: [...words, phrase, phrase, code, code],
    orderBy: `CASE WHEN p.barcode = ? OR search_norm(p.sku) = ? THEN 0
      WHEN instr(search_norm(p.nameAr), ?) = 1 THEN 1
      WHEN instr(search_norm(p.nameAr), ?) > 0 THEN 2 ELSE 3 END, p.nameAr`,
    orderParams: [code, phrase, phrase, phrase],
  };
}
