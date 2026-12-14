import { useMemo } from "react";
import { PencilIcon, Plus, TrashIcon } from "@/components/icons";
import { ColorDot } from "@/components/SportsParts";
import { Button, Card } from "@/components/ui";
import type { SportsRosterStudent } from "@/hooks/useSportsDay";
import { compareRooms } from "@/hooks/useSportsDay";
import type { SportsColor } from "@/lib/database.types";
import { inkOn } from "@/lib/sportsDay";
import { studentGender } from "@/routes/Roster";
import { cn } from "@/lib/utils";

export const NO_COLOR = "none";
/** What the student list shows: a grade level, a room, a color (or NO_COLOR) and a search text; empty = no restriction. */
export type StudentFilter = { grade: string; room: string; color: string; q: string };
export const NO_FILTER: StudentFilter = { grade: "", room: "", color: "", q: "" };

type Cell = Map<string, number>; // colorId | NO_COLOR -> students
const bump = (m: Cell, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/**
 * Where every student stands: one proportional bar (the whole school), a card per color (share and gender split),
 * and a room x color grid, so an uneven draw shows at a glance. Every segment, card and cell filters the list below.
 */
export function SportsBalance({
  colors, students, colorOf, onPick, onAdd, onEdit, onDelete, spread,
}: {
  colors: SportsColor[];
  students: SportsRosterStudent[];
  colorOf: Map<string, string>;
  /** A segment, card or cell was pressed: open the student list filtered to it. */
  onPick: (f: Pick<StudentFilter, "room" | "color">) => void;
  onAdd: () => void;
  onEdit: (c: SportsColor) => void;
  onDelete: (c: SportsColor) => void;
  /** The "random spread" action area: shown next to the bar. */
  spread: React.ReactNode;
}) {
  const { total, byColor, gender, rooms, grid } = useMemo(() => {
    const byColor: Cell = new Map();
    const gender = new Map<string, { m: number; f: number }>();
    const grid = new Map<string, Cell>();
    const roomRows = new Map<string, SportsRosterStudent>();
    for (const s of students) {
      const c = colorOf.get(s.id) ?? NO_COLOR;
      bump(byColor, c);
      const g = gender.get(c) ?? { m: 0, f: 0 };
      const sex = studentGender(s.prefix);
      if (sex === "ชาย") g.m++;
      else if (sex === "หญิง") g.f++;
      gender.set(c, g);
      roomRows.set(s.classroomId, s);
      const row = grid.get(s.classroomId) ?? new Map();
      bump(row, c);
      grid.set(s.classroomId, row);
    }
    return { total: students.length, byColor, gender, rooms: [...roomRows.values()].sort(compareRooms), grid };
  }, [students, colorOf]);

  const unassigned = byColor.get(NO_COLOR) ?? 0;
  const share = (n: number) => (total ? Math.round((n / total) * 100) : 0);

  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-[9rem] flex-1">
            <h2 className="text-[15px] font-semibold">การกระจายสี</h2>
            <p className="text-xs text-muted-foreground">
              นักเรียน {total} คน{unassigned > 0 ? ` · ยังไม่มีสี ${unassigned} คน` : total > 0 ? " · จัดครบทุกคนแล้ว" : ""}
            </p>
          </div>
          {spread}
        </div>

        <div
          role="img"
          aria-label={`สัดส่วนสี: ${colors.map((c) => `${c.name} ${byColor.get(c.id) ?? 0}`).join(", ")}${unassigned ? `, ยังไม่มีสี ${unassigned}` : ""}`}
          className="flex h-11 gap-0.5 overflow-hidden rounded-xl bg-muted"
        >
          {colors.map((c) => {
            const n = byColor.get(c.id) ?? 0;
            return (
              <button
                key={c.id}
                type="button"
                aria-label={`ดูรายชื่อ${c.name}`}
                onClick={() => onPick({ room: "", color: c.id })}
                className="flex min-w-0 items-center justify-center overflow-hidden whitespace-nowrap text-[13px] font-semibold outline-none transition-[flex-grow] duration-500 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground motion-reduce:transition-none"
                style={{ flexGrow: n, flexBasis: 0, background: c.hex, color: inkOn(c.hex) }}
              >
                {n > 0 && share(n) >= 9 ? `${c.name} ${n}` : n > 0 && share(n) >= 4 ? n : ""}
              </button>
            );
          })}
          {unassigned > 0 && (
            <button
              type="button"
              aria-label="ดูรายชื่อคนที่ยังไม่มีสี"
              onClick={() => onPick({ room: "", color: NO_COLOR })}
              className="flex min-w-0 items-center justify-center overflow-hidden whitespace-nowrap text-[13px] font-medium text-muted-foreground outline-none transition-[flex-grow] duration-500 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground motion-reduce:transition-none"
              style={{ flexGrow: unassigned, flexBasis: 0, backgroundImage: "repeating-linear-gradient(135deg, hsl(var(--fill-strong)) 0 5px, hsl(var(--muted)) 5px 10px)" }}
            >
              {share(unassigned) >= 12 && `ยังไม่มีสี ${unassigned}`}
            </button>
          )}
        </div>

        <div className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-2">
          {colors.map((c) => {
            const n = byColor.get(c.id) ?? 0;
            const g = gender.get(c.id) ?? { m: 0, f: 0 };
            return (
              <div key={c.id} className="flex min-w-0 items-center gap-1 rounded-xl border border-border bg-card py-1.5 pl-1.5 pr-1">
                <button type="button" aria-label={`ดูรายชื่อ${c.name}`} onClick={() => onPick({ room: "", color: c.id })} className="tappable flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="h-9 w-9 shrink-0 rounded-lg ring-1 ring-inset ring-black/10" style={{ background: c.hex }} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{c.name}</span>
                    <span className="block truncate text-xs tabular-nums text-muted-foreground">{n} คน · {share(n)}% · ช {g.m} ญ {g.f}</span>
                  </span>
                </button>
                <Button size="icon" variant="ghost" aria-label={`แก้ไข${c.name}`} onClick={() => onEdit(c)}><PencilIcon className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" aria-label={`ลบ${c.name}`} onClick={() => onDelete(c)}><TrashIcon className="h-4 w-4" /></Button>
              </div>
            );
          })}
          <button type="button" onClick={onAdd} className="tappable flex min-h-[56px] items-center justify-center gap-1.5 rounded-xl border border-dashed border-input text-sm text-muted-foreground outline-none [@media(hover:hover)]:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
            <Plus className="h-4 w-4" />เพิ่มสี
          </button>
        </div>
      </Card>

      {colors.length > 0 && rooms.length > 0 && (
        <Card className="overflow-hidden p-0">
          <div className="flex items-baseline justify-between gap-2 px-4 pb-2 pt-3">
            <h2 className="text-[15px] font-semibold">สมดุลตามห้อง</h2>
            <span className="text-xs text-muted-foreground">กดตัวเลขหรือชื่อห้องเพื่อดูรายชื่อ</span>
          </div>
          <div className="max-h-80 overflow-auto">
            <table className="w-full min-w-max text-sm">
              <thead className="sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_hsl(var(--border))]">
                <tr className="text-xs font-medium text-muted-foreground">
                  <th scope="col" className="px-4 py-2 text-left">ห้อง</th>
                  {colors.map((c) => (
                    <th key={c.id} scope="col" className="px-2 py-2 text-center">
                      <span className="inline-flex items-center gap-1.5"><ColorDot hex={c.hex} />{c.name}</span>
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-center">ยังไม่มีสี</th>
                </tr>
              </thead>
              <tbody>
                {rooms.map((r) => {
                  const row = grid.get(r.classroomId) ?? new Map();
                  const all = [...row.values()].reduce((a, b) => a + b, 0);
                  return (
                    <tr key={r.classroomId} className="border-b border-border/60 last:border-0">
                      <th scope="row" className="px-4 py-1 text-left font-medium">
                        <button type="button" onClick={() => onPick({ room: r.classroomId, color: "" })} className="tappable rounded-md px-1.5 py-0.5 tabular-nums outline-none [@media(hover:hover)]:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">{r.room}</button>
                        <span className="ml-1 text-xs font-normal text-muted-foreground">{all}</span>
                      </th>
                      {colors.map((c) => {
                        const n = row.get(c.id) ?? 0;
                        return (
                          <td key={c.id} className="p-0.5 text-center">
                            <button
                              type="button"
                              aria-label={`${r.room} ${c.name} ${n} คน`}
                              onClick={() => onPick({ room: r.classroomId, color: c.id })}
                              className={cn("tappable h-8 w-full min-w-[3.25rem] rounded-md text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring", n === 0 && "text-muted-foreground/50")}
                              style={{ background: n && all ? `color-mix(in srgb, ${c.hex} ${Math.round((n / all) * 55)}%, transparent)` : undefined }}
                            >
                              {n}
                            </button>
                          </td>
                        );
                      })}
                      <td className="p-0.5 text-center">
                        <button type="button" aria-label={`${r.room} ยังไม่มีสี ${row.get(NO_COLOR) ?? 0} คน`} onClick={() => onPick({ room: r.classroomId, color: NO_COLOR })} className={cn("tappable h-8 w-full min-w-[3.25rem] rounded-md text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring", (row.get(NO_COLOR) ?? 0) > 0 ? "font-semibold text-warning" : "text-muted-foreground/50")}>
                          {row.get(NO_COLOR) ?? 0}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
