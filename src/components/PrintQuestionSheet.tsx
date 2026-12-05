import { useState } from "react";
import { createPortal } from "react-dom";
import { QuestionPromptView } from "@/components/editor/LazyQuestionPromptView";
import { PrintIcon } from "@/components/icons";
import { Button } from "@/components/ui";
import type { ExamQuestionWithChoices } from "@/hooks/useExamBank";

export const CHOICE_LETTERS = ["ก", "ข", "ค", "ง", "จ", "ฉ"];

/** Full-screen A4 preview of a question list (listed order, no shuffle) with a print button. Portals into <body>; index.css prints only the paper.
 *  `withKey` fixes the copy (student / answer key); omit it to get an in-toolbar "ฉบับเฉลย" toggle. */
export function PrintQuestionSheet({ heading, lines, questions, withKey, onDone }: { heading: string; lines: string[]; questions: ExamQuestionWithChoices[]; withKey?: boolean; onDone: () => void }) {
  const [keyOn, setKeyOn] = useState(false);
  const key = withKey ?? keyOn;
  return createPortal(
    <div className="print-sheet">
      <div className="print-toolbar">
        {withKey === undefined && (
          <Button size="sm" variant={keyOn ? "accent" : "outline"} aria-pressed={keyOn} onClick={() => setKeyOn((v) => !v)}>ฉบับเฉลย</Button>
        )}
        <Button size="sm" variant="outline" onClick={onDone}>ปิด</Button>
        <Button size="sm" onClick={() => window.print()}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์</Button>
      </div>
      <div className="paper">
      <h1 style={{ fontSize: 18, fontWeight: 700, textAlign: "center" }}>{heading}{key && " (ฉบับเฉลย)"}</h1>
      {lines.map((l, i) => <p key={i} style={{ textAlign: "center" }}>{l}</p>)}
      {!key && (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 6, margin: "10px 0" }}>
          {([["ชื่อ-สกุล", 5], ["เลขที่", 1], ["ห้อง", 1.5]] as const).map(([label, grow]) => (
            <span key={label} style={{ display: "flex", alignItems: "flex-end", gap: 4, flex: grow }}>
              {label}<span style={{ flex: 1, borderBottom: "1px dotted #000", height: "1em" }} />
            </span>
          ))}
        </div>
      )}
      <ol style={{ listStyle: "none", padding: 0, margin: "12px 0 0" }}>
        {questions.map((q, i) => (
          <li key={q.id} style={{ breakInside: "avoid", marginBottom: 12, display: "flex", gap: 6 }}>
            <span style={{ width: 22, flexShrink: 0 }}>{i + 1}.</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="print-prompt"><QuestionPromptView value={q.prompt_json} /></div>
              {q.question_type === "short_answer" ? (
                key ? <p className="key-correct" style={{ fontWeight: 700 }}>เฉลย: {q.correct_answer}</p> : <div style={{ borderBottom: "1px solid #000", height: 24 }} />
              ) : (
                <ul style={{ listStyle: "none", padding: 0, margin: "4px 0 0" }}>
                  {q.choices.map((c, ci) => (
                    <li key={c.id} className={key && c.is_correct ? "key-correct" : undefined} style={{ display: "flex", gap: 6, fontWeight: key && c.is_correct ? 700 : 400 }}>
                      <span className="key-letter">{CHOICE_LETTERS[ci] ?? ci + 1}.</span>
                      <span style={{ flex: 1 }}><QuestionPromptView value={c.label_json} /></span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
      </div>
    </div>,
    document.body,
  );
}
