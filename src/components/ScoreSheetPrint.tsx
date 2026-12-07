import { createPortal } from "react-dom";
import { PrintIcon } from "@/components/icons";
import { Button } from "@/components/ui";

export type ScoreSheetRow = { code: string; name: string; collect: number; exam: number; total: number; grade: string };
export type ScoreSheetInfo = { subject: string; room: string; year: number; term: number | null; teacher: string | null; collectMax: number; examMax: number };

const cell: React.CSSProperties = { border: "1px solid #000", padding: "3px 6px", textAlign: "left" };
const th: React.CSSProperties = { ...cell, background: "#eee" };
const num: React.CSSProperties = { ...cell, textAlign: "right" };

/** A4 portrait score sheet via the shared `.print-sheet`: the room's students with เก็บ / สอบ / รวม / เกรด, the teacher's signature line at the end. The table head repeats on every page. */
export function ScoreSheetPrint({ info, rows, onDone }: { info: ScoreSheetInfo; rows: ScoreSheetRow[]; onDone: () => void }) {
  const heads: [string, React.CSSProperties][] = [
    ["ที่", th],
    ["รหัสนักเรียน", th],
    ["ชื่อ-สกุล", th],
    [`เก็บ (${info.collectMax})`, { ...th, textAlign: "right" }],
    [`สอบ (${info.examMax})`, { ...th, textAlign: "right" }],
    [`รวม (${info.collectMax + info.examMax})`, { ...th, textAlign: "right" }],
    ["เกรด", { ...th, textAlign: "center" }],
  ];
  return createPortal(
    <div className="print-sheet">
      <div className="print-toolbar">
        <Button size="sm" variant="outline" onClick={onDone}>ปิด</Button>
        <Button size="sm" onClick={() => window.print()}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์</Button>
      </div>
      <div className="paper">
        <h1 style={{ fontSize: 20, fontWeight: 700, textAlign: "center" }}>ใบคะแนน {info.subject}</h1>
        <p style={{ textAlign: "center", marginBottom: 8 }}>
          ห้อง {info.room} · ปีการศึกษา {info.year}{info.term ? ` ภาคเรียนที่ ${info.term}` : ""}
        </p>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr>{heads.map(([h, st]) => <th key={h} style={st}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.code} style={{ breakInside: "avoid" }}>
                <td style={cell}>{i + 1}</td>
                <td style={cell}>{r.code}</td>
                <td style={cell}>{r.name}</td>
                <td style={num}>{r.collect}</td>
                <td style={num}>{r.exam}</td>
                <td style={num}>{r.total}</td>
                <td style={{ ...cell, textAlign: "center" }}>{r.grade}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div style={{ marginTop: 28, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, breakInside: "avoid" }}>
          <p>ลงชื่อ ........................................ ครูผู้สอน</p>
          <p>( {info.teacher ?? "........................................"} )</p>
        </div>
        <p style={{ marginTop: 12, textAlign: "right", fontSize: 11 }}>
          พิมพ์เมื่อ {new Date().toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" })}
        </p>
      </div>
    </div>,
    document.body,
  );
}
