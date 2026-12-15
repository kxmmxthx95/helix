/**
 * Client-side mirror of the role rules enforced in RLS
 * (supabase/migrations/0001_init.sql). This exists to hide UI the user can't
 * use — it is never the security boundary. The database is.
 *
 * A profile can hold several roles at once (many-to-many, see profile_roles)
 * — every check here takes the full array a person holds, not one role.
 */

export const ROLES = [
  "super_admin",
  "director",
  "staff",
  "dept_director",
  "dept_head",
  "teacher",
  "cashier",
  "student",
  "parent",
] as const;

export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  super_admin: "ผู้ดูแลระบบสูงสุด",
  director: "ผู้บริหารสูงสุด",
  staff: "ธุรการ",
  dept_director: "ผู้บริหารแผนก",
  dept_head: "หัวหน้างาน",
  teacher: "ครูผู้สอน",
  cashier: "แคชเชียร์",
  student: "นักเรียน",
  parent: "ผู้ปกครอง",
};

/** "หัวหน้าฝ่ายวิชาการ" etc. — a dept_head (หัวหน้างาน) instance's job title, not a role. */
export const roleLabels = (roles: Role[]): string =>
  roles.length ? roles.map((r) => ROLE_LABEL[r]).join(", ") : "—";

export const PREFIXES = ["นาย", "นาง", "นางสาว", "ดร."];
/** Roster / student name titles — primary + secondary Thai school norms. */
export const STUDENT_PREFIXES = ["เด็กชาย", "เด็กหญิง", "นาย", "นางสาว"];

const ORG_WIDE: readonly Role[] = ["super_admin", "director", "staff"];
const MANAGERS: readonly Role[] = ["super_admin", "director", "staff", "dept_head", "dept_director"];
/** Roles an "employee" HR record applies to — everyone with a job in the school except super_admin (a system account), students, and parents. See migration 0061. */
export const EMPLOYEE_ROLES: readonly Role[] = ["staff", "teacher", "dept_head", "dept_director", "director"];
/** May manage sensitive HR data (salary, contract, status, document) — narrower than ORG_WIDE, which also includes staff/ธุรการ. Mirrors can_manage_hr() in migration 0061. */
const HR_MANAGERS: readonly Role[] = ["super_admin", "director"];
/** Same as MANAGERS minus staff (ธุรการ) — lesson-plan content/oversight isn't roster admin work. See migration 0020. */
const ACADEMIC_MANAGERS: readonly Role[] = ["super_admin", "director", "dept_head", "dept_director"];
/** Roles whose actions land in audit_logs — students and parents are excluded. */
const AUDITED: readonly Role[] = ["super_admin", "director", "dept_head", "dept_director", "teacher", "staff"];

/** Department-scoped head of either kind: หัวหน้างาน (dept_head) or ผู้บริหารแผนก (dept_director). Mirrors is_dept_head() in migration 0082. */
export const isDeptHead = (roles: Role[]) => roles.includes("dept_head") || roles.includes("dept_director");
/** May be an exam approver (อนุมัติสอบ, 0181) — the server narrows dept_* to the exam topics' department. */
export const canApproveExams = (roles: Role[]) => isDeptHead(roles) || roles.includes("director") || roles.includes("super_admin");

/** Sees every department, not just their own. */
export const isOrgWide = (roles: Role[]) => roles.some((r) => ORG_WIDE.includes(r));

/** May create/edit roster rows within their scope. Does NOT cover user accounts. */
export const canManage = (roles: Role[]) => roles.some((r) => MANAGERS.includes(r));

/** May view/edit other teachers' lesson plans (แผนการสอนภาพรวม) — canManage() minus staff. */
export const canManageAcademic = (roles: Role[]) => roles.some((r) => ACADEMIC_MANAGERS.includes(r));

/** May open the user-management screen and create/edit accounts — super_admin only (grill decision). */
/** May create a student's payment barcode: org-wide, or ผู้บริหารแผนก for their own department (DB: _can_issue_qr, migration 0119). */
export const canIssueBarcode = (roles: Role[]) => isOrgWide(roles) || roles.includes("dept_director");

export const canManageUsers = (roles: Role[]) => roles.includes("super_admin");

/** May manage salary/contract/status/document — director + super_admin only (grill decision, 2026-08-31). */
export const canManageHr = (roles: Role[]) => roles.some((r) => HR_MANAGERS.includes(r));

/** Has an HR record (position/status/etc.) — everyone employed except super_admin/student/parent. */
export const isEmployeeRole = (roles: Role[]) => roles.some((r) => EMPLOYEE_ROLES.includes(r));

/** May see the audit trail. */
export const canViewAudit = canManage;

export const isAudited = (roles: Role[]) => roles.some((r) => AUDITED.includes(r));

/** True only if every role held is self-scoped — sees just their own record / their own children. */
export const isSelfScoped = (roles: Role[]) =>
  roles.length > 0 && roles.every((r) => r === "student" || r === "parent");

/** แคชเชียร์ only — sees just the บัตรเติมเงิน POS screen, nothing else (migration 0106). */
export const isCashierOnly = (roles: Role[]) => roles.length > 0 && roles.every((r) => r === "cashier");

/** May open the POS screen (บัตรเติมเงิน ขาย tab) — cashier or org-wide; mirrors the pos_* RPC checks in migration 0107. */
export const canUsePos = (roles: Role[]) => isOrgWide(roles) || roles.includes("cashier");

/** /card-topup shows the full-screen POS (not the parent/student portal) for these roles. */
export const showsPos = (roles: Role[]) => isOrgWide(roles) || (roles.includes("cashier") && !roles.includes("parent") && !roles.includes("student"));

/** sessionStorage flag: a signed-in account without POS access was bounced to /pos-login. */
export const POS_DENIED_KEY = "helix.posDenied";

/** Name without its title (นาย / นางสาว / เด็กชาย …) for compact displays such as seat cells. The title may be glued to the first name ("เด็กหญิงปิยฉัตร"); longest title first so "นางสาว" is not cut as "นาง". */
const TITLES_LONGEST_FIRST = [...new Set([...STUDENT_PREFIXES, ...PREFIXES])].sort((a, b) => b.length - a.length);
export const stripTitle = (name: string) => {
  const p = TITLES_LONGEST_FIRST.find((t) => name.startsWith(t) && name.length > t.length);
  return p ? name.slice(p.length).trimStart() : name;
};
