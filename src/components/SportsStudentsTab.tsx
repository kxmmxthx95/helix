import { useMemo, useState } from "react";
import { Search, X } from "@/components/icons";
import { NO_COLOR, NO_FILTER, type StudentFilter } from "@/components/SportsBalance";
import { ColorPill, GenderChip, RoomBadge } from "@/components/SportsParts";
import { useToast } from "@/components/Toast";
import { Avatar, Button, Card, EmptyState, Input, Select } from "@/components/ui";
import { compareRooms, useAssignColors, useRemoveFromColors, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import type { SportsDay } from "@/lib/database.types";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { inkOn } from "@/lib/sportsDay";
import { cn } from "@/lib/utils";

const PAGE = 100;
const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

/** The student list stays hidden until a filter is chosen (hundreds of rows help nobody); pick people to move them between colors. */
export function SportsStudentsTab({ day, data, students, filter, onFilter }: { day: SportsDay; data: SportsDayData; students: SportsRosterStudent[]; filter: StudentFilter; onFilter: (f: StudentFilter) => void }) {
  const toast = useToast();
  const assign = useAssignColors();
  const remove = useRemoveFromColors();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);

  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const colorById = useMemo(() => new Map(data.colors.map((c) => [c.id, c])), [data.colors]);
  const existing = useMemo(() => new Set(data.members.map((x) => x.student_id)), [data.members]);
  const grades = useMemo(() => [...new Map(students.map((s) => [s.gradeLevelId, s])).values()].sort((a, b) => a.roomOrder[0] - b.roomOrder[0]), [students]);
  const rooms = useMemo(() => [...new Map(students.filter((s) => !filter.grade || s.gradeLevelId === filter.grade).map((s) => [s.classroomId, s])).values()].sort(compareRooms), [students, filter.grade]);

  const rows = useMemo(() => {
    const t = filter.q.trim().toLowerCase();
    return students.filter((s) => (!filter.grade || s.gradeLevelId === filter.grade) && (!filter.room || s.classroomId === filter.room) && (!filter.color || (filter.color === NO_COLOR ? !colorOf.has(s.id) : colorOf.get(s.id) === filter.color)) && (!t || s.name.toLowerCase().includes(t) || s.code.includes(t)));
  }, [students, filter, colorOf]);
  const visible = rows.slice(0, shown);
  const filtered = !!(filter.grade || filter.room || filter.color || filter.q.trim());
  const allPicked = visible.length > 0 && visible.every((s) => picked.has(s.id));

  const set = (p: Partial<StudentFilter>) => { onFilter({ ...filter, ...p }); setShown(PAGE); };
  const ok = (msg: string) => ({ onSuccess: () => { toast(msg); setPicked(new Set()); }, onError: (e: unknown) => toast(err(e), "error") });
  const moveTo = (colorId: string) => assign.mutate({ dayId: day.id, assign: new Map([...picked].map((id) => [id, colorId])), existing }, ok(`ย้าย ${picked.size} คนเข้าสี${colorById.get(colorId)?.name ?? ""}แล้ว`));
  const takeOut = () => remove.mutate({ dayId: day.id, studentIds: [...picked].filter((id) => colorOf.has(id)) }, ok("เอาออกจากสีแล้ว"));
  const pick = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); for (const id of ids) on ? n.add(id) : n.delete(id); return n; });

  if (students.length === 0) return <EmptyState title="ไม่พบนักเรียนในปีการศึกษานี้" description="นักเรียนมาจากการลงทะเบียนห้องเรียนของปีการศึกษาของงานนี้" />;
  if (data.colors.length === 0) return <EmptyState title="ยังไม่มีสี" description="เพิ่มสีที่แท็บสีก่อน แล้วค่อยจัดนักเรียนเข้าสี" />;

  return (
    <div className="space-y-4">
      <Card className="overflow-hidden p-0">
        <div className="toolbar border-b border-border px-4 py-3">
          <h2 className="mr-auto text-[15px] font-semibold">รายชื่อนักเรียน <span className="font-normal tabular-nums text-muted-foreground">{filtered ? `${rows.length} / ${students.length}` : students.length}</span></h2>
          <Select value={filter.grade} onChange={(e) => set({ grade: e.target.value, room: "" })} aria-label="ระดับชั้น" className="w-full sm:w-36">
            <option value="">ทุกระดับชั้น</option>
            {grades.map((g) => <option key={g.gradeLevelId} value={g.gradeLevelId}>{gradeShortLabel(g.gradeCode)}</option>)}
          </Select>
          <Select value={filter.room} onChange={(e) => set({ room: e.target.value })} aria-label="ห้อง" className="w-full sm:w-36">
            <option value="">ทุกห้อง</option>
            {rooms.map((r) => <option key={r.classroomId} value={r.classroomId}>{r.room}</option>)}
          </Select>
          <Select value={filter.color} onChange={(e) => set({ color: e.target.value })} aria-label="สี" className="w-full sm:w-36">
            <option value="">ทุกสี</option>
            <option value={NO_COLOR}>ยังไม่มีสี</option>
            {data.colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <div className="relative w-full sm:w-60">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="!pl-8" placeholder="ค้นหาชื่อ / เลขประจำตัว" value={filter.q} onChange={(e) => set({ q: e.target.value })} />
          </div>
          {filtered && <Button size="sm" variant="ghost" onClick={() => set(NO_FILTER)}><X className="h-3.5 w-3.5" />ล้างตัวกรอง</Button>}
        </div>

        {!filtered ? (
          <p className="px-4 py-12 text-center text-sm text-muted-foreground">เลือกระดับชั้น ห้อง หรือสี หรือค้นหาชื่อ เพื่อแสดงรายชื่อนักเรียน<br /><span className="text-xs">ทั้งหมด {students.length} คน</span></p>
        ) : (
          <>
            <ul className="space-y-2 bg-muted/40 p-3 lg:hidden">
              {visible.map((s) => {
                const on = picked.has(s.id);
                return (
                  <li key={s.id}>
                    <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl bg-card p-3.5 shadow-card transition-colors", on && "bg-accent-soft")}>
                      <input type="checkbox" className="mt-3.5" aria-label={`เลือก ${s.name}`} checked={on} onChange={(e) => pick([s.id], e.target.checked)} />
                      <Avatar name={s.name} src={s.avatar} className="h-11 w-11 text-sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{s.name}</p>
                        <p className="font-mono text-xs tabular-nums text-muted-foreground">{s.code}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <RoomBadge label={s.room} gradeCode={s.gradeCode} />
                          <GenderChip prefix={s.prefix} />
                          <ColorPill color={colorById.get(colorOf.get(s.id) ?? "")} />
                        </div>
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="table-panel hidden rounded-none border-0 shadow-none lg:flex">
              <div className="table-panel-scroll scrollbar-hidden">
                <table className="w-full text-[13px]">
                  <thead className="text-left text-xs">
                    <tr>
                      <th className="w-12 py-3 pl-4"><input type="checkbox" aria-label="เลือกทั้งหมดที่แสดง" checked={allPicked} onChange={(e) => pick(visible.map((s) => s.id), e.target.checked)} /></th>
                      <th className="px-4 py-3">นักเรียน</th>
                      <th className="px-4 py-3">ห้อง</th>
                      <th className="px-4 py-3">เพศ</th>
                      <th className="px-4 py-3">สี</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((s) => {
                      const on = picked.has(s.id);
                      return (
                        <tr key={s.id} onClick={() => pick([s.id], !on)} className={cn("h-14 cursor-pointer border-t border-border first:border-t-0", on && "bg-accent-soft")}>
                          <td className="py-0 pl-4"><input type="checkbox" aria-label={`เลือก ${s.name}`} checked={on} onClick={(e) => e.stopPropagation()} onChange={(e) => pick([s.id], e.target.checked)} /></td>
                          <td className="px-4 py-0">
                            <div className="flex min-w-0 items-center gap-3">
                              <Avatar name={s.name} src={s.avatar} className="h-9 w-9 text-xs" />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{s.name}</p>
                                <p className="font-mono text-xs tabular-nums text-muted-foreground">{s.code}</p>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-0"><RoomBadge label={s.room} gradeCode={s.gradeCode} /></td>
                          <td className="px-4 py-0"><GenderChip prefix={s.prefix} /></td>
                          <td className="px-4 py-0"><ColorPill color={colorById.get(colorOf.get(s.id) ?? "")} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            {rows.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">ไม่พบนักเรียนตามตัวกรองนี้</p>}
            {rows.length > shown && <div className="border-t border-border py-3 text-center"><Button size="sm" variant="outline" onClick={() => setShown((n) => n + PAGE)}>แสดงเพิ่ม ({shown} จาก {rows.length})</Button></div>}
          </>
        )}
      </Card>

      {picked.size > 0 && (
        <div role="region" aria-label="ย้ายนักเรียนที่เลือก" className="sticky bottom-3 z-20 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl bg-raised p-2 pl-4 shadow-float animate-in fade-in slide-in-from-bottom-2 duration-150 motion-reduce:animate-none">
          <span className="text-sm font-medium tabular-nums">เลือก {picked.size} คน</span>
          <span className="text-xs text-muted-foreground">ย้ายเข้า</span>
          {data.colors.map((c) => (
            <button key={c.id} type="button" disabled={assign.isPending} onClick={() => moveTo(c.id)} className="tappable h-8 rounded-lg px-3 text-[13px] font-semibold outline-none ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-40" style={{ background: c.hex, color: inkOn(c.hex) }}>{c.name}</button>
          ))}
          <Button size="sm" variant="outline" disabled={remove.isPending || ![...picked].some((id) => colorOf.has(id))} onClick={takeOut}>เอาออกจากสี</Button>
          <Button size="icon" variant="ghost" aria-label="ล้างที่เลือก" onClick={() => setPicked(new Set())}><X className="h-4 w-4" /></Button>
        </div>
      )}
    </div>
  );
}
