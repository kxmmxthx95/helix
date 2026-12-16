import { Button } from "@/components/ui";

/** Shown when a query failed and there is no cached data — never render that as "empty" or zero. */
export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mt-1 flex items-center justify-between gap-2">
      <p className="text-sm text-destructive">โหลดข้อมูลไม่สำเร็จ</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        ลองใหม่
      </Button>
    </div>
  );
}
