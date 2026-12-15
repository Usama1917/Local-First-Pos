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
import { NumericInput } from "@/components/ui/numeric-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Table } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DeleteButton } from "@/components/ui/delete-confirm";
import { formatCurrency } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Plus, Pencil, Tag, Percent, AlertTriangle, ArrowLeft } from "lucide-react";

interface Brand { id: number; name: string; nameEn?: string | null; discount?: number | null; productCount?: number }

const pct = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${Math.round(n * 100) / 100}%`);

/**
 * «تغيير خصم الماركة»: type the brand's new discount once → preview every product
 * of the brand (old/new cost and margin) → apply to all (or the ticked ones).
 * Selling prices stay as they are; only purchase cost changes.
 */
function BrandDiscountDialog({ brand, onClose }: { brand: Brand | null; onClose: () => void }) {
  const qc = useQueryClient();
  const apply = useApplyBrandDiscount();
  const [discount, setDiscount] = useState(0);
  const [preview, setPreview] = useState<any>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!brand) return;
    setDiscount(brand.discount ?? 0);
    setPreview(null);
  }, [brand]);

  // Live preview while typing (dry run — nothing is saved).
  useEffect(() => {
    if (!brand || !(discount < 100)) return;
    const first = preview?.brandId !== brand.id;
    const t = setTimeout(async () => {
      try {
        const r: any = await apply.mutateAsync({ id: brand.id, data: { discount, dryRun: true } });
        setPreview(r);
        // First preview ticks every eligible product; later ones keep the user's ticks.
        if (first) setPicked(new Set(r.items.filter((i: any) => !i.skipped).map((i: any) => i.id)));
      } catch { /* invalid value while typing */ }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brand, discount]);

  const items: any[] = preview?.items || [];
  const eligible = items.filter((i) => !i.skipped);
  const changed = eligible.filter((i) => picked.has(i.id) && (i.oldDiscount !== i.newDiscount || i.oldCost !== i.newCost));
  const allPicked = eligible.length > 0 && eligible.every((i) => picked.has(i.id));

  const save = async () => {
    if (!brand) return;
    try {
      const r: any = await apply.mutateAsync({ id: brand.id, data: { discount, productIds: [...picked] } });
      qc.invalidateQueries({ queryKey: getListBrandsQueryKey() });
      qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
      toast.success(`تم تعديل خصم ${brand.name} إلى ${pct(discount)} على ${r.updated} صنف`);
      onClose();
    } catch (e: any) {
      toast.error(e?.data?.error || "حدث خطأ، حاول مرة أخرى");
    }
  };

  return (
    <Dialog open={!!brand} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] w-[96vw] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Percent className="h-5 w-5" />خصم ماركة {brand?.name}</DialogTitle>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-4 rounded-lg border bg-muted/30 p-3">
          <div className="space-y-1">
            <Label>نسبة خصم الماركة الجديدة %</Label>
            <NumericInput autoFocus className="h-10 w-32 text-lg font-bold" inputMode="decimal" value={discount} onValue={setDiscount} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <p className="max-w-md text-xs text-muted-foreground">
            الخصم هيتطبق على كل أصناف الماركة اللي متعلّم عليها: صافي الشراء والتكلفة الحقيقية هيتحسبوا تاني من سعر القائمة.
            سعر البيع مش هيتغير، والفواتير القديمة محتفظة بتكلفتها وقت البيع.
          </p>
        </div>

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
                  <th className="p-2.5 text-left">سعر القائمة</th>
                  <th className="p-2.5 text-center">الخصم</th>
                  <th className="p-2.5 text-left">التكلفة</th>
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
                        {it.skipped && <div className="text-[11px] text-amber-700 dark:text-amber-400">من غير سعر قائمة — مش هيتغير</div>}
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
                      <td className="p-2.5 text-left tabular-nums">{formatCurrency(it.sellingPrice)}</td>
                      <td className="p-2.5 text-center whitespace-nowrap tabular-nums" dir="ltr">
                        {show && it.oldMargin !== it.newMargin ? (
                          <>{pct(it.oldMargin)} → <b className={it.newMargin < 0 ? "text-destructive" : "text-emerald-600 dark:text-emerald-400"}>{pct(it.newMargin)}</b></>
                        ) : pct(it.oldMargin)}
                      </td>
                    </tr>
                  );
                })}
                {items.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-muted-foreground">مفيش أصناف على الماركة دي لسه — الخصم هيتحفظ ويتحط تلقائي على أي صنف جديد ليها</td></tr>
                )}
              </tbody>
            </Table>
            {preview.skippedCount > 0 && (
              <p className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                {preview.skippedCount} صنف من غير سعر قائمة، فمش هيتغيروا. سجّل سعر القائمة من صفحة المنتجات لو عايز الخصم يتطبق عليهم.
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
            <Button onClick={save} disabled={!preview || apply.isPending || !(discount < 100)}>
              تطبيق الخصم {pct(discount)}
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
  const [form, setForm] = useState({ name: "", nameEn: "", discount: 0 });
  const [discountBrand, setDiscountBrand] = useState<Brand | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: getListBrandsQueryKey() });

  const openAdd = () => { setEditId(null); setForm({ name: "", nameEn: "", discount: 0 }); setShowAdd(true); };
  const openEdit = (b: Brand) => { setEditId(b.id); setForm({ name: b.name || "", nameEn: b.nameEn || "", discount: b.discount ?? 0 }); setShowAdd(true); };

  const handleSave = async () => {
    if (!form.name.trim()) { toast.error("الاسم مطلوب"); return; }
    if (!(form.discount < 100)) { toast.error("نسبة الخصم لازم تكون أقل من 100"); return; }
    try {
      if (editId) {
        // Editing the name only; the discount change goes through «تعديل الخصم» so it reaches the products.
        await update.mutateAsync({ id: editId, data: { name: form.name.trim(), nameEn: form.nameEn.trim() || undefined } });
        toast.success("تم تعديل الماركة");
      } else {
        await create.mutateAsync({ data: { name: form.name.trim(), nameEn: form.nameEn.trim() || undefined, discount: form.discount || null } });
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
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>{editId ? "تعديل الماركة" : "إضافة ماركة"}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1"><Label>الاسم *</Label><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} /></div>
            <div className="space-y-1"><Label>الاسم بالإنجليزية</Label><Input value={form.nameEn} onChange={(e) => setForm((f) => ({ ...f, nameEn: e.target.value }))} /></div>
            {!editId && (
              <div className="space-y-1">
                <Label>خصم الماركة %</Label>
                <NumericInput inputMode="decimal" value={form.discount} onValue={(n) => setForm((f) => ({ ...f, discount: n }))} placeholder="مثلاً 20" />
                <p className="text-[11px] text-muted-foreground">بيتحط تلقائي كخصم مورد لأي صنف جديد من الماركة دي.</p>
              </div>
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
              <th className="p-3">بالإنجليزية</th>
              <th className="p-3 text-center">خصم الماركة</th>
              <th className="p-3 text-center">عدد الأصناف</th>
              <th className="w-48 p-3"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? <tr><td colSpan={5} className="p-8 text-center text-muted-foreground">جاري التحميل...</td></tr> :
              items.map((b) => (
                <tr key={b.id} className="nav-hover border-b">
                  <td className="p-3 font-medium">{b.name}</td>
                  <td className="p-3 text-muted-foreground">{b.nameEn || "—"}</td>
                  <td className="p-3 text-center font-semibold tabular-nums" dir="ltr">{pct(b.discount)}</td>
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
