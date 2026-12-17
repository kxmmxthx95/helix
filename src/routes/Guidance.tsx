import { useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { GuidanceGame } from "@/components/GuidanceGame";
import { GuidanceResults } from "@/components/GuidanceResult";
import { EmptyState } from "@/components/ui";
import { useMyChildren } from "@/hooks/useAttendance";
import { cn } from "@/lib/utils";

/** Students pick and take a test in the game-style screens (GuidanceGame); parents see their children's results here. Teachers see results in the roster's student sheet. */
export function Guidance() {
  const { profile, myStudent } = useAuth();
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [] } = useMyChildren(isParent ? (profile?.id ?? null) : null);
  const [childId, setChildId] = useState<string | null>(null);

  if (myStudent) return <GuidanceGame studentId={myStudent.id} />;
  const child = children.find((c) => c.id === childId) ?? children[0];
  if (!child) return <div className="flex flex-1 items-center justify-center"><EmptyState title="ไม่มีข้อมูล" description="เมนูนี้สำหรับนักเรียนและผู้ปกครองเท่านั้น" /></div>;
  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      {children.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {children.map((s) => (
            <button key={s.id} type="button" onClick={() => setChildId(s.id)} className={cn("tappable rounded-full px-3 py-1.5 text-xs font-medium", child.id === s.id ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-muted")}>
              {s.first_name} {s.last_name}
            </button>
          ))}
        </div>
      )}
      <GuidanceResults studentId={child.id} />
    </div>
  );
}
