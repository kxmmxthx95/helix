import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { GameIcon } from "@/components/game/parts";
import {
  AirplaneIcon,
  AppsIcon,
  LayersIcon,
  SquareIcon,
  ShieldIcon,
  BookIcon,
  BriefcaseIcon,
  CalendarIcon,
  CheckboxIcon,
  CheckmarkCircleIcon,
  ClipboardIcon,
  DocumentTextIcon,
  ListIcon,
  LogOut,
  ProfileIcon,
  PaletteIcon,
  Search,
  TimetableIcon,
  PricetagIcon,
  RibbonIcon,
  StarIcon,
} from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { Avatar } from "@/components/ui";
import { useActiveTerm } from "@/hooks/useAcademicTerms";
import { assignmentStatus, useMyAssignments, useMyItemScores, useMySubmissions, type MyAssignment } from "@/hooks/useAssignments";
import { summarizeAttendance, useAttendanceRange } from "@/hooks/useAttendance";
import { avatarUrl } from "@/hooks/useAvatar";
import { STARTING_SCORE, summarizeBehaviorScore, useBehaviorRecords } from "@/hooks/useBehaviorRecords";
import { profileFullName } from "@/lib/database.types";
import { deriveBadges, expFromCounts, levelFromExp, rankFromExp } from "@/lib/exp";
import { useMyIslands } from "@/lib/islands";
import { cn, currentMonthRange } from "@/lib/utils";
import { SubmitSheet } from "@/routes/Assignments";
import { StudentPeriodAttendanceSection } from "@/routes/StudentPeriodAttendance";
import { StudentExitSection } from "@/routes/StudentExitSection";
import { Timetable } from "@/routes/Timetable";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useDepartments } from "@/hooks/useProfiles";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { BannerUpload } from "@/components/BannerUpload";
import { BannerAdjustOverlay, useBannerAdjust } from "@/components/BannerAdjust";
import { BANNER_PRESETS, bannerBackground, bannerStyle, useBannerColors } from "@/routes/TeacherHome";
import { XmasLights, XmasSnow } from "@/components/game/XmasDecor";
import { XMAS_COVER, isXmasSeason } from "@/lib/xmas";
import {
  AttendanceSummarySection,
  BehaviorScoreSection,
  StudentLeaveSection,
  currentAcademicYearRange,
} from "@/routes/Dashboard";

type Icon = typeof BookIcon;
type Panel = "attendance" | "period" | "behavior" | "leave" | "exit" | "bag" | "subjects" | "timetable";

const PANEL_TITLE: Record<Panel, string> = {
  attendance: "เช็คชื่อเข้าแถว",
  period: "เข้าเรียนรายคาบ",
  behavior: "พฤติกรรม",
  leave: "ใบลา",
  exit: "ขอออกนอกโรงเรียน",
  bag: "กระเป๋า",
  subjects: "วิชาของฉัน",
  timetable: "ตารางเรียน",
};


function Inventory({ badges, rank, exp }: { badges: ReturnType<typeof deriveBadges>; rank: ReturnType<typeof rankFromExp>; exp: number }) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 rounded-[14px] bg-card p-3">
        <GameIcon name={`rank-${rank.id}`} fallback={RibbonIcon} className="h-12 w-12 shrink-0" />
        <div className="leading-relaxed">
          <p className="text-xs text-muted-foreground">แรงก์เทอมนี้</p>
          <p className="text-lg font-bold">{rank.label}</p>
          <p className="text-xs">{exp.toLocaleString()} EXP</p>
        </div>
      </div>
      <ul className="grid grid-cols-3 gap-2">
        {badges.map((b) => (
          <li
            key={b.id}
            aria-label={`${b.label} ${b.unlocked ? "ปลดล็อกแล้ว" : "ยังไม่ปลดล็อก"}`}
            className={`flex min-h-[6.5rem] flex-col items-center justify-start gap-1 rounded-[14px] p-2 text-center ${b.unlocked ? "bg-card ring-1 ring-warning/60" : "bg-foreground/[0.05] opacity-60 grayscale"}`}
          >
            <GameIcon name={`badge-${b.id}`} fallback={RibbonIcon} className="h-10 w-10" />
            <span className="text-xs font-bold leading-snug">{b.label}</span>
            <span className="text-[11px] leading-snug text-muted-foreground">{b.unlocked ? "ปลดล็อกแล้ว" : b.progress ? `${b.progress.now}/${b.progress.goal}` : b.hint}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- Island art ---------- */

const AREA_EMOJI: Record<string, string> = {
  thai: "📜",
  math: "📐",
  science: "🧪",
  social: "🏛️",
  health_pe: "⚽",
  art: "🎨",
  career: "🛠️",
  foreign_lang: "🗼",
  other: "🌴",
};

/** Card / tile gradient per learning area (soft, brand-adjacent). */
const AREA_GRADIENT: Record<string, string> = {
  thai: "from-[#ff8fb8] to-[#e0398a]",
  math: "from-[#8ec5ff] to-[#4b7bec]",
  science: "from-[#7be0c3] to-[#12a38a]",
  social: "from-[#ffc47a] to-[#f08a24]",
  health_pe: "from-[#a6e66f] to-[#4cb33a]",
  art: "from-[#d7a6ff] to-[#9b51e0]",
  career: "from-[#ffb199] to-[#ef5f4a]",
  foreign_lang: "from-[#8fe3f0] to-[#1fa7c9]",
  other: "from-[#c9b6ff] to-[#7a5af0]",
};
const gradientOf = (code: string) => AREA_GRADIENT[code] ?? AREA_GRADIENT.other;

/* ---------- helpers ---------- */

const FOCUS = "outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2";

/** iOS Settings-style icon square (squircle, solid colour, white glyph). */
function IconSquare({ icon: I, color, className, glyph = "h-7 w-7" }: { icon: Icon; color: string; className?: string; glyph?: string }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center rounded-[22%] text-white shadow-sm", className)} style={{ background: color }}>
      <I className={glyph} />
    </span>
  );
}

/* ---------- Home ---------- */

/** Student home: gradient hero (next due work), stat cards, icon menu, due-work and subject carousels. */
const MENU_GROUPS = ["เรียน", "เช็คชื่อและลา", "เกม", "ของฉัน"];
const XMAS_GROUP_ICON = ["🎄", "⭐", "🎁", "🔔"];

export function GameHud() {
  const { profile, myStudent } = useAuth();
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [battle, setBattle] = useState<MyAssignment | null>(null);
  const [query, setQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [avatarOpen, setAvatarOpen] = useState(false);
  useEffect(() => {
    if (!avatarOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAvatarOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [avatarOpen]);
  const { data: departments = [] } = useDepartments();
  const { data: gradeLevels = [] } = useGradeLevels(myStudent?.department_id ?? null);
  const gradeLevel = gradeLevels.find((g) => g.id === myStudent?.grade_level_id);
  const [bannerColors, setBannerColors] = useBannerColors(profile);
  const adjust = useBannerAdjust(profile);
  const xmas = isXmasSeason(new Date(), window.location.search);
  // Christmas cover only for students who never picked their own cover.
  const coverColors = xmas && !profile?.banner_colors?.length && !profile?.banner_path ? XMAS_COVER : bannerColors;

  const studentId = myStudent?.id ?? null;
  const month = currentMonthRange();
  const year = currentAcademicYearRange();
  const { data: attendance = [] } = useAttendanceRange({ studentId: studentId ?? "", startDate: month.start, endDate: month.end });
  const { data: items = [] } = useMyAssignments(studentId ?? "");
  const { data: scores } = useMyItemScores(studentId ?? "");
  const { data: submissions } = useMySubmissions(studentId ?? "");
  const { data: term } = useActiveTerm(profile?.department_id ?? null);
  const termRange = term?.start_date && term.end_date ? { start: term.start_date, end: term.end_date } : year;
  const { data: termAttendance = [] } = useAttendanceRange({ studentId: studentId ?? "", startDate: termRange.start, endDate: termRange.end });
  const { data: termBehavior = [] } = useBehaviorRecords({ studentId: studentId ?? "", startDate: termRange.start, endDate: termRange.end });
  const { islands } = useMyIslands(myStudent);

  const counts = summarizeAttendance(attendance);
  const pending = items.filter((item) => {
    const st = assignmentStatus(item, submissions?.get(item.id) ?? null, scores?.has(item.id) ?? false);
    return st === "missing" || st === "late";
  }).length;

  let onTime = 0;
  let late = 0;
  let submissionsInTerm = 0;
  for (const sub of submissions?.values() ?? []) {
    const day = sub.submitted_at.slice(0, 10);
    if (day < termRange.start || day > termRange.end) continue;
    submissionsInTerm++;
    const due = items.find((i) => i.id === sub.score_item_id)?.due_date;
    if (due && day > due) late++;
    else onTime++;
  }
  const termCounts = summarizeAttendance(termAttendance);
  const behaviorRemaining = summarizeBehaviorScore(termBehavior);
  const termExp = expFromCounts({ onTime, late, present: termCounts.present, lateArrival: termCounts.late, behaviorRemaining });
  const lvl = levelFromExp(termExp);
  const lifeExp = termExp;
  const rank = rankFromExp(lifeExp);
  const badges = deriveBadges({
    submissions: submissionsInTerm,
    level: lvl.level,
    monthAttendance: counts,
    behaviorRemaining,
    behaviorStart: STARTING_SCORE,
  });

  const menu: { label: string; group: string; icon: Icon; color: string; onClick: () => void; badge?: number }[] = [
    { label: "งาน", group: "เรียน", icon: ClipboardIcon, color: "linear-gradient(160deg,#ff7a7a,#ff3b30)", onClick: () => navigate("/assignments"), badge: pending },
    { label: "ดูคะแนน", group: "เรียน", icon: StarIcon, color: "linear-gradient(160deg,#ffe066,#f5a524)", onClick: () => navigate("/my-scores") },
    { label: "แนะแนว", group: "เรียน", icon: BriefcaseIcon, color: "linear-gradient(160deg,#7adfd0,#14b8a6)", onClick: () => navigate("/guidance") },
    { label: "สอบ", group: "เรียน", icon: DocumentTextIcon, color: "linear-gradient(160deg,#ffb84d,#ff9500)", onClick: () => navigate("/exams") },
    { label: "ตารางเรียน", group: "เรียน", icon: TimetableIcon, color: "linear-gradient(160deg,#5ac8fa,#007aff)", onClick: () => setPanel("timetable") },
    { label: "ผังการเรียน", group: "เรียน", icon: ListIcon, color: "linear-gradient(160deg,#ff9f7a,#ff6a3d)", onClick: () => navigate("/my-curriculum") },
    { label: "แบบฝึกหัด", group: "เรียน", icon: BookIcon, color: "linear-gradient(160deg,#6ee08a,#34c759)", onClick: () => navigate("/practice") },
    { label: "เอแมท", group: "เกม", icon: AppsIcon, color: "linear-gradient(160deg,#a78bfa,#7c3aed)", onClick: () => navigate("/games/amath") },
    { label: "UNO", group: "เกม", icon: LayersIcon, color: "linear-gradient(160deg,#ff7a7a,#e11d48)", onClick: () => navigate("/games/uno") },
    { label: "หมากฮอส", group: "เกม", icon: SquareIcon, color: "linear-gradient(160deg,#8d6e63,#4e342e)", onClick: () => navigate("/games/hos") },
    { label: "หมากรุกไทย", group: "เกม", icon: ShieldIcon, color: "linear-gradient(160deg,#c026d3,#4c1d95)", onClick: () => navigate("/games/makruk") },
    { label: "ปฏิทิน", group: "เรียน", icon: CalendarIcon, color: "linear-gradient(160deg,#ff8aa8,#ff2d55)", onClick: () => navigate("/academic-events") },
    { label: "ใบลา", group: "เช็คชื่อและลา", icon: AirplaneIcon, color: "linear-gradient(160deg,#6dd5e6,#32ade6)", onClick: () => setPanel("leave") },
    { label: "ออกนอก", group: "เช็คชื่อและลา", icon: LogOut, color: "linear-gradient(160deg,#b4b4bc,#737373)", onClick: () => setPanel("exit") },
    { label: "เช็คชื่อเข้าแถว", group: "เช็คชื่อและลา", icon: CheckmarkCircleIcon, color: "linear-gradient(160deg,#5de0b8,#30b0a0)", onClick: () => setPanel("attendance") },
    { label: "เข้าเรียน", group: "เช็คชื่อและลา", icon: CheckboxIcon, color: "linear-gradient(160deg,#4fc3f7,#1e88a8)", onClick: () => setPanel("period") },
    { label: "พฤติกรรม", group: "ของฉัน", icon: RibbonIcon, color: "linear-gradient(160deg,#ffd45e,#ffcc00)", onClick: () => setPanel("behavior") },
    { label: "บัตรเติมเงิน", group: "ของฉัน", icon: PricetagIcon, color: "linear-gradient(160deg,#d58bff,#af52de)", onClick: () => navigate("/card-topup") },
    { label: "กระเป๋า", group: "ของฉัน", icon: BriefcaseIcon, color: "linear-gradient(160deg,#b08f6e,#8e6e53)", onClick: () => setPanel("bag") },
    { label: "โปรไฟล์", group: "ของฉัน", icon: ProfileIcon, color: "linear-gradient(160deg,#a8a8b0,#6e6e78)", onClick: () => navigate("/profile") },
  ];

  const shownSubjects = islands.filter((i) => {
    const q = query.trim().toLowerCase();
    return !q || i.subject.name_th.toLowerCase().includes(q) || i.subject.code.toLowerCase().includes(q);
  });

  const focusIsland = () => navigate("/assignments");

  return (
    <div className={"pb-8"}>
      {xmas && <XmasSnow />}
      <div className="mx-auto max-w-5xl px-4 lg:px-8">
        {/* ===== Profile card (same look as the teacher home) ===== */}
        <header className={cn("mt-4 overflow-hidden rounded-[24px] bg-card text-card-foreground shadow-card lg:mt-8", xmas && "xmas-card")}>
          <div className="relative h-24 sm:h-32" style={profile ? bannerStyle(profile, coverColors, adjust.draft ?? undefined) : bannerBackground(coverColors)} {...adjust.dragProps}>
            {xmas && <XmasLights />}
            {profile && (
              <>
                <BannerAdjustOverlay adjust={adjust} />
                <button
                  type="button"
                  aria-label="เปลี่ยน Cover"
                  aria-expanded={pickerOpen}
                  onClick={() => setPickerOpen((o) => !o)}
                  className={cn("absolute left-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/85 text-accent shadow-card transition-transform active:scale-95", FOCUS)}
                >
                  <PaletteIcon className="h-5 w-5" />
                </button>
                {pickerOpen && (
                  <>
                    <button type="button" aria-label="ปิด" className="fixed inset-0 z-10 cursor-default" onClick={() => setPickerOpen(false)} />
                    <div className="absolute left-3 top-14 z-20 w-72 max-w-[calc(100vw-3rem)] space-y-3 rounded-2xl bg-card p-3 text-card-foreground shadow-lg ring-1 ring-border">
                      <p className="text-sm font-semibold">Cover</p>
                      <div className="grid grid-cols-3 gap-2">
                        {BANNER_PRESETS.map((p) => (
                          <button
                            key={p.name}
                            type="button"
                            title={p.name}
                            aria-label={p.name}
                            onClick={() => setBannerColors(p.colors, true)}
                            className={cn(
                              "h-10 rounded-xl ring-offset-2 ring-offset-card transition-shadow",
                              p.colors.join() === bannerColors.join() && "ring-2 ring-accent",
                            )}
                            style={bannerBackground(p.colors)}
                          />
                        ))}
                      </div>
                      <BannerUpload profile={profile} onAdjust={() => { setPickerOpen(false); adjust.start(); }} />
                    </div>
                  </>
                )}
              </>
            )}
            <button
              type="button"
              aria-label="ค้นหาวิชา"
              onClick={() => setPanel("subjects")}
              className={cn("absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/85 text-accent shadow-card transition-transform active:scale-95", FOCUS)}
            >
              <Search className="h-5 w-5" />
            </button>
          </div>
          <div className="px-4 pb-4 sm:px-6 sm:pb-5">
            <button type="button" aria-label="ดูรูปโปรไฟล์ขนาดใหญ่" onClick={() => setAvatarOpen(true)} className={cn("relative z-10 -mt-10 block h-20 w-20 rounded-full sm:-mt-12 sm:h-24 sm:w-24", FOCUS)}>
              {profile && <Avatar name={profileFullName(profile)} src={avatarUrl(profile)} className="h-20 w-20 text-3xl ring-4 ring-card sm:h-24 sm:w-24" />}
            </button>
            <h1 className="mt-3 min-h-8 truncate font-heading text-2xl font-bold tracking-[-0.02em] sm:min-h-9 sm:text-3xl">
              {myStudent ? `${myStudent.first_name} ${myStudent.last_name}` : profile ? profileFullName(profile) : ""}
            </h1>
            {/* min-h-9 = the dl's height (text-xs 16px + text-sm 20px): myStudent loads after profile, so reserve the row. */}
            <div className="mt-3 min-h-9">
            {myStudent && (
              <dl className="grid grid-cols-3 gap-3 text-sm">
                {[
                  ["เลขประจำตัว", myStudent.student_code],
                  ["แผนก", departments.find((d) => d.id === myStudent.department_id)?.name ?? "-"],
                  ["ระดับชั้น", gradeLevel ? gradeShortLabel(gradeLevel.code) : "-"],
                ].map(([label, value]) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="truncate font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            </div>
          </div>
        </header>

        <div className="mt-4">
          <div className="min-w-0">
            {/* ===== App-icon menu, grouped by purpose ===== */}
            <nav aria-label="เมนูลัด" className="mt-6 space-y-5">
              {MENU_GROUPS.map((group) => (
                <section key={group} aria-label={group}>
                  <h2 className="xmas-h mb-2 px-3 text-[13px] font-semibold text-muted-foreground">
                    {xmas && <span aria-hidden className="mr-1">{XMAS_GROUP_ICON[MENU_GROUPS.indexOf(group)]}</span>}
                    {group}
                  </h2>
                  <ul className={cn("grid grid-cols-4 gap-y-4 rounded-[22px] bg-card px-2 py-4 shadow-card lg:grid-cols-6", xmas && "xmas-card")}>
                    {menu.filter((m) => m.group === group).map((m) => (
                      <li key={m.label} className="flex justify-center">
                        <button
                          type="button"
                          onClick={m.onClick}
                          className={cn("group flex w-[4.75rem] touch-manipulation flex-col items-center gap-1.5 rounded-xl py-0.5 [-webkit-tap-highlight-color:transparent]", FOCUS)}
                        >
                          <span className="relative transition-transform duration-[120ms] ease-[cubic-bezier(0.23,1,0.32,1)] group-active:scale-[0.94] motion-reduce:transition-none motion-reduce:group-active:scale-100">
                            <IconSquare icon={m.icon} color={m.color} className="h-14 w-14" />
                            {!!m.badge && (
                              <span className="absolute -right-1.5 -top-1.5 min-w-[1.25rem] rounded-full bg-destructive px-1 text-center text-[12px] font-semibold leading-5 text-white ring-2 ring-card">
                                {m.badge > 99 ? "99+" : m.badge}
                              </span>
                            )}
                          </span>
                          <span className="w-full truncate text-center text-[12px] leading-4 text-foreground">{m.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </nav>
          </div>
        </div>
      </div>

      {createPortal(
        <AnimatePresence>
          {avatarOpen && profile && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="รูปโปรไฟล์"
              className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-sm"
              initial={reduce ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setAvatarOpen(false)}
            >
              <motion.div
                initial={reduce ? false : { scale: 0.3, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.3, opacity: 0 }}
                transition={{ type: "spring", stiffness: 320, damping: 26 }}
                onClick={(e) => e.stopPropagation()}
              >
                <Avatar name={profileFullName(profile)} src={avatarUrl(profile)} className="h-[min(80vw,22rem)] w-[min(80vw,22rem)] text-8xl ring-4 ring-white shadow-2xl" />
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}

      <Sheet
        open={panel !== null}
        onOpenChange={(o) => !o && setPanel(null)}
        title={panel ? PANEL_TITLE[panel] : ""}
        closable
        wide={panel === "timetable" ? "full" : false}
        bodyClassName="[&_.page-fill]:min-h-0 [&_.page-fill]:pb-0"
      >
        {panel === "timetable" && <Timetable />}
        {myStudent && profile && panel === "attendance" && <AttendanceSummarySection student={myStudent} />}
        {myStudent && profile && panel === "period" && <StudentPeriodAttendanceSection student={myStudent} />}
        {myStudent && profile && panel === "behavior" && <BehaviorScoreSection student={myStudent} showName={false} />}
        {myStudent && profile && panel === "leave" && <StudentLeaveSection student={myStudent} submittedBy={profile.id} showName={false} />}
        {myStudent && profile && panel === "exit" && <StudentExitSection student={myStudent} submittedBy={profile.id} />}
        {panel === "bag" && <Inventory badges={badges} rank={rank} exp={lifeExp} />}
        {panel === "subjects" && (
          <div className="space-y-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ค้นหาชื่อหรือรหัสวิชา"
                aria-label="ค้นหาวิชา"
                className="h-11 w-full rounded-xl border border-input bg-card pl-9 pr-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20 md:h-10 md:text-sm"
              />
            </div>
            {shownSubjects.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">ไม่พบวิชา</p>
            ) : (
              <ul className="space-y-2">
                {shownSubjects.map((isl) => (
                  <li key={isl.subject.id}>
                    <button
                      type="button"
                      onClick={() => {
                        focusIsland();
                        setPanel(null);
                      }}
                      className={cn("flex w-full items-center gap-3 rounded-[14px] bg-card p-3 text-left active:bg-foreground/[0.08]", FOCUS)}
                    >
                      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-xl", gradientOf(isl.areaCode))} aria-hidden>
                        {AREA_EMOJI[isl.areaCode] ?? AREA_EMOJI.other}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{isl.subject.name_th}</span>
                        <span className="block text-xs text-muted-foreground">
                          {isl.subject.code} · ส่งแล้ว {isl.submitted}/{isl.total}
                        </span>
                      </span>
                      {isl.pending.length > 0 && (
                        <span className="rounded-full bg-destructive px-2 text-xs font-bold leading-5 text-white">{isl.pending.length}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Sheet>

      {myStudent && (
        <SubmitSheet item={battle} student={myStudent} scoreInfo={battle ? (scores?.get(battle.id) ?? null) : null} onClose={() => setBattle(null)} />
      )}
    </div>
  );
}
