import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListBrands,
  useCreateBrand,
  useUpdateBrand,
  useDeleteBrand,
  useApplyBrandDiscount,
  getListBrandsQueryKey,
  getListProductsQueryKey,
} from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DeleteButton } from "@/components/ui/delete-confirm";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Plus, Pencil, Tag, Percent, AlertTriangle, ArrowLeft } from "lucide-react";

interface Brand { id: number; name: string; discount?: number | null; saleDiscount?: number | null; productCount?: number }

const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100) / 100}%`);

/** «خصم 30%» / «إضافة 5%» — an addition is stored as a negative discount. */
const signedPct = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n < 0 ? `إضافة ${pct(-n)}` : `خصم ${pct(n)}`;

/**
 * A discount % with a خصم/إضافة switch. Emits a signed number (addition = negative),
 * or null while empty. Keeps its own text, so mount it with a `key` per record.
 */
function SignedPercentField({ name, hint, value, onChange, autoFocus }: {
  name: string; hint: string; value: number | null; onChange: (v: number | null) => void; autoFocus?: boolean;
}) {
  const [add, setAdd] = useState((value ?? 0) < 0);
  const [text, setText] = useState(value === null ? "" : String(Math.abs(value)));
  const emit = (t: string, isAdd: boolean) => {
    const n = parseFloat(t);
    onChange(Number.isNaN(n) ? null : isAdd && n !== 0 ? -n : n);
  };
  return (
    <div className="space-y-1">
      <Label>{add ? "إضافة" : "خصم"} الماركة {name} %</Label>
      <div className="flex gap-2">
        <Input
          autoFocus={autoFocus}
          inputMode="decimal"
          className="h-10 min-w-0 flex-1 text-base font-bold"
          aria-label={`نسبة ${name}`}
          placeholder="مثلاً 30"
          value={text}
          onChange={(e) => {
            const t = e.target.value;
            if (!/^\d*\.?\d*$/.test(t)) return; // the sign comes from the switch
            setText(t);
            emit(t, add);
          }}
        />
        <div className="flex shrink-0 rounded-md border p-0.5" role="group" aria-label={`نوع نسبة ${name}`}>
          {[false, true].map((isAdd) => (
            <Button key={String(isAdd)} type="button" size="sm" variant={add === isAdd ? "default" : "ghost"} aria-pressed={add === isAdd}
              className="h-8" onClick={() => { setAdd(isAdd); emit(text, isAdd); }}>
              {isAdd ? "إضافة" : "خصم"}
            </Button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

const TRADE_HINT = "اللي الشركة بتديهولك — بيحسب التكلفة من سعر الليستة";
const SALE_HINT = "اللي هتبيع بيه — بيحسب سعر البيع من سعر الليستة";
const validPct = (n: number | null) => n !== null && n < 100;

/**
 * «تعديل الخصم»: set the brand's trade and/or selling discount once → preview every
 * product (cost, selling price, margin) → apply to all (or the ticked ones). Each
 * discount has its own switch, so changing the cost never rewrites selling prices.
 */
function BrandDiscountDialog({ brand, onClose }: { brand: Brand | null; onClose: () => void }) {
  const qc = useQueryClient();
  const apply = useApplyBrandDiscount();
  const [trade, setTrade] = useState<number | null>(null);
  const [sale, setSale] = useState<number | null>(null);
  const [useTrade, setUseTrade] = useState(false);
  const [useSale, setUseSale] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!brand) return;
    setTrade(brand.discount ?? null);
    setSale(brand.saleDiscount ?? null);
    setUseTrade(false);
    setUseSale(false);
    setPreview(null);
  }, [brand]);

  const invalid = (useTrade && !validPct(trade)) || (useSale && !validPct(sale));
  const changes = {
    ...(useTrade && trade !== null ? { discount: trade } : {}),
    ...(useSale && sale !== null ? { saleDiscount: sale } : {}),
  };
  const changesKey = JSON.stringify(changes);

  // Live preview while typing (dry run — nothing is saved).
  useEffect(() => {
    if (!brand || invalid) return;
    let alive = true;
    const first = preview?.brandId !== brand.id;
    const t = setTimeout(async () => {
      try {
        const r: any = await apply.mutateAsync({ id: brand.id, data: { ...changes, dryRun: true } });
        if (!alive) return;
        setPreview({ ...r, key: changesKey });
        // First preview ticks every eligible product; later ones keep the user's ticks.
        if (first) setPicked(new Set(r.items.filter((i: any) => !i.skipped).map((i: any) => i.id)));
      } catch { /* invalid value while typing */ }
    }, 250);
    return () => { alive = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brand, changesKey, invalid]);

  const items: any[] = preview?.items || [];
  const eligible = items.filter((i) => !i.skipped);
  const changed = eligible.filter((i) => picked.has(i.id) && (i.oldDiscount !== i.newDiscount || i.oldCost !== i.newCost || i.oldSaleDiscount !== i.newSaleDiscount || i.sellingPrice !== i.newSellingPrice));
  const allPicked = eligible.length > 0 && eligible.every((i) => picked.has(i.id));

  const save = async () => {
    if (!brand) return;
    try {
      const r: any = await apply.mutateAsync({ id: brand.id, data: { ...changes, productIds: [...picked] } });
      qc.invalidateQueries({ queryKey: getListBrandsQueryKey() });
      qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
      toast.success(`تم تعديل خصم ${brand.name} على ${r.updated} صنف`);
      onClose();
    } catch (e: any) {
      toast.error(e?.data?.error || "حدث خطأ، حاول مرة أخرى");
    }
  };

  return (
    <Dialog open={!!brand} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] w-[96vw] max-w-5xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Percent className="h-5 w-5" />خصم ماركة {brand?.name}</DialogTitle>
        </DialogHeader>

        {brand && (
          <div key={brand.id} className="grid gap-3 sm:grid-cols-2">
            {[
              { name: "تجاري", hint: TRADE_HINT, value: trade, set: setTrade, on: useTrade, setOn: setUseTrade, label: "طبّقه على تكلفة الأصناف" },
              { name: "بيع", hint: SALE_HINT, value: sale, set: setSale, on: useSale, setOn: setUseSale, label: "طبّقه على سعر بيع الأصناف" },
            ].map((f, i) => (
              <div key={f.name} className={cn("space-y-2 rounded-lg border p-3", f.on && "border-primary/50 bg-primary/5")}>
                <SignedPercentField name={f.name} hint={f.hint} value={i === 0 ? brand.discount ?? null : brand.saleDiscount ?? null} autoFocus={i === 0}
                  onChange={(v) => { f.set(v); f.setOn(true); }} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={f.on} onChange={(e) => f.setOn(e.target.checked)} />{f.label}
                </label>
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          التعديل بيتطبق على الأصناف المتعلّم عليها بس، والفواتير القديمة مش بتتغير. تطبيق خصم البيع بيستبدل أي سعر بيع مكتوب بالإيد على الأصناف دي.
        </p>

        {!preview ? (
          <div className="p-8 text-center text-muted-foreground">جاري التحميل...</div>
        ) : (
          <>
            <Table className="w-full text-sm">
              <thead className="bg-muted/50">
                <tr className="text-right">
                  <th className="w-10 p-2.5">
                    <input type="checkbox" aria-label="تحديد الكل" checked={allPicked} onChange={(e) => setPicked(e.target.checked ? new Set(eligible.map((i) => i.id)) : new Set())} />
                  </th>
                  <th className="p-2.5">الصنف</th>
                  <th className="p-2.5 text-left">سعر الليستة</th>
                  <th className="p-2.5 text-center">تجاري</th>
                  <th className="p-2.5 text-left">التكلفة</th>
                  <th className="p-2.5 text-center">بيع</th>
                  <th className="p-2.5 text-left">سعر البيع</th>
                  <th className="p-2.5 text-center">هامش الربح</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const on = picked.has(it.id);
                  const show = on && !it.skipped;
                  return (
                    <tr key={it.id} className={cn("border-b", (!on || it.skipped) && "text-muted-foreground")}>
                      <td className="p-2.5">
                        <input type="checkbox" aria-label={`تطبيق على ${it.nameAr}`} disabled={it.skipped} checked={on && !it.skipped}
                          onChange={(e) => setPicked((prev) => { const n = new Set(prev); e.target.checked ? n.add(it.id) : n.delete(it.id); return n; })} />
                      </td>
                      <td className="p-2.5">
                        <div className="font-medium">{it.nameAr}</div>
                        {it.skipped && <div className="text-[11px] text-amber-700 dark:text-amber-400">من غير سعر ليستة — مش هيتغير</div>}
                      </td>
                      <td className="p-2.5 text-left tabular-nums">{it.listPrice ? formatCurrency(it.listPrice) : "—"}</td>
                      <td className="p-2.5 text-center whitespace-nowrap tabular-nums" dir="ltr">
                        {show && it.oldDiscount !== it.newDiscount ? <>{pct(it.oldDiscount)} → <b>{pct(it.newDiscount)}</b></> : pct(it.oldDiscount)}
                      </td>
                      <td className="p-2.5 text-left whitespace-nowrap tabular-nums">
                        {show && it.oldCost !== it.newCost ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-muted-foreground line-through">{formatCurrency(it.oldCost)}</span>
                            <ArrowLeft className="h-3 w-3" />
                            <b>{formatCurrency(it.newCost)}</b>
                          </span>
                        ) : formatCurrency(it.oldCost)}
                      </td>
                      <td className="p-2.5 text-center whitespace-nowrap tabular-nums" dir="ltr">
                        {show && it.oldSaleDiscount !== it.newSaleDiscount ? <>{pct(it.oldSaleDiscount)} → <b>{pct(it.newSaleDiscount)}</b></> : pct(it.oldSaleDiscount)}
                      </td>
                      <td className="p-2.5 text-left whitespace-nowrap tabular-nums">
                        {show && it.sellingPrice !== it.newSellingPrice ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-muted-foreground line-through">{formatCurrency(it.sellingPrice)}</span>
                            <ArrowLeft className="h-3 w-3" />
                            <b>{formatCurrency(it.newSellingPrice)}</b>
                          </span>
                        ) : formatCurrency(it.sellingPrice)}
                      </td>
                      <td className="p-2.5 text-center whitespace-nowrap tabular-nums" dir="ltr">
                        {show && it.oldMargin !== it.newMargin ? (
                          <>{pct(it.oldMargin)} → <b className={it.newMargin < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}>{pct(it.newMargin)}</b></>
                        ) : pct(it.oldMargin)}
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr><td colSpan={8} className="p-8 text-center text-muted-foreground">مفيش أصناف على الماركة دي لسه — الخصم هيتحفظ ويتحط تلقائي على أي صنف جديد ليها</td></tr>
                )}
              </tbody>
            </Table>
            {preview.skippedCount > 0 && (
              <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                {preview.skippedCount} صنف من غير سعر ليستة، فمش هيتغيروا. سجّل سعر الليستة من صفحة المنتجات لو عايز الخصم يتطبق عليهم.
              </p>
            )}
          </>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <p className="text-sm text-muted-foreground">
            {preview ? <>هيتعدل <b className="text-foreground">{changed.length}</b> صنف من {items.length}</> : null}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>إلغاء</Button>
            <Button onClick={save} disabled={!preview || preview.key !== changesKey || apply.isPending || invalid || changesKey === "{}"}>
              تطبيق
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** الماركات tab: name, brand discount %, product count, and the one-step discount change. */
export function BrandsTab() {
  const qc = useQueryClient();
  const { data, isLoading } = useListBrands({ query: { queryKey: getListBrandsQueryKey() } });
  const create = useCreateBrand();
  const update = useUpdateBrand();
  const del = useDeleteBrand();
  const items = useMemo(() => ((data as Brand[]) || []), [data]);

  const [showAdd, setShowAdd] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [form, setForm] = useState<{ name: string; discount: number | null; saleDiscount: number | null }>({ name: "", discount: null, saleDiscount: null });
  const [discountBrand, setDiscountBrand] = useState<Brand | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: getListBrandsQueryKey() });

  const openAdd = () => { setEditId(null); setForm({ name: "", discount: null, saleDiscount: null }); setShowAdd(true); };
  const openEdit = (b: Brand) => { setEditId(b.id); setForm({ name: b.name || "", discount: null, saleDiscount: null }); setShowAdd(true); };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error("الاسم مطلوب"); return; }
    if ((form.discount ?? 0) >= 100 || (form.saleDiscount ?? 0) >= 100) { toast.error("نسبة الخصم لازم تكون أقل من 100"); return; }
    try {
      if (editId) {
        // Editing the name only; the discount change goes through «تعديل الخصم» so it reaches the products.
        await update.mutateAsync({ id: editId, data: { name: form.name.trim() } });
        toast.success("تم تعديل الماركة");
      } else {
        await create.mutateAsync({ data: { name: form.name.trim(), discount: form.discount, saleDiscount: form.saleDiscount } });
        toast.success("تم إضافة الماركة");
      }
      invalidate();
      setShowAdd(false);
    } catch {
      toast.error("حدث خطأ، حاول مرة أخرى");
    }
  };

  return (
    <div className="space-y-4">
      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{editId ? "تعديل الماركة" : "إضافة ماركة"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>الاسم *</Label><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} /></div>
            {!editId && (
              <>
                <SignedPercentField name="تجاري" hint={TRADE_HINT} value={null} onChange={(v) => setForm((f) => ({ ...f, discount: v }))} />
                <SignedPercentField name="بيع" hint={SALE_HINT} value={null} onChange={(v) => setForm((f) => ({ ...f, saleDiscount: v }))} />
              </>
            )}
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setShowAdd(false)}>إلغاء</Button>
            <Button onClick={handleSave} disabled={create.isPending || update.isPending}>حفظ</Button>
          </div>
        </DialogContent>
      </Dialog>

      <BrandDiscountDialog brand={discountBrand} onClose={() => setDiscountBrand(null)} />

      <div className="flex items-center justify-end">
        <Button onClick={openAdd}><Plus className="ml-2 h-4 w-4" />إضافة ماركة</Button>
      </div>

      <Card><CardContent className="p-0">
        <Table className="w-full text-sm">
          <thead className="bg-muted/50">
            <tr className="text-right">
              <th className="p-3">الماركة</th>
              <th className="p-3 text-center">تجاري</th>
              <th className="p-3 text-center">بيع</th>
              <th className="p-3 text-center">عدد الأصناف</th>
              <th className="w-48 p-3"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">جاري التحميل...</td></tr> :
              items.map((b) => (
                <tr key={b.id} className="nav-hover border-b">
                  <td className="p-3 font-medium">{b.name}</td>
                  <td className="p-3 text-center font-semibold tabular-nums">{signedPct(b.discount)}</td>
                  <td className="p-3 text-center font-semibold tabular-nums">{signedPct(b.saleDiscount)}</td>
                  <td className="p-3 text-center text-muted-foreground tabular-nums">{b.productCount ?? 0}</td>
                  <td className="p-3">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => setDiscountBrand(b)} title="تغيير خصم كل أصناف الماركة مرة واحدة">
                        <Percent className="h-3.5 w-3.5" />تعديل الخصم
                      </Button>
                      <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => openEdit(b)} title="تعديل"><Pencil className="h-4 w-4" /></Button>
                      <DeleteButton entity="brands" id={b.id} label={`الماركة «${b.name}»`} onDelete={async () => { await del.mutateAsync({ id: b.id }); invalidate(); toast.success("تم حذف الماركة"); }} />
                    </div>
                  </td>
                </tr>
              ))}
            {!isLoading && items.length === 0 && (
              <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">
                <Tag className="mx-auto mb-2 h-10 w-10 opacity-30" />لا توجد ماركات
              </td></tr>
            )}
          </tbody>
        </Table>
      </CardContent></Card>
    </div>
  );
}
