// Warm a route's chunk before the click. Same specifier as the lazy() in App.tsx, so the
// browser reuses the one module request and the route opens without the Suspense spinner.
const loaders: Record<string, () => Promise<unknown>> = {
  "/users": () => import("@/routes/Users"),
  "/roster": () => import("@/routes/Roster"),
  "/classrooms": () => import("@/routes/Classrooms"),
  "/status": () => import("@/routes/StatusManagement"),
  "/subjects": () => import("@/routes/Subjects"),
  "/subject-covers": () => import("@/routes/SubjectCovers"),
  "/curriculum": () => import("@/routes/Curriculum"),
  "/map": () => import("@/routes/StudyMap"),
  "/curriculum-map": () => import("@/routes/CurriculumMap"),
  "/my-curriculum": () => import("@/routes/MyCurriculum"),
  "/enrollment": () => import("@/routes/Enrollment"),
  "/teaching-load": () => import("@/routes/TeachingLoad"),
  "/timetable": () => import("@/routes/Timetable"),
  "/sports-day": () => import("@/routes/SportsDay"),
  "/academic-events": () => import("@/routes/AcademicEvents"),
  "/teaching-plan": () => import("@/routes/TeachingPlan"),
  "/score-recording": () => import("@/routes/ScoreRecording"),
  "/attendance": () => import("@/routes/Attendance"),
  "/period-attendance": () => import("@/routes/PeriodAttendance"),
  "/behavior": () => import("@/routes/BehaviorScore"),
  "/exam-bank": () => import("@/routes/ExamBank"),
  "/exams": () => import("@/routes/Exams"),
  "/practice": () => import("@/routes/Practice"),
  "/games/amath": () => import("@/routes/AMath"),
  "/games/uno": () => import("@/routes/Uno"),
  "/assignments": () => import("@/routes/Assignments"),
  "/my-scores": () => import("@/routes/MyScores"),
  "/time-tracking": () => import("@/routes/TimeTracking"),
  "/leave": () => import("@/routes/Leave"),
  "/employees": () => import("@/routes/Employees"),
  "/duty-roster": () => import("@/routes/DutyRoster"),
  "/tuition": () => import("@/routes/Tuition"),
  "/card-topup": () => import("@/routes/CardTopup"),
  "/student-cards": () => import("@/routes/StudentCards"),
  "/line-notifications": () => import("@/routes/LineNotifications"),
  "/profile": () => import("@/routes/Profile"),
};

/** Spread onto a nav item: loads the target chunk on hover, keyboard focus or touch. */
export const prefetchProps = (to: string) => {
  const go = () => void loaders[to]?.().catch(() => {});
  return { onPointerEnter: go, onFocus: go, onTouchStart: go };
};

/** Warm the busiest routes once the browser is idle, skipping data-saver and slow links. */
export function prefetchIdle(paths: string[]) {
  const conn = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? "")) return;
  const run = () => paths.forEach((p) => void loaders[p]?.().catch(() => {}));
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 5000 });
  else setTimeout(run, 2000);
}
