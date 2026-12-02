import { createPortal } from "react-dom";
import { PrintIcon } from "@/components/icons";
import { Button } from "@/components/ui";
import type { SportsDayData, SportsRosterStudent } from "@/hooks/useSportsDay";
import type { GradeLevel, SportsDay } from "@/lib/database.types";
import { GENDER_LABEL, eventLimit } from "@/lib/sportsDay";
import { gradesLabel, quotaLabel } from "@/components/SportsEventsTab";

export type SportsPrintMode = "colors" | "athletes";

const cell: React.CSSProperties = { border: "1px solid #000", padding: "3px 6px", textAlign: "left" };
const th: React.CSSProperties = { ...cell, background: "#eee" };

/** A4 portrait via the shared `.print-sheet`: one page per color (its students), or one page per event (athletes grouped by color). */
export function SportsPrintSheet({ mode, day, data, students, grades, onDone }: { mode: SportsPrintMode; day: SportsDay; data: SportsDayData; students: SportsRosterStudent[]; grades: GradeLevel[]; onDone: () => void }) {
  const colorOf = new Map(data.members.map((m) => [m.student_id, m.color_id]));
  const byId = new Map(students.map((s) => [s.id, s]));
  const title = `${day.name} · ปีการศึกษา ${day.academic_year}`;
  const table = (rows: { code: string; name: string; room: string }[]) => (
    <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
      <thead><tr>{["ที่", "เลขประจำตัว", "ชื่อ-สกุล", "ห้อง"].map((h) => <th key={h} style={th}>{h}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.code}><td style={cell}>{i + 1}</td><td style={cell}>{r.code}</td><td style={cell}>{r.name}</td><td style={cell}>{r.room}</td></tr>)}</tbody>
    </table>
  );
  const pages =
    mode === "colors"
      ? data.colors.map((c) => (
          <div className="paper" key={c.id}>
            <h1 style={{ fontSize: 20, fontWeight: 700, textAlign: "center" }}>รายชื่อนักเรียน {c.name}</h1>
            <div style={{ height: 8, background: c.hex, margin: "6px 0" }} />
            <p style={{ textAlign: "center", marginBottom: 8 }}>{title}</p>
            {table(students.filter((s) => colorOf.get(s.id) === c.id).map((s) => ({ code: s.code, name: s.name, room: s.room })))}
          </div>
        ))
      : data.events.map((e) => (
          <div className="paper" key={e.id}>
            <h1 style={{ fontSize: 20, fontWeight: 700, textAlign: "center" }}>รายชื่อนักกีฬา {e.name}</h1>
            <p style={{ textAlign: "center" }}>{title}</p>
            <p style={{ textAlign: "center", marginBottom: 8 }}>{GENDER_LABEL[e.gender]} · {gradesLabel(e.gradeLevelIds, grades)} · สีละ {quotaLabel(e)}</p>
            {data.colors.map((c) => {
              const athletes = data.athletes.filter((a) => a.event_id === e.id && colorOf.get(a.student_id) === c.id);
              const list = (xs: typeof athletes) => xs.map((a) => byId.get(a.student_id)).filter((s): s is SportsRosterStudent => !!s);
              const head = (label: string) => (
                <div style={{ fontWeight: 700, marginBottom: 2 }}><span style={{ display: "inline-block", width: 12, height: 12, background: c.hex, marginRight: 6 }} />{label}</div>
              );
              if (e.kind === "individual") {
                const mine = list(athletes);
                return (
                  <div key={c.id} style={{ marginBottom: 10, breakInside: "avoid" }}>
                    {head(`${c.name} (${mine.length}/${eventLimit(e)})`)}
                    {mine.length ? table(mine.map((s) => ({ code: s.code, name: s.name, room: s.room }))) : <div style={{ fontSize: 13 }}>—</div>}
                  </div>
                );
              }
              // Team event: one block per team, in team order, with the team's count against its size.
              const teams = Array.from({ length: e.quota }, (_, k) => list(athletes.filter((a) => a.team_no === k + 1)));
              const complete = teams.filter((t) => t.length >= (e.team_size ?? 1)).length;
              return (
                <div key={c.id} style={{ marginBottom: 10 }}>
                  {head(`${c.name} · ทีมครบ ${complete}/${e.quota}`)}
                  {teams.map((mine, k) => (
                    <div key={k} style={{ marginBottom: 6, breakInside: "avoid" }}>
                      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 2 }}>ทีม {k + 1} ({mine.length}/{e.team_size})</div>
                      {mine.length ? table(mine.map((s) => ({ code: s.code, name: s.name, room: s.room }))) : <div style={{ fontSize: 13 }}>—</div>}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        ));
  return createPortal(
    <div className="print-sheet">
      <div className="print-toolbar">
        <Button size="sm" variant="outline" onClick={onDone}>ปิด</Button>
        <Button size="sm" onClick={() => window.print()}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์</Button>
      </div>
      {pages.length ? pages : <div className="paper">ไม่มีข้อมูลให้พิมพ์</div>}
    </div>,
    document.body,
  );
}
