import { Button } from "@/components/ui/button";

/** Rows fetched by a list page until «عرض الكل» is pressed. */
export const LIST_PAGE = 100;
export const LIST_ALL = 100_000;

/** «ظاهر X من Y» under a list, so older records are never cut off silently. */
export function ListFooter({ shown, total, onShowAll }: { shown: number; total: number; onShowAll: () => void }) {
  if (shown >= total) return null;
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 border-t p-3 text-sm text-muted-foreground">
      <span>ظاهر أحدث {shown} من {total}</span>
      <Button size="sm" variant="outline" onClick={onShowAll}>عرض الكل</Button>
    </div>
  );
}
