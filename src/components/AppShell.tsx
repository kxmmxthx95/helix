import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { FiSidebar } from "react-icons/fi";
import { Suspense, useEffect, useRef, useState } from "react";
import {
  AirplaneIcon,
  AppsIcon,
  BarChartIcon,
  BookIcon,
  LayersIcon,
  SquareIcon,
  MicIcon,
  GiftIcon,
  ImageIcon,
  BriefcaseIcon,
  CalendarIcon,
  ChevronBack,
  ChevronDown,
  CheckmarkCircleIcon,
  ClipboardIcon,
  CloudOff,
  CheckboxOutlineIcon,
  DocumentTextIcon,
  GraduationCap,
  HomeIcon,
  LayoutDashboard,
  LocationIcon,
  LibraryIcon,
  LogOut,
  MenuIcon,
  Monitor,
  Moon,
  NotificationIcon,
  PersonAddIcon,
  PricetagIcon,
  RibbonIcon,
  RefreshIcon,
  SettingsIcon,
  SportIcon,
  UpdateIcon,
  ShieldIcon,
  Sun,
  TimeIcon,
  TimetableIcon,
  Users,
  WatchIcon,
} from "@/components/icons";
import { prefetchProps } from "@/lib/routePrefetch";
import { Navigate, NavLink, useLocation, useNavigate, useOutlet } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { GlyphTile, SECTION_TONE } from "@/components/IconTile";
import { Sheet } from "@/components/Sheet";
import { MobileHeaderProvider, useMobileHeaderSlot } from "@/components/MobileHeaderSlot";
import { useTheme } from "@/components/ThemeProvider";
import { useToast } from "@/components/Toast";
import { applyUpdate, checkForUpdate, pendingOps, useUpdateReady } from "@/lib/swUpdate";
import { Avatar, Button, PageSpinner, Select } from "@/components/ui";
import { avatarUrl, useUploadAvatar } from "@/hooks/useAvatar";
import { useOutboxSync } from "@/hooks/useOutboxSync";
import { useRoleSubtitle } from "@/hooks/useProfiles";
import { useSchoolSettings } from "@/hooks/useSettings";
import { profileFullName } from "@/lib/database.types";
import {
  canApproveExams,
  canIssueBarcode,
  canManage,
  canManageAcademic,
  canManageUsers,
  isCashierOnly,
  isDeptHead,
  isOrgWide,
  ROLE_LABEL,
  ROLES,
  type Role,
} from "@/lib/roles";
import { cn } from "@/lib/utils";

const TABS = [
  {
    to: "/",
    label: "Dashboard",
    icon: LayoutDashboard,
    section: "", // bare top-level link: no group header / collapsible
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/users",
    label: "ผู้ใช้งาน",
    icon: Users,
    section: "บริหารจัดการ",
    managerOnly: true,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/roster",
    label: "นักเรียน",
    icon: GraduationCap,
    section: "บริหารจัดการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    hideFromStudent: true,
  },
  {
    to: "/classrooms",
    label: "ห้องเรียน",
    icon: HomeIcon,
    section: "บริหารจัดการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/status",
    label: "จัดการสถานภาพ",
    icon: AppsIcon,
    section: "บริหารจัดการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: true,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/subjects",
    label: "คลังรายวิชา",
    icon: BookIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: true,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/subject-covers",
    label: "จัดปกรายวิชา",
    icon: ImageIcon,
    section: "งานวิชาการ",
    managerOnly: true, // canManageUsers = super_admin only
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/curriculum",
    label: "หลักสูตร",
    icon: LibraryIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: true,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/map",
    label: "แผนที่",
    icon: LocationIcon,
    section: "งานวิชาการ",
    managerOnly: true, // canManageUsers = super_admin only
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/curriculum-map",
    label: "ผังการเรียน",
    icon: LibraryIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/enrollment",
    label: "ลงทะเบียน",
    icon: PersonAddIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: true,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/teaching-load",
    label: "ภาระงานสอน",
    icon: TimeIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: true,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/timetable",
    label: "ตารางสอน",
    icon: TimetableIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/sports-day",
    label: "กีฬาสี",
    icon: SportIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/teaching-docs",
    label: "เอกสารการสอน",
    icon: DocumentTextIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/doc-style",
    label: "รูปแบบเอกสาร",
    icon: DocumentTextIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: true,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    hideFromStudent: true,
  },
  {
    to: "/academic-events",
    label: "ปฏิทินกิจกรรม",
    icon: CalendarIcon,
    section: "งานวิชาการ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
  {
    to: "/teaching-plan",
    label: "แผนการสอน",
    icon: ClipboardIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    hideFromStudent: true,
  },
  {
    to: "/score-recording",
    label: "บันทึกคะแนน",
    icon: DocumentTextIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/attendance",
    label: "เช็คชื่อเข้าแถว",
    icon: CheckmarkCircleIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/period-attendance",
    label: "เช็คชื่อเข้าเรียน",
    icon: CheckboxOutlineIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/behavior",
    label: "คะแนนพฤติกรรม",
    icon: RibbonIcon,
    section: "การสอนและห้องเรียน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/exam-bank",
    label: "คลังข้อสอบ",
    icon: LibraryIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/exams",
    label: "สอบออนไลน์",
    icon: DocumentTextIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    teacherOrStudentOrParentOnly: true,
  },
  {
    to: "/practice",
    label: "แบบฝึกหัด",
    icon: BookIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    // Own flag, not teacherOrStudentOrParentOnly (shared with /exams) —
    // a manager (canManage) also curates practice sets org/department-wide,
    // matching can_write_practice_subject's can_manage() grant (0053).
    teacherOrManagerOnly: false,
    teacherOrStudentOrParentOnly: false,
    teacherOrManagerOrStudentOrParentOnly: true,
  },
  {
    to: "/assignments",
    label: "งาน",
    icon: CheckboxOutlineIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    studentOrParentOnly: true,
  },
  {
    to: "/my-scores",
    label: "ดูคะแนน",
    icon: RibbonIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    studentOrParentOnly: true,
  },
  {
    to: "/guidance",
    label: "แนะแนว",
    icon: BriefcaseIcon,
    section: "สอบและแบบฝึกหัด",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    studentOrParentOnly: true,
  },
  {
    to: "/games/amath",
    label: "เอแมท",
    icon: AppsIcon,
    section: "เกม",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/games/uno",
    label: "UNO",
    icon: LayersIcon,
    section: "เกม",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/games/hos",
    label: "หมากฮอส",
    icon: SquareIcon,
    section: "เกม",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/games/makruk",
    label: "หมากรุกไทย",
    icon: ShieldIcon,
    section: "เกม",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/tools/gift-draw",
    label: "สุ่มแลกของขวัญ",
    icon: GiftIcon,
    section: "เครื่องมือ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/tools/noise",
    label: "วัดความดัง",
    icon: MicIcon,
    section: "เครื่องมือ",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
    hideFromStudent: true,
  },
  {
    to: "/time-tracking",
    label: "เวลาทำงาน",
    icon: WatchIcon,
    section: "บุคลากร",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    // "ทุก role ยกเว้น student/parent" คือ teacher หรือ canManage() พอดี — ไม่ต้องเพิ่ม flag ใหม่
    // (ตัดรายบทบาทเพิ่มเติมด้วย school_settings.time_tracking_roles ในตัวกรอง `tabs` ข้างล่าง)
    teacherOrManagerOnly: true,
  },
  {
    to: "/leave",
    label: "จัดการลา",
    icon: AirplaneIcon,
    section: "บุคลากร",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/employees",
    label: "ข้อมูลบุคลากร",
    icon: BriefcaseIcon,
    section: "บุคลากร",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/duty-roster",
    label: "เวรประจำวัน",
    icon: ShieldIcon,
    section: "บุคลากร",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: true,
  },
  {
    to: "/tuition",
    label: "ค่าเทอม",
    icon: BarChartIcon,
    section: "การเงิน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    orgWideOrParentOnly: true,
  },
  {
    to: "/card-topup",
    label: "จัดการ POS",
    icon: PricetagIcon,
    section: "การเงิน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    cardTopupOnly: true,
  },
  {
    to: "/student-cards",
    label: "บัตรเติมเงิน",
    icon: PricetagIcon,
    section: "การเงิน",
    managerOnly: false,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
    cardIssueOnly: true,
  },
  {
    to: "/line-notifications",
    label: "แจ้งเตือนไลน์",
    icon: NotificationIcon,
    section: "สนับสนุน",
    managerOnly: true,
    orgWideOnly: false,
    deptManagerOnly: false,
    academicManagerOnly: false,
    teacherOrManagerOnly: false,
  },
];

function NavIcon({ icon, section }: { icon: (p: { className?: string }) => React.JSX.Element; section: string }) {
  return <GlyphTile icon={icon} tone={SECTION_TONE[section] ?? "bg-slate-500"} />;
}

const SIDEBAR_KEY = "helix-sidebar-collapsed";

const navDrawerLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    "group font-ui tappable flex min-h-10 items-center gap-3 rounded-lg px-3 py-1.5 text-[13px] font-medium transition-colors",
    isActive ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-foreground/5",
  );

/** Bare top-level link (no group): looks like a section header, no icon. */
const navDrawerTopLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    "tappable flex items-center rounded-lg px-3 py-2 text-[15px] font-semibold transition-colors",
    isActive ? "bg-muted text-foreground" : "text-foreground hover:bg-foreground/5",
  );

/** Staff (ธุรการ)-only accounts: teaching, exam, game and tool sections and most of งานวิชาการ are off limits (menu and URL). */
const STAFF_HIDDEN_SECTIONS = ["การสอนและห้องเรียน", "สอบและแบบฝึกหัด", "เกม", "เครื่องมือ"];
const STAFF_ACADEMIC_ALLOWED = ["/curriculum", "/enrollment", "/academic-events"];
const staffHides = (t: { section: string; to: string }) =>
  STAFF_HIDDEN_SECTIONS.includes(t.section) || (t.section === "งานวิชาการ" && !STAFF_ACADEMIC_ALLOWED.includes(t.to));

const pathDepth = (p: string) => p.split("/").filter(Boolean).length;

/** iOS-style navigation transition (phones only): 1 = push, -1 = pop, 0 = crossfade. */
const IOS_EASE = [0.32, 0.72, 0, 1] as const;
const pageVariants = {
  enter: (d: number) => (d === 1 ? { x: "100%" } : d === -1 ? { x: "-30%", opacity: 0.6 } : { opacity: 0 }),
  center: (d: number) => ({ x: 0, opacity: 1, zIndex: d === -1 ? 1 : 2 }),
  exit: (d: number) =>
    d === 1 ? { x: "-30%", opacity: 0.6, zIndex: 1 } : d === -1 ? { x: "100%", zIndex: 2 } : { opacity: 0 },
};

/**
 * Adaptive shell:
 * - phone / tablet (< lg): top header with hamburger -> left-side nav drawer, shared px-3
 * - desktop (lg+): equal p-2 gutter; sidebar can collapse to icon rail
 * Outer frame never scrolls — only the main pane does.
 */
export function AppShell() {
  return (
    <MobileHeaderProvider>
      <AppShellInner />
    </MobileHeaderProvider>
  );
}

function AppShellInner() {
  const mobileHeaderEnd = useMobileHeaderSlot();
  const { profile, actualRoles, viewAsRole, setViewAsRole, signOut, refreshProfile } = useAuth();
  const isActualSuperAdmin = actualRoles.includes("super_admin");
  const roleSubtitle = useRoleSubtitle(profile?.id, profile?.roles ?? []);
  const displayName = profile ? profileFullName(profile) : "Helix";
  const { preference, cycle } = useTheme();
  const { online } = useOutboxSync();
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const outlet = useOutlet();
  const reduceMotion = useReducedMotion();
  const [isMobile, setIsMobile] = useState(() => window.matchMedia("(max-width: 1023px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px)");
    const on = () => setIsMobile(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // Navigation direction, derived once per pathname change. Drawer navigation crossfades instead of sliding.
  const drawerNav = useRef(false);
  const prevPath = useRef(location.pathname);
  const navDir = useRef<-1 | 0 | 1>(0);
  if (prevPath.current !== location.pathname) {
    const d = pathDepth(location.pathname) - pathDepth(prevPath.current);
    navDir.current = drawerNav.current || reduceMotion || d === 0 ? 0 : d > 0 ? 1 : -1;
    drawerNav.current = false;
    prevPath.current = location.pathname;
  }
  const closeNav = () => {
    drawerNav.current = true;
    setNavOpen(false);
  };
  const uploadAvatar = useUploadAvatar();
  const avatarFileRef = useRef<HTMLInputElement>(null);
  const avatarSrc = profile ? avatarUrl(profile) : null;
  const maySeeSettings = !!profile && (isOrgWide(profile.roles) || isDeptHead(profile.roles));
  const { data: schoolSettings } = useSchoolSettings();
  // Student and teacher homepages carry no title text or header divider (see Dashboard.tsx).
  // Gift draw paints its own dark green page: the phone header matches it instead of showing the white glass bar.
  const darkHeader = location.pathname.startsWith("/tools/gift-draw");
  const isStudentHome = !!profile && (profile.roles.includes("student") || profile.roles.includes("teacher")) && location.pathname === "/";

  const canPickAvatar = !!profile && !profile.roles.includes("student");
  const pickAvatar = () => avatarFileRef.current?.click();
  const onAvatarChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !profile) return;
    try {
      await uploadAvatar.mutateAsync({ file, profileId: profile.id });
      await refreshProfile();
    } catch {
      toast("อัปโหลดรูปไม่สำเร็จ", "error");
    }
  };

  const avatarInput = (
    <input ref={avatarFileRef} type="file" accept="image/*" className="hidden" onChange={onAvatarChosen} />
  );
  const [navOpen, setNavOpen] = useState(false);
  // Mobile drawer: sections collapsible; on each open only the current page's section is expanded.
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0");
    } catch {
      /* ignore quota / private mode */
    }
  }, [collapsed]);

  const tabs = TABS.filter(
    (t) =>
      (!t.managerOnly || (profile && canManageUsers(profile.roles))) &&
      (!t.orgWideOnly || (profile && isOrgWide(profile.roles))) &&
      (!t.deptManagerOnly || (profile && canManage(profile.roles))) &&
      (!t.academicManagerOnly || (profile && canManageAcademic(profile.roles))) &&
      (!t.teacherOrManagerOnly ||
        (profile && (profile.roles.includes("teacher") || canManage(profile.roles)))) &&
      (!t.studentOrParentOnly ||
        (profile && (profile.roles.includes("student") || profile.roles.includes("parent")))) &&
      (!t.teacherOrStudentOrParentOnly ||
        (profile &&
          (profile.roles.includes("teacher") ||
            profile.roles.includes("student") ||
            profile.roles.includes("parent") ||
            canApproveExams(profile.roles)))) &&
      (!t.teacherOrManagerOrStudentOrParentOnly ||
        (profile &&
          (profile.roles.includes("teacher") ||
            canManage(profile.roles) ||
            profile.roles.includes("student") ||
            profile.roles.includes("parent")))) &&
      (!t.orgWideOrParentOnly || (profile && (isOrgWide(profile.roles) || profile.roles.includes("parent")))) &&
      (!t.cardIssueOnly || (profile && canIssueBarcode(profile.roles))) &&
      (!t.cardTopupOnly || (profile && (isOrgWide(profile.roles) || profile.roles.includes("cashier") || profile.roles.includes("parent")))) &&
      (!profile || !profile.roles.every((r) => r === "staff") || !staffHides(t)) &&
      // A cashier-only account sees nothing but the POS screen.
      (!profile || !isCashierOnly(profile.roles) || t.to === "/card-topup") &&
      (!t.hideFromStudent || !profile || !profile.roles.includes("student")) &&
      // /time-tracking is further gated by the school-wide per-role toggle (migration 0032).
      // (managers keep it for the "รายงานการมาทำงาน" tab even when their role's clock is off).
      (t.to !== "/time-tracking" ||
        (profile &&
          (canManage(profile.roles) || profile.roles.some((r) => schoolSettings?.time_tracking_roles.includes(r))))),
  );

  // Direct URL to a section hidden from staff-only accounts: back to the home page.
  const staffBlocked =
    !!profile &&
    profile.roles.every((r) => r === "staff") &&
    TABS.some((t) => t.to !== "/" && staffHides(t) && (location.pathname === t.to || location.pathname.startsWith(`${t.to}/`)));
  const page = staffBlocked ? <Navigate to="/" replace /> : outlet;

  const tabSections: { section: string; items: typeof tabs }[] = [];
  for (const tab of tabs) {
    const group = tabSections.find((g) => g.section === tab.section);
    if (group) group.items.push(tab);
    else tabSections.push({ section: tab.section, items: [tab] });
  }

  useEffect(() => {
    if (!navOpen) return;
    const cur = tabs.find((t) => (t.to === "/" ? location.pathname === "/" : location.pathname.startsWith(t.to)));
    setOpenSections(new Set(cur ? [cur.section] : []));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navOpen]);

  const pageTitle =
    tabs.find((t) => t.to === location.pathname || (t.to === "/" && location.pathname === "/"))?.label ??
    (location.pathname === "/settings"
      ? "ตั้งค่าระบบ"
      : location.pathname === "/profile"
        ? "โปรไฟล์"
        : location.pathname.startsWith("/card-topup/")
          ? "เติมเงิน"
          : // sub-pages (e.g. /teaching-plan/:id) keep their menu's name
            tabs.find((t) => t.to !== "/" && location.pathname.startsWith(`${t.to}/`))?.label ?? "ระบบจัดการสถานศึกษา");

  const themeLabel =
    preference === "system" ? "ตามระบบ" : preference === "dark" ? "โหมดมืด" : "โหมดสว่าง";

  const footerIconClass = (active = false) =>
    cn(
      "tappable flex h-10 items-center justify-center rounded-lg transition-colors",
      collapsed ? "w-10" : "flex-1",
      active ? "bg-card text-foreground shadow-[inset_0_1px_3px_rgb(0_0_0/0.12)]" : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
    );

  const themeButton = (
    <Button
      variant="ghost"
      size="icon"
      onClick={cycle}
      aria-label={`Theme: ${preference}. Tap to cycle.`}
      title={`Theme: ${preference}`}
      className="text-muted-foreground"
    >
      {preference === "system" ? (
        <Monitor className="h-3 w-3" />
      ) : preference === "dark" ? (
        <Sun className="h-3 w-3" />
      ) : (
        <Moon className="h-3 w-3" />
      )}
    </Button>
  );

  const settingsButton = maySeeSettings && (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => {
        drawerNav.current = true;
        setNavOpen(false);
        navigate("/settings");
      }}
      aria-label="ตั้งค่าระบบ"
      title="ตั้งค่าระบบ"
      className={location.pathname === "/settings" ? "text-foreground" : "text-muted-foreground"}
    >
      <SettingsIcon className="h-3 w-3" />
    </Button>
  );

  const [updating, setUpdating] = useState(false);
  const updateReady = useUpdateReady();
  const updateApp = async () => {
    if (updating) return;
    setUpdating(true);
    try {
      const r = await checkForUpdate();
      if (r === "unsupported") return toast("ไม่รองรับการอัปเดตในโหมดนี้", "error");
      if (r === "latest") return toast("เป็นเวอร์ชันล่าสุดแล้ว");
      const n = await pendingOps();
      if (n > 0 && !confirm(`มี ${n} รายการยังไม่ได้ซิงก์ อัปเดตตอนนี้ต่อไหม?`)) return;
      toast("กำลังอัปเดต…");
      await applyUpdate();
    } catch {
      toast("ตรวจสอบการอัปเดตไม่สำเร็จ", "error");
    } finally {
      setUpdating(false);
    }
  };
  const updateButton = (
    <Button variant="ghost" size="icon" onClick={updateApp} disabled={updating} aria-label="อัปเดตแอป" title={updateReady ? "มีเวอร์ชันใหม่ กดเพื่ออัปเดต" : "อัปเดตแอป"} className="relative text-muted-foreground">
      {updating ? <RefreshIcon className="h-3.5 w-3.5 animate-spin" /> : <UpdateIcon className="h-3.5 w-3.5" />}
      {updateReady && <span aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-destructive" />}
    </Button>
  );

  const signOutButton = (
    <Button variant="ghost" size="icon" onClick={signOut} aria-label="ออกจากระบบ" className="text-muted-foreground">
      <LogOut className="h-3.5 w-3.5" />
    </Button>
  );

  const menuButton = (
    <Button variant="ghost" size="icon" onClick={() => setNavOpen(true)} aria-label="เมนู" title="เมนู" className={cn(darkHeader && "text-white hover:bg-white/10 hover:text-white")}>
      <MenuIcon className="h-3 w-3" />
    </Button>
  );

  const avatarButton = (avatarClassName?: string) => (
    <button type="button" onClick={pickAvatar} disabled={!canPickAvatar} title={canPickAvatar ? "เปลี่ยนรูปโปรไฟล์" : undefined} className="rounded-full">
      <Avatar name={displayName} src={avatarSrc} className={avatarClassName} />
    </button>
  );

  const sidebarToggle = (
    <Button
      variant="ghost"
      size="icon"
      className="hover:bg-transparent active:bg-transparent"
      onClick={() => setCollapsed((v) => !v)}
      aria-label={collapsed ? "ขยายแถบด้านข้าง" : "หุบแถบด้านข้าง"}
      aria-expanded={!collapsed}
      title={collapsed ? "ขยายแถบด้านข้าง" : "หุบแถบด้านข้าง"}
    >
      <FiSidebar className="h-3.5 w-3.5" />
    </Button>
  );

  return (
    <div
      className={cn(
        "app-shell fixed inset-0 flex overflow-hidden overscroll-none [@media(display-mode:standalone)]:min-h-[100lvh] max-lg:flex-col max-lg:gap-0 max-lg:p-0 lg:flex-row lg:p-2",
        // iPad/touch: full-bleed, no floating-card frame (p-2 strip showed as a bottom border)
        "[@media(pointer:coarse)]:p-0 [@media(pointer:coarse)]:gap-0 lg:[@media(pointer:coarse)]:pt-[env(safe-area-inset-top,0px)] lg:[@media(pointer:coarse)]:pb-[env(safe-area-inset-bottom,0px)]",
        collapsed ? "lg:gap-0" : "lg:gap-2",
      )}
    >
      <div className="absolute inset-0 z-0 bg-background lg:bg-shell" aria-hidden />

      {/* Desktop sidebar toggle — fixed at header slot (p-2 + px-3) whether expanded or collapsed */}
      <div className="pointer-events-none absolute left-3 top-4 z-20 hidden lg:block [@media(pointer:coarse)]:top-[calc(1rem+env(safe-area-inset-top,0px))]">
        <div className="pointer-events-auto">{sidebarToggle}</div>
      </div>

      {/* Desktop sidebar — w-0 when collapsed; toggle stays in the slot above. */}
      <aside
        className={cn(
          "font-ui bg-shell relative z-10 hidden shrink-0 flex-col overflow-hidden transition-[width] duration-200 ease-ios lg:flex",
          collapsed ? "w-0" : "w-60",
        )}
      >
        <div className="flex h-12 shrink-0 items-center px-3">
          <img src="/logo.webp" alt="Helix" className="ml-auto h-6 w-auto dark:invert" />
        </div>

        <nav
          className={cn(
            "scrollbar-hidden flex flex-1 flex-col gap-4 overflow-y-auto py-2",
            collapsed ? "px-1.5" : "px-3",
          )}
        >
          {tabSections.map(({ section, items }) => (
            <div key={section}>
              {!section ? null : collapsed ? (
                <div className="mx-2 mb-2 border-t border-border/60" />
              ) : (
                <p className="px-2.5 pb-1.5 text-xs font-medium text-muted-foreground">{section}</p>
              )}
              <div className="flex flex-col gap-0.5">
                {items.map(({ to, label, icon: Icon }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={to === "/"}
                    title={label}
                    {...prefetchProps(to)}
                    className={({ isActive }) =>
                      cn(
                        "group font-ui tappable flex items-center rounded-lg text-[13px] font-semibold transition-colors",
                        collapsed ? "justify-center px-0 py-2" : "gap-2.5 px-2 py-1.5",
                        isActive
                          ? "bg-accent text-accent-foreground"
                          : "text-foreground hover:bg-foreground/5",
                      )
                    }
                  >
                    <NavIcon icon={Icon} section={section} />
                    {!collapsed && <span className="truncate">{label}</span>}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>

        <div className={cn("mt-auto flex flex-col gap-2 border-t border-border/60", collapsed ? "items-center px-1.5 py-2" : "p-3")}>
          {collapsed ? (
            avatarButton("h-7 w-7 text-[10px]")
          ) : (
            <div className="space-y-2 rounded-xl bg-card p-2.5 shadow-card">
              <div className="flex items-center gap-2.5">
                {avatarButton("h-9 w-9 text-xs")}
                <button type="button" onClick={() => navigate("/profile")} className="tappable min-w-0 flex-1 text-left">
                  <p className="truncate text-[13px] font-semibold leading-tight">{displayName}</p>
                  {profile && <p className="truncate text-[11px] leading-tight text-muted-foreground">{roleSubtitle}</p>}
                </button>
              </div>
              {isActualSuperAdmin && (
                <Select
                  className="h-8 text-xs"
                  value={viewAsRole ?? ""}
                  onChange={(e) => setViewAsRole((e.target.value || null) as Role | null)}
                  aria-label="ดูมุมมองบทบาท"
                  title="ดูมุมมองบทบาท (เมนู/สิทธิ์เท่านั้น ข้อมูลยังเป็นของผู้ดูแลระบบสูงสุด)"
                >
                  <option value="">ผู้ดูแลระบบสูงสุด (จริง)</option>
                  {ROLES.filter((r) => r !== "super_admin").map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          )}
          <div className={cn("hidden lg:flex", collapsed ? "flex-col items-center gap-1" : "gap-1")}>
            {maySeeSettings && (
              <button
                type="button"
                onClick={() => navigate("/settings")}
                title="ตั้งค่าระบบ"
                aria-label="ตั้งค่าระบบ"
                className={footerIconClass(location.pathname === "/settings")}
              >
                <SettingsIcon className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={cycle}
              title={themeLabel}
              aria-label={`Theme: ${preference}. Tap to cycle.`}
              className={footerIconClass()}
            >
              {preference === "system" ? <Monitor className="h-4 w-4" /> : preference === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={updateApp}
              disabled={updating}
              title={updateReady ? "มีเวอร์ชันใหม่ กดเพื่ออัปเดต" : "อัปเดตแอป"}
              aria-label="อัปเดตแอป"
              className={cn(footerIconClass(), "relative")}
            >
              {updating ? <RefreshIcon className="h-4 w-4 animate-spin" /> : <UpdateIcon className="h-4 w-4" />}
              {updateReady && <span aria-hidden className="absolute right-1 top-1 h-2 w-2 rounded-full bg-destructive" />}
            </button>
            <button
              type="button"
              onClick={signOut}
              title="ออกจากระบบ"
              aria-label="ออกจากระบบ"
              className={cn(footerIconClass(), "hover:bg-destructive/10 hover:text-destructive")}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
      {avatarInput}

      {/* Main pane */}
      <div className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden bg-background max-lg:rounded-none max-lg:shadow-none lg:rounded-2xl lg:shadow-card [@media(pointer:coarse)]:rounded-none [@media(pointer:coarse)]:shadow-none">
        <header
          className={cn(
            "sticky top-0 z-20 shrink-0 pt-safe lg:hidden",
            darkHeader ? "bg-[#002717] text-white" : "glass",
          )}
        >
          {/* Title centered between the menu and the end slot; pt-safe on the header keeps it clear of the Dynamic Island */}
          <div className="relative flex h-12 items-center gap-2 px-shell">
            {menuButton}
            {!isStudentHome && (
              <p className={cn("font-heading pointer-events-none absolute inset-x-0 mx-auto max-w-[60%] truncate text-center text-[17px] font-semibold tracking-[-0.01em]", darkHeader ? "text-white" : "text-foreground")}>
                {pageTitle}
              </p>
            )}
            {mobileHeaderEnd ? <div className="ml-auto shrink-0">{mobileHeaderEnd}</div> : location.pathname === "/" ? <div className="ml-auto shrink-0">{updateButton}</div> : null}
          </div>
        </header>

      <Sheet
        open={navOpen}
        onOpenChange={setNavOpen}
        title="เมนู"
        side="left"
        headerEnd={
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full bg-muted text-foreground"
            onClick={() => setNavOpen(false)}
            aria-label="หุบเมนู"
            title="หุบเมนู"
          >
            <ChevronBack className="h-3 w-3" />
          </Button>
        }
        footerClassName="py-4"
        footer={
          <div className="flex items-center gap-2">
            {avatarButton("h-9 w-9 text-xs")}
            <button
              type="button"
              onClick={() => {
                drawerNav.current = true;
                setNavOpen(false);
                navigate("/profile");
              }}
              className="min-w-0 flex-1 text-left tappable"
            >
              <p className="truncate text-sm font-semibold leading-tight">{displayName}</p>
              {profile && <p className="truncate text-xs leading-tight text-muted-foreground">{roleSubtitle}</p>}
            </button>
            <div className="flex shrink-0 items-center">
              {settingsButton}
              {themeButton}
              {updateButton}
              {signOutButton}
            </div>
          </div>
        }
      >
        <nav className="flex flex-col gap-4">
          {tabSections.map(({ section, items }) => {
            const open = !section || openSections.has(section);
            return (
              <div key={section}>
                {section && <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpenSections(open ? new Set() : new Set([section]))}
                  className="tappable flex w-full items-center justify-between px-3 py-2 text-[15px] font-semibold text-foreground"
                >
                  {section}
                  <ChevronDown className={cn("h-3 w-3 transition-transform", !open && "-rotate-90")} />
                </button>}
                <div
                  className={cn(
                    "grid transition-[grid-template-rows,opacity] duration-200 ease-ios motion-reduce:transition-none",
                    open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
                  )}
                  inert={!open}
                >
                  <div className="flex min-h-0 flex-col gap-0.5 overflow-hidden">
                    {items.map(({ to, label, icon: Icon }) => (
                      <NavLink
                        key={to}
                        to={to}
                        end={to === "/"}
                        {...prefetchProps(to)}
                        onClick={closeNav}
                        className={section ? navDrawerLink : navDrawerTopLink}
                      >
                        {section && <NavIcon icon={Icon} section={section} />}
                        <span className="truncate">{label}</span>
                      </NavLink>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </nav>
      </Sheet>

        {!online && (
          <div
            className={cn(
              "flex shrink-0 items-center justify-center gap-2 bg-warning/15 py-1.5 text-xs text-warning",
              "px-shell",
            )}
          >
            <CloudOff className="h-3.5 w-3.5" />
            ออฟไลน์ — บันทึกไว้ในเครื่อง จะซิงก์เมื่อกลับมาออนไลน์
          </div>
        )}

        {isActualSuperAdmin && viewAsRole && (
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2 bg-accent/15 py-1.5 text-xs text-accent px-shell">
            <span>
              กำลังดูมุมมองแบบ <strong>{ROLE_LABEL[viewAsRole]}</strong> (เมนู/สิทธิ์เท่านั้น — ข้อมูลที่เห็นยังเป็นของผู้ดูแลระบบสูงสุด)
            </span>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-accent" onClick={() => setViewAsRole(null)}>
              กลับเป็นตัวเอง
            </Button>
          </div>
        )}

        <main className="scrollbar-hidden flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain overflow-x-hidden">
          <div className="relative mx-auto flex min-h-full w-full max-w-screen-2xl flex-1 flex-col px-shell pb-[max(1rem,env(safe-area-inset-bottom))]">
            <header
              className={cn(
                "sticky top-0 z-20 hidden h-12 shrink-0 items-center bg-background lg:flex",
              )}
            >
              {!isStudentHome && (
                <p className="font-heading pointer-events-none absolute inset-x-0 truncate text-center text-[15px] font-semibold tracking-[-0.01em] text-foreground">
                  {pageTitle}
                </p>
              )}
            </header>
            {isMobile ? (
              <AnimatePresence initial={false} mode="popLayout" custom={navDir.current}>
                <motion.div
                  key={location.pathname}
                  custom={navDir.current}
                  variants={pageVariants}
                  initial="enter"
                  animate="center"
                  exit="exit"
                  transition={navDir.current === 0 ? { duration: 0.18, ease: "easeOut" } : { duration: 0.38, ease: IOS_EASE }}
                  className="relative flex min-h-0 flex-1 flex-col bg-background pt-4"
                >
                  <Suspense fallback={<PageSpinner />}>{page}</Suspense>
                </motion.div>
              </AnimatePresence>
            ) : (
              <motion.div
                key={location.pathname}
                className="flex min-h-0 flex-1 flex-col pt-4"
                initial={location.pathname.startsWith("/exams") ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.18, ease: "easeOut" }}
              >
                <Suspense fallback={<PageSpinner />}>{page}</Suspense>
              </motion.div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
