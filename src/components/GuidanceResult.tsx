import { useState } from "react";
import { EmptyState, Skeleton } from "@/components/ui";
import { useGuidanceResults } from "@/hooks/useGuidance";
import type { GuidanceResult } from "@/lib/database.types";
import { GROUPS, GROUP_INFO, MAX_SCORE, careersFor, type Scores } from "@/lib/guidance";
import { cn } from "@/lib/utils";

export const scoresOf = (r: GuidanceResult): Scores => ({ r: r.score_r, i: r.score_i, a: r.score_a, s: r.score_s, e: r.score_e, c: r.score_c });
export const when = (iso: string) => new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" });

/** Six-axis chart; each axis runs 8 (all "ไม่ชอบเลย") to 40 (all "ชอบมาก"). */
export function Radar({ scores, game }: { scores: Scores; game?: boolean }) {
  const R = 78;
  const pt = (i: number, f: number) => {
    const a = (Math.PI * 2 * i) / 6 - Math.PI / 2;
    return [100 + Math.cos(a) * R * f, 100 + Math.sin(a) * R * f] as const;
  };
  const poly = (f: (i: number) => number) => GROUPS.map((_, i) => pt(i, f(i)).join(",")).join(" ");
  return (
    <svg viewBox="0 0 200 200" role="img" aria-label={GROUPS.map((g) => `${g.toUpperCase()} ${scores[g]}`).join(", ")} className="mx-auto w-full max-w-[16rem]">
      {[0.25, 0.5, 0.75, 1].map((f) => <polygon key={f} points={poly(() => f)} fill="none" className={game ? "stroke-white/30" : "stroke-border"} strokeWidth="1" />)}
      {GROUPS.map((_, i) => <line key={i} x1="100" y1="100" x2={pt(i, 1)[0]} y2={pt(i, 1)[1]} className={game ? "stroke-white/30" : "stroke-border"} strokeWidth="1" />)}
      <polygon points={poly((i) => scores[GROUPS[i]!] / MAX_SCORE)} className={game ? "fill-[#ffd23f]/40 stroke-[#ffd23f]" : "fill-primary/25 stroke-primary"} strokeWidth="2" strokeLinejoin="round" />
      {GROUPS.map((g, i) => <text key={g} x={pt(i, 1.2)[0]} y={pt(i, 1.2)[1]} textAnchor="middle" dominantBaseline="central" className={cn(game ? "fill-white" : "fill-foreground", "text-[11px] font-bold")}>{g.toUpperCase()}</text>)}
    </svg>
  );
}

export function ResultCard({ result }: { result: GuidanceResult }) {
  const scores = scoresOf(result);
  return (
    <div className="space-y-4 rounded-2xl bg-card p-4 shadow-card">
      <div className="text-center">
        <p className="text-xs text-muted-foreground">รหัสความสนใจของคุณ · {when(result.created_at)}</p>
        <p className="text-4xl font-bold tracking-[0.3em]">{result.code}</p>
      </div>
      <Radar scores={scores} />
      <ul className="space-y-1.5">
        {[...GROUPS].sort((a, b) => scores[b] - scores[a]).map((g) => (
          <li key={g} className="flex items-center gap-2 text-sm">
            <span className="w-5 font-bold">{g.toUpperCase()}</span>
            <span className="min-w-0 flex-1 truncate">{GROUP_INFO[g].name}</span>
            <span className="tabular-nums text-muted-foreground">{scores[g]}</span>
          </li>
        ))}
      </ul>
      {careersFor(result.code).map(({ group, careers }) => (
        <section key={group}>
          <h3 className="text-sm font-semibold">{group.toUpperCase()} · {GROUP_INFO[group].name}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">{GROUP_INFO[group].blurb}</p>
          <p className="mt-1.5 text-sm">{careers.join(" · ")}</p>
        </section>
      ))}
      <p className="text-[11px] text-muted-foreground">ผลนี้บอกแนวความสนใจเท่านั้น ไม่ใช่คำตัดสิน ควรปรึกษาครูแนะแนวประกอบการตัดสินใจ</p>
    </div>
  );
}

/** Latest result in full, earlier attempts as a short list to open. Used on the student's page, a parent's page and the roster's นักเรียน sheet. */
export function GuidanceResults({ studentId, emptyHint }: { studentId: string; emptyHint?: string }) {
  const { data: all, isLoading, isError } = useGuidanceResults(studentId);
  const data = all?.filter((r) => r.test === "riasec"); // ResultCard is the RIASEC view; each new test brings its own
  const [picked, setPicked] = useState<string | null>(null);
  if (isLoading) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (isError || !data) return <EmptyState title="โหลดผลไม่สำเร็จ" description="ลองเปิดหน้านี้อีกครั้ง" />;
  if (data.length === 0) return <EmptyState title="ยังไม่เคยทำแบบทดสอบ" description={emptyHint ?? "นักเรียนยังไม่ได้ทำแบบทดสอบความสนใจอาชีพ"} />;
  const current = data.find((r) => r.id === picked) ?? data[0]!;
  return (
    <div className="space-y-3">
      <ResultCard result={current} />
      {data.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {data.map((r) => (
            <button key={r.id} type="button" onClick={() => setPicked(r.id)} className={cn("tappable rounded-full px-3 py-1.5 text-xs font-medium", r.id === current.id ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-muted")}>
              {when(r.created_at)} · {r.code}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
