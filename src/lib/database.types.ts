import type { Value as PlateValue } from "platejs";
import type { Role } from "@/lib/roles";

export type StudentStatus = "studying" | "transferred" | "graduated" | "dropped";

export type Department = {
  id: string;
  code: string;
  name: string;
  created_at: string;
};

export type PositionTitle = {
  id: string;
  code: string;
  name: string;
  created_at: string;
};

export type Profile = {
  id: string;
  department_id: string | null;
  prefix: string | null;
  first_name: string;
  last_name: string;
  email: string | null; // contact only — never the login identity
  phone: string | null; // also the login id for non-student roles
  national_id: string | null;
  date_of_birth: string | null;
  line_user_id: string | null;
  /** Off = skip this profile at LINE-notify drain time, even if line_user_id is set. See migration 0067. */
  line_notifications_enabled: boolean;
  is_active: boolean;
  teacher_code: string | null; // display/reference code — not the login id
  learning_area_id: string | null; // required iff role includes 'teacher', see migration 0017
  /** Forces the onboarding gate until cleared — see migration 0022. Students only; always false for staff. */
  must_change_password: boolean;
  /** Object path in the avatars storage bucket — always the profile's own id, see migration 0024. */
  avatar_path: string | null;
  /** Object path in the banners storage bucket — the profile's own id, see migration 0122. */
  banner_path: string | null;
  /** Focal point of the banner image, % (0–100), used as background-position — migration 0135. */
  banner_focus_x: number;
  banner_focus_y: number;
  /** 5 hex colours of the home-banner gradient; null = default preset — migration 0151. */
  banner_colors: string[] | null;
  created_at: string;
  updated_at: string;
} & AddressFields; // self-editable ที่อยู่ — see migration 0061

export const profileFullName = (p: Pick<Profile, "prefix" | "first_name" | "last_name">) =>
  `${p.prefix ?? ""}${p.first_name} ${p.last_name}`.trim();

/** Singleton row (id is always 1) — header branding, shown app-wide. */
export type SchoolSettings = {
  id: 1;
  name_th: string;
  name_en: string | null;
  logo_path: string | null; // object path in the school-assets storage bucket
  updated_at: string;
  /** Roles allowed to use the time-clock feature — empty = off for everyone. See migration 0032. */
  time_tracking_roles: Role[];
  // Org-wide (whole-school) LINE attendance-digest cutoffs — null = off. See migration 0066.
  attendance_digest_time: string | null;
  attendance_digest_last_sent: string | null;
  staff_attendance_digest_time: string | null;
  staff_attendance_digest_last_sent: string | null;
  // โรงเรียนรับเติมเงินบัตรผ่านพร้อมเพย์ (migration 0108) — shown to parents with the QR image.
  promptpay_id: string | null;
  promptpay_qr_path: string | null; // object path in the school-assets bucket
  // สีคะแนนรวมบนใบคะแนน (migration 0017): tc_on=0 ปิด; ≥tc_hi % สูง, ≥tc_lo % กลาง, ที่เหลือต่ำ.
  tc_on: boolean;
  tc_hi: number;
  tc_lo: number;
  tc_hi_color: TotalColor;
  tc_mid_color: TotalColor;
  tc_lo_color: TotalColor;
};

export type TotalColor = "green" | "yellow" | "orange" | "red" | "blue" | "gray";

/** One row per department, always present — see migration 0002 seed trigger. */
export type DepartmentSettings = {
  department_id: string;
  // Default เก็บ:สอบ split — curriculum_subjects rows may override per subject.
  score_collect_pct: number | null;
  score_exam_pct: number | null;
  // Teaching-load alert thresholds — nullable, no alert when unset. See migration 0017.
  min_periods_per_week: number | null;
  max_periods_per_week: number | null;
  // Time-clock: expected start time + geofence, all-or-nothing null. See migration 0032.
  work_start_time: string | null;
  // Clock-out unlocks at this time — null = no lock. See migration 0112.
  work_end_time: string | null;
  checkin_lat: number | null;
  checkin_lng: number | null;
  checkin_radius_m: number | null;
  // Per-department LINE attendance-digest cutoffs — null = off. See migration 0066.
  attendance_digest_time: string | null;
  attendance_digest_last_sent: string | null;
  staff_attendance_digest_time: string | null;
  staff_attendance_digest_last_sent: string | null;
  updated_at: string;
};

export type PremisesExitStatus = "pending" | "approved" | "rejected";

/** One row per person per day — see migration 0032. */
export type TimeClockRecord = {
  id: string;
  profile_id: string;
  date: string;
  clock_in_time: string | null;
  clock_in_lat: number | null;
  clock_in_lng: number | null;
  clock_out_time: string | null;
  clock_out_lat: number | null;
  clock_out_lng: number | null;
  auto_clock_out: boolean;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

/** "ขอออกนอกโรงเรียน" — approval requested async, multiple per day. See migration 0032. */
export type PremisesExitRequest = {
  id: string;
  profile_id: string;
  date: string;
  reason: string;
  exit_time: string;
  exit_lat: number | null;
  exit_lng: number | null;
  return_time: string | null;
  planned_return_time: string | null;
  no_return: boolean;
  status: PremisesExitStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

/** Student "ขอออกนอกโรงเรียน" — approved BEFORE leaving, return confirmed by the approver. See migration 0184. */
export type StudentPremisesExitRequest = {
  id: string;
  student_id: string;
  submitted_by: string;
  date: string;
  reason: string;
  exit_time: string;
  planned_return_time: string | null;
  no_return: boolean;
  return_time: string | null;
  status: PremisesExitStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

/** One row per device that opted in to web push. See migration 0185. */
export type PushSubscriptionRow = {
  id: string;
  profile_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  created_at: string;
};

/** Lookup table — schools add categories over time. See migration 0033. */
export type LeaveType = {
  id: string;
  code: string;
  name: string;
  max_days_per_year: number | null;
  requires_attachment_after_days: number | null;
  created_at: string;
};

export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

/** One row per date-range request (not per day) — see migration 0033. */
export type LeaveRequest = {
  id: string;
  profile_id: string;
  leave_type_id: string;
  start_date: string;
  end_date: string;
  /** Generated column (end_date - start_date + 1) — read-only. */
  days: number;
  reason: string;
  attachment_path: string | null;
  status: LeaveStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type StudentLeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

/** Separate domain from LeaveRequest (staff) — see migration 0035. Approval auto-fills attendance_records. */
export type StudentLeaveRequest = {
  id: string;
  student_id: string;
  submitted_by: string;
  start_date: string;
  end_date: string;
  /** Generated column (end_date - start_date + 1) — read-only. */
  days: number;
  reason: string;
  leave_type_id: string | null;
  attachment_path: string | null;
  status: StudentLeaveStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ProfileRole = {
  id: string;
  profile_id: string;
  role: Role;
  position_title_id: string | null;
  created_at: string;
};

/** A profile plus the role names it holds — enough for every permission check. */
export type ProfileWithRoles = Profile & { roles: Role[] };

export type BloodType = "A+" | "A-" | "B+" | "B-" | "AB+" | "AB-" | "O+" | "O-" | "unknown";

/** One finished Holland RIASEC inventory (migration 0027). Written only by the guidance_submit RPC. */
export type GuidanceResult = {
  id: string;
  student_id: string;
  answers: string;
  score_r: number;
  score_i: number;
  score_a: number;
  score_s: number;
  score_e: number;
  score_c: number;
  code: string;
  /** which inventory (see src/lib/guidance.ts TESTS) */
  test: string;
  created_at: string;
};

export type Student = {
  id: string;
  student_code: string;
  national_id: string | null;
  date_of_birth: string | null; // ISO yyyy-mm-dd (ค.ศ.)
  /** Object path in the avatars bucket — students/<id>, see migration 0105. */
  avatar_path: string | null;
  prefix: string | null;
  first_name: string;
  last_name: string;
  department_id: string;
  grade_level_id: string | null;
  status: StudentStatus;
  profile_id: string | null;
  phone: string | null;
  email: string | null;
  house_no: string | null;
  village_no: string | null; // หมู่ที่
  alley: string | null; // ตรอก/ซอย
  road: string | null;
  subdistrict: string | null; // ตำบล/แขวง
  district: string | null; // อำเภอ/เขต
  province: string | null;
  postal_code: string | null;
  latitude: number | null; // home location picked on the map
  longitude: number | null;
  family_status: string | null; // สถานภาพครอบครัว — free text like prefix
  blood_type: BloodType | null;
  chronic_disease: string | null;
  drug_allergy: string | null;
  food_allergy: string | null;
  created_at: string;
  updated_at: string;
};

/** Standard Thai postal address, broken into real columns — see migration 0016. */
export type AddressFields = {
  house_no: string | null;
  village_no: string | null;
  alley: string | null;
  road: string | null;
  subdistrict: string | null;
  district: string | null;
  province: string | null;
  postal_code: string | null;
};

export type GuardianRelationship = "father" | "mother" | "other";

/** 0..N per student, one may be marked primary — see migration 0015. */
export type StudentContact = {
  id: string;
  student_id: string;
  relationship: GuardianRelationship;
  relationship_note: string | null; // shown/required when relationship = "other"
  is_primary: boolean;
  prefix: string | null;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  house_no: string | null;
  village_no: string | null;
  alley: string | null;
  road: string | null;
  subdistrict: string | null;
  district: string | null;
  province: string | null;
  postal_code: string | null;
  created_at: string;
  updated_at: string;
};

/** 1:1 with a StudentContact — split out for narrower RLS (can_manage() only). */
export type StudentGuardianFinancial = {
  contact_id: string;
  occupation: string | null;
  workplace: string | null;
  monthly_income: number | null;
  updated_at: string;
};

// ------------------------------------------------------------------- core HR
// See supabase/migrations/0061_hr_core.sql for the full grill rationale.

export type EmployeeStatus = "onboarding" | "active" | "suspended" | "resigned" | "terminated";
export type ContractType = "probation" | "fixed_term" | "indefinite";
export type DocumentCategory = "contract" | "payslip" | "id_card" | "other";

export const EMPLOYEE_STATUS_LABEL: Record<EmployeeStatus, string> = {
  onboarding: "กำลังบรรจุ",
  active: "ปฏิบัติงาน",
  suspended: "พักงาน",
  resigned: "ลาออก",
  terminated: "เลิกจ้าง",
};

export const CONTRACT_TYPE_LABEL: Record<ContractType, string> = {
  probation: "ทดลองงาน",
  fixed_term: "มีกำหนดระยะเวลา",
  indefinite: "ไม่มีกำหนดระยะเวลา",
};

export const DOCUMENT_CATEGORY_LABEL: Record<DocumentCategory, string> = {
  contract: "สัญญาจ้าง",
  payslip: "ใบรับเงินเดือน",
  id_card: "บัตรประชาชน/เอกสารประจำตัว",
  other: "เอกสารอื่นๆ",
};

export type SalaryGrade = {
  id: string;
  code: string;
  name: string;
  min_salary: number | null;
  max_salary: number | null;
  created_at: string;
};

/** Org structure + job position + status, 1:1 with a profile. */
export type EmployeePosition = {
  id: string;
  profile_id: string;
  manager_id: string | null;
  job_title_id: string | null;
  career_path_notes: string | null;
  employee_status: EmployeeStatus;
  /** วันสุดท้ายของการทำงาน — set เมื่อลาออก/สิ้นสุดการจ้าง (migration 0215). */
  end_date: string | null;
  created_at: string;
  updated_at: string;
};

/** Split from EmployeePosition for narrower RLS — self + can_manage_hr() only. */
export type EmployeeCompensation = {
  id: string;
  profile_id: string;
  salary_grade_id: string | null;
  created_at: string;
  updated_at: string;
};

/** Insert-only — the trigger-driven source of truth for EmployeePosition.employee_status. */
export type EmployeeStatusHistoryEntry = {
  id: string;
  profile_id: string;
  status: EmployeeStatus;
  reason: string;
  changed_by: string;
  effective_date: string;
  created_at: string;
};

export type EmployeeDocument = {
  id: string;
  profile_id: string;
  category: DocumentCategory;
  file_path: string; // object path in the private 'employee-documents' bucket
  file_name: string;
  uploaded_by: string;
  created_at: string;
};

export type Contract = {
  id: string;
  profile_id: string;
  contract_type: ContractType;
  start_date: string;
  end_date: string | null; // null = ไม่มีกำหนด
  document_id: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * One row per (employee, work day) — derived, not stored. Returned by the
 * staff_attendance_status() function, which combines time_clock_records +
 * leave_requests + academic_events into a single มา/สาย/ขาด/ลา status,
 * scoped to whatever the caller could already see on those source tables.
 * See migration 0062.
 */
export type StaffAttendanceStatusRow = {
  profile_id: string;
  department_id: string | null;
  date: string;
  /** null = still pending (today/future, no clock-in, no leave). See migration 0113. */
  status: AttendanceStatus | null;
  clock_in_time: string | null;
  clock_out_time: string | null;
  /** true = ผู้จัดการแก้สถานะเอง (migration 0154) */
  overridden: boolean;
  override_reason: string | null;
};

// --------------------------------------------------------------- duty roster
// เวรประจำวัน — see migration 0063. School-wide duty points (เวรประตู, ...);
// any number of staff per point per day.

/** 'fixed' = one teacher covers this point every school day, no manual daily assignment. See migration 0064. */
export type DutyMode = "rotating" | "fixed";

export type DutyPoint = {
  id: string;
  name: string;
  active: boolean;
  mode: DutyMode;
  /** Set iff mode is 'fixed' — see migration 0064. */
  fixed_staff_id: string | null;
  created_at: string;
  updated_at: string;
};

export type DutyAssignment = {
  id: string;
  duty_point_id: string;
  staff_id: string;
  date: string;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** One-way hand-off, not a mutual swap — target accepts, then can_manage() confirms. */
export type DutyTransferStatus =
  | "pending_target"
  | "pending_admin"
  | "approved"
  | "rejected_by_target"
  | "rejected_by_admin"
  | "cancelled";

export type DutyTransferRequest = {
  id: string;
  assignment_id: string;
  requester_id: string;
  target_staff_id: string;
  /** Copied from the assignment at insert time — see migration 0063. Lets the target (who can't read duty_assignments) see what duty this is for. */
  duty_point_id: string;
  date: string;
  status: DutyTransferStatus;
  created_at: string;
  updated_at: string;
};

/**
 * Weekly recurring roster for a 'rotating' duty point — who's on duty each
 * weekday, repeating every week. weekday: 0=อาทิตย์..6=เสาร์ (JS Date#getDay()).
 * See migration 0065. Irrelevant to 'fixed' points (they use fixed_staff_id).
 */
export type DutyWeeklyTemplate = {
  id: string;
  duty_point_id: string;
  weekday: number;
  staff_id: string;
  created_by: string;
  created_at: string;
};

// ------------------------------------------------------------- curriculum
// See supabase/migrations/0004_curriculum.sql for the full grill rationale.

export type SubjectType = "basic" | "additional" | "activity"; // พื้นฐาน / เพิ่มเติม / กิจกรรม
export type DevelopmentDomain = "physical" | "emotional" | "social" | "cognitive"; // ร่างกาย / อารมณ์-จิตใจ / สังคม / สติปัญญา
/** ตัดเกรดปกติ vs ผ่าน/ไม่ผ่าน — settable per subject, defaults by subject_type. See migration 0023. */
export type GradingMethod = "graded" | "pass_fail";

export type LearningArea = {
  id: string;
  code: string;
  name: string;
  parent_id: string | null; // optional sub-area under another learning_area — one level only
  created_at: string;
};

/** Per-department catalog — reused across academic years within that department, never across departments. */
export type Subject = {
  id: string;
  code: string;
  name_th: string;
  name_en: string | null;
  department_id: string; // subjects don't cross departments — each belongs to exactly one
  learning_area_id: string;
  subject_type: SubjectType;
  grading_method: GradingMethod;
  credits: number;
  hours_per_week: number;
  // Advisory hint shown when adding this subject into a cohort's curriculum — not enforced.
  suggested_grade_level_id: string | null;
  suggested_term: number | null;
  is_active: boolean; // soft delete — past academic years may still reference a retired subject
  cover_path: string | null; // object name in the subject-covers bucket (0134); "lib/<cover_id>" when bound to a library cover (0180)
  cover_id: string | null; // subject_cover_library row this subject is bound to (0180)
  cover_focus_x: number; // focal point of the cover, % 0–100 (0136)
  cover_focus_y: number;
  scene_theme: string; // key of SCENE_THEMES (0137)
  created_at: string;
  updated_at: string;
};

/** คลังปกรายวิชา (0180) — the image is the object lib/<id> in the subject-covers bucket. */
export type SubjectCoverLibrary = { id: string; name: string; created_at: string; updated_at: string };

/** แผนการเรียน (วิทย์-คณิต, ศิลป์-คำนวณ, ...) — used by SEC only, but not department-tagged itself. */
export type StudyPlan = {
  id: string;
  code: string;
  name: string;
  created_at: string;
};

/** ม.1..ม.6 / ป.1..ป.6 / อ.1..อ.3 — code is unique only within its department. */
export type GradeLevel = {
  id: string;
  department_id: string;
  code: string;
  name: string;
  sort_order: number;
  is_entry_point: boolean; // true for ม.1/ม.4/ป.1/ป.4 — valid curriculum_cohorts entry points
  created_at: string;
};

/**
 * A curriculum bundle for one entry cohort (e.g. "มัธยมต้น รุ่นปี 2569") —
 * authored once, stays fixed for that cohort across every grade it spans.
 * See supabase/migrations/0005_curriculum_cohorts.sql.
 */
export type CurriculumCohort = {
  id: string;
  department_id: string;
  entry_grade_level_id: string; // ม.1 or ม.4 — the entry point this cohort started at
  entry_year: number; // พ.ศ.
  name: string;
  created_at: string;
  updated_at: string;
};

/** Binds a subject to a department's grade level within one cohort's curriculum. */
export type CurriculumSubject = {
  id: string;
  subject_id: string;
  grade_level_id: string;
  study_plan_id: string | null; // track within the cohort: สายวิทย์/สายศิลป์, or null = shared
  term: number | null; // 1 or 2 for SEC, null everywhere else
  cohort_id: string;
  score_collect_pct: number | null; // overrides department_settings default when set
  score_exam_pct: number | null;
  created_at: string;
  updated_at: string;
};

/**
 * History, not a mutable pointer — a transfer or ซ้ำชั้น inserts a new row
 * rather than overwriting the old one. Latest row per student = current.
 */
export type StudentCohortEnrollment = {
  id: string;
  student_id: string;
  cohort_id: string;
  study_plan_id: string | null;
  created_at: string;
};

/** KG (อนุบาล) หน่วยการเรียนรู้ — replaces subjects entirely for this department. */
export type LearningUnit = {
  id: string;
  grade_level_id: string;
  academic_year: number;
  name_th: string;
  name_en: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

/** ผังการเรียน — วิชา -> ระดับชั้น -> บทเรียน -> หัวข้อ, independent of the subject catalog. See migration 0088. */
export type PlanSubject = {
  id: string;
  department_id: string;
  name: string;
  /** Preset hue key (subjectColor AreaHue) / icon key (lib/planStyle) — null = default. See migration 0092. */
  color: string | null;
  icon: string | null;
  created_at: string;
  updated_at: string;
};
export type PlanLesson = {
  id: string;
  subject_id: string;
  grade_level_id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};
export type PlanTopic = {
  id: string;
  lesson_id: string;
  name: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type PlanLessonSubject = { id: string; lesson_id: string; subject_id: string; created_at: string };
/** Subjects a user hid from the dept dashboard classroom cards (migration 0097). */
export type DeptOverviewHiddenSubject = { profile_id: string; classroom_id: string; subject_id: string; created_at: string };
/** KG หัวข้อการประเมินพัฒนาการ, grouped under one of the 4 fixed domains. */
export type KgAssessmentTopic = {
  id: string;
  grade_level_id: string;
  domain: DevelopmentDomain;
  academic_year: number;
  name_th: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

/** ห้องเรียน (e.g. "1" under ม.1 -> displayed "ม.1/1") — durable, reused every year. */
export type Classroom = {
  id: string;
  grade_level_id: string;
  name: string;
  is_active: boolean;
  created_at: string;
};

/** History, not a mutable pointer — a reassignment inserts a new row. Latest row per (student, academic_year) = current. */
export type StudentClassroomEnrollment = {
  id: string;
  student_id: string;
  classroom_id: string;
  academic_year: number;
  created_at: string;
};

/**
 * รับย้ายเข้า case — one row per transfer-in student, kept forever as a
 * record of which school they came from. Not a state machine: whether the
 * case is "done" is derived by checking for a student_classroom_enrollments
 * / student_cohort_enrollments row, not stored here.
 */
export type TransferIntake = {
  id: string;
  student_id: string;
  source_school: string;
  intake_date: string;
  created_at: string;
};

/** ครูประจำชั้น — history per room per academic year, not a mutable pointer. See migration 0017. */
export type ClassroomHomeroomTeacher = {
  id: string;
  classroom_id: string;
  teacher_id: string;
  academic_year: number;
  created_at: string;
};

/**
 * ครูสอนวิชาอะไรให้ห้องไหน + คาบ/สัปดาห์ — periods_per_week is explicit per
 * row (not derived from subjects.hours_per_week) so split/team-teaching can
 * be represented. term is required for SEC, must be null elsewhere. See
 * migration 0017.
 */
export type TeachingAssignment = {
  id: string;
  /** Null only for activity subjects with no teacher (migration 0084). */
  teacher_id: string | null;
  /** ครูพิเศษ with no login (worker migration 0003). At most one of teacher_id / external_teacher_id; neither = teacherless activity. */
  external_teacher_id: string | null;
  subject_id: string;
  classroom_id: string;
  academic_year: number;
  term: number | null;
  periods_per_week: number;
  // Tags rows that intentionally overlap at the same schedule slot
  // (เรียนรวม/แบ่งคาบ) — same non-null value on 2+ rows tells the
  // schedule_entries conflict trigger they're not a real conflict. See
  // migration 0019.
  group_id: string | null;
  // รวมแผน: same non-null value = linked plans that mirror topic placement (migration 0169).
  plan_group_id: string | null;
  // Per-assignment override of curriculum_subjects/department_settings
  // score_collect_pct/score_exam_pct — null = fall back to those. See
  // migration 0030.
  score_collect_pct: number | null;
  score_exam_pct: number | null;
  // Whether the exam side is itemized (teacher makes their own กลางภาค/
  // ปลายภาค items) instead of a single plain exam score. See migration 0030.
  split_exam_items: boolean;
  // Points of the collect share that แบบฝึกหัด fills (the shown topics are averaged into it); null = one column per topic, weighted by its max. Written through practice_budget_set.
  practice_budget: number | null;
  created_at: string;
  updated_at: string;
};

// ----------------------------------------------------------- score_recording
// ระบบบันทึกคะแนน — คะแนนเก็บ+สอบ per teaching_assignment. See
// supabase/migrations/0030_score_recording.sql for the full grill rationale.

export type ScoreItemKind = "collect" | "exam";

/**
 * A teacher's own line item (e.g. "ใบงาน 1") for one assignment. max_score is
 * informational, not enforced against the assignment's pct target. A row
 * with `description` set doubles as a Google Classroom–style posted
 * assignment (see migration 0039) — `description`/`due_date` left null means
 * it's still just a quick คะแนนเก็บ/คะแนนสอบ line item, unchanged from 0030.
 */
export type ScoreItem = {
  id: string;
  teaching_assignment_id: string;
  kind: ScoreItemKind;
  label: string;
  max_score: number;
  description: string | null;
  due_date: string | null;
  /** Defaults to creation time; a future value schedules the post + its LINE notification. */
  publish_at: string;
  /** True = student must submit online (assignment_submissions); false = teacher grades directly (paper/in-class work). */
  requires_submission: boolean;
  /** Set once the "new assignment" LINE notification has been enqueued — see migration 0040. */
  notified_at: string | null;
  /** Shared by the same item in rooms whose assignments are linked (plan_group_id); set by D1 triggers, see migration 0011. */
  mirror_key: string | null;
  created_at: string;
  updated_at: string;
};

// ------------------------------------------------------------------------- exams
// สร้างข้อสอบ + จัดสอบออนไลน์ — see migration 0047 for the full grill
// rationale (bank owned by subject, sessions are a separate "opening").

export type ExamQuestionType = "multiple_choice" | "true_false" | "short_answer";

export type ExamQuestionDifficulty = "easy" | "medium" | "hard";

/** A bank question, owned by subject_id — any teacher teaching that subject can read/write it. See migration 0047. */
export type ExamQuestion = {
  id: string;
  /** Null for a question typed straight into a ผังการเรียน topic (plan_topic_id set). See migration 0174. */
  subject_id: string | null;
  plan_topic_id: string | null;
  question_type: ExamQuestionType;
  /** App-derived plaintext copy of prompt_json — index/preview use only (exam-bank table row, session-builder picker). */
  prompt: string;
  /** Plate.js rich-content doc — the actual authored/rendered question body. */
  prompt_json: PlateValue;
  /** short_answer grading key only; multiple_choice/true_false use ExamQuestionChoice.is_correct instead. */
  correct_answer: string | null;
  /** Bank-only tag for the teacher's own browsing/filtering — not exposed to students. See migration 0051. */
  difficulty: ExamQuestionDifficulty;
  /** Free-text bank tag (e.g. หน่วยการเรียนรู้) — same scope as difficulty. See migration 0052. */
  topic: string | null;
  /** Free-form labels (max 10), teacher-side only. See migration 0176. */
  tags: string[];
  points: number;
  created_by: string;
  created_at: string;
  updated_at: string;
};

/** Answer-safe projection of ExamQuestion — no correct_answer. Read through this while an attempt is in_progress; see exam_questions_for_attempt view, migration 0047. */
export type ExamQuestionForAttempt = Omit<ExamQuestion, "correct_answer">;

/** One option for a multiple_choice/true_false question. */
export type ExamQuestionChoice = {
  id: string;
  question_id: string;
  /** App-derived plaintext copy of label_json — index/preview use only. Same [สูตร]/[รูปภาพ] placeholder derivation as ExamQuestion.prompt. */
  label: string;
  /** Plate.js rich-content doc — image/formula only (see ChoiceEditor's compact QuestionEditor). true_false's fixed ถูก/ผิด choices are never user-authored but still carry a plain-text label_json. */
  label_json: PlateValue;
  is_correct: boolean;
  position: number;
};

/** Answer-safe projection — no is_correct. See exam_question_choices_for_attempt view, migration 0047. */
export type ExamQuestionChoiceForAttempt = Omit<ExamQuestionChoice, "is_correct">;

/** An "opening" of hand-picked bank questions against the teacher's own classroom(s). See migration 0047. */
export type ExamSession = {
  id: string;
  subject_id: string;
  teacher_id: string;
  title: string;
  /** Both null = created but not on the exam timetable yet (migration 0187); students can't see or start it. */
  opens_at: string | null;
  closes_at: string | null;
  /** Migration 0188 — shown as table columns; the title is generated from them. */
  exam_type: string | null;
  round: number | null;
  /** Migration 0188 — off hides the room from students (can_read_exam_session). */
  is_enabled: boolean;
  /** Per-attempt countdown from first open; null = only the opens_at/closes_at window applies. */
  duration_minutes: number | null;
  max_attempts: number;
  shuffle_questions: boolean;
  shuffle_choices: boolean;
  /** Mirrors the graded total into score_items/student_item_scores — see gradebook_item_id. */
  sync_to_gradebook: boolean;
  gradebook_item_id: string | null;
  /** Teacher-flipped — students only see the answer key/correct answers once true. */
  review_released: boolean;
  /** Per-exam code + single-device lock (migration 0132). Default on; turning it off is logged. */
  strict_mode: boolean;
  /** Migration 0183 — students only see/start a session whose topic set is 'approved'. */
  topic_set_id: string;
  /** Migration 0197 — physical room (rooms) where the exam is sat; null = not set. */
  room_id: string | null;
  created_at: string;
  updated_at: string;
};

/** Every topic set (and subject) a room covers — several when merged subjects share one room (migration 0193). */
export type ExamSessionSet = { session_id: string; topic_set_id: string; subject_id: string; gradebook_item_id: string | null };
/** ผังห้องสอบ (migration 0199): department-wide seat layout template. */
export type ExamSeatTemplate = {
  id: string;
  department_id: string;
  name: string;
  seat_rows: number;
  seat_cols: number;
  created_by: string;
  created_at: string;
};
/** Grid size of one session's seating, copied from a template so later template edits don't move a laid-out chart. */
export type ExamSessionSeating = { session_id: string; seat_rows: number; seat_cols: number; template_id: string | null; updated_at: string };
/** One room of an exam session (migration 0203): the physical room, and its grid copied from a seat template (null until one is picked). Position 1 is the first room. */
export type ExamSessionRoom = { id: string; session_id: string; position: number; room_id: string | null; seat_rows: number | null; seat_cols: number | null; template_id: string | null };
export type ExamSessionSpecialSeat = { id: string; session_id: string; session_room_id: string; special_no: number; student_id: string | null };
export type ExamSessionSeat = { session_id: string; session_room_id: string; student_id: string; seat_row: number; seat_col: number };
export type ExamApprovalStatus = "draft" | "pending" | "approved" | "rejected";

/** ชุดหัวข้อการสอบ: one subject + ผังการเรียน topics, approved before sessions can use it (migration 0183). */
export type ExamTopicSet = {
  id: string;
  teacher_id: string;
  subject_id: string;
  /** Subject × room the set is for (many sets per assignment — one per exam, migration 0192); null only on legacy sets. */
  teaching_assignment_id: string | null;
  /** The exam this submission is for (e.g. สอบกลางภาค, ครั้งที่ 1); null on sets made before 0192. */
  exam_type: string | null;
  round: number | null;
  /** "ไม่มีสอบ" for that exam — goes through approval; no session can use it. */
  no_exam: boolean;
  approval_status: ExamApprovalStatus;
  approval_note: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};
export type ExamTopicSetTopic = { set_id: string; topic_id: string };

/** Which of the teacher's own teaching_assignments (classrooms) a session is open to. */
export type ExamSessionTarget = {
  session_id: string;
  teaching_assignment_id: string;
};

/** Which bank questions a session uses, in order, with a per-session point override. */
export type ExamSessionQuestion = {
  session_id: string;
  question_id: string;
  position: number;
  points: number;
};

/** แนวข้อสอบ: practice questions of a room, kept apart from the real ones (migration 0207). */
export type ExamSessionPracticeQuestion = Omit<ExamSessionQuestion, "points">;

/** exam_attempt_paper(): the answer-safe paper of one in-progress attempt, questions + choices in one call (migration 0234). */
export type ExamAttemptPaper = { questions: ExamQuestionForAttempt[]; choices: ExamQuestionChoiceForAttempt[]; answers: { question_id: string; choice_id: string | null; short_answer: string | null }[] };

/** One row of exam_review_key(): the key of a question in a submitted attempt (migration 0216). */
export type ExamReviewKeyRow = { question_id: string; correct_answer: string | null; correct_choice_ids: string[] };

export type PracticeCheckResult = { correct: boolean; correct_answer: string | null; correct_choice_ids: string[] };

export type ExamAttemptGrant = { session_id: string; student_id: string; extra: number; updated_at: string };

export type ExamAttemptStatus = "in_progress" | "submitted";

export type ExamAttempt = {
  id: string;
  session_id: string;
  student_id: string;
  attempt_no: number;
  /** Server-stamped on first open — duration_minutes anchors to this, never a client clock. */
  started_at: string;
  submitted_at: string | null;
  status: ExamAttemptStatus;
  /** Per-attempt shuffle order (question ids), generated once at start and reused on resume. */
  question_order: string[];
  score: number | null;
  /** Auth session (JWT session_id) allowed to write this attempt; claim_exam_attempt heartbeats holder_seen_at. Migration 0132. */
  holder_session: string | null;
  holder_seen_at: string;
  /** Set when another session asked to take over after the holder went silent; teacher approves. */
  takeover_session: string | null;
  takeover_requested_at: string | null;
  /** Teacher-entered score for a broken exam (migration 0231): attempt_no 0, never counts toward max_attempts. */
  is_manual: boolean;
  manual_note: string | null;
  manual_by: string | null;
  /** A scanned bubble sheet (migration 0235): a manual row that keeps per-question answers; scan_extra = the teacher's short-answer points. */
  is_scan: boolean;
  scan_extra: number | null;
  created_at: string;
  updated_at: string;
};

export type ExamClaimStatus = "ok" | "blocked" | "pending_teacher" | "ended";

export type ExamSecurityEventType =
  | "login_blocked"
  | "takeover_requested"
  | "takeover_approved"
  | "code_failed"
  | "code_locked"
  | "code_unlocked"
  | "strict_disabled"
  | "reset_blocked";

/** Teacher-only trail of anti-impersonation events. Device = user agent, ip has its last part masked. */
export type ExamSecurityEvent = {
  id: string;
  session_id: string;
  attempt_id: string | null;
  student_id: string | null;
  event_type: ExamSecurityEventType;
  device: string | null;
  ip: string | null;
  actor: string | null;
  at: string;
};

export type ExamSessionCode = { session_id: string; code: string };

export type ExamCodeState = { session_id: string; student_id: string; fails: number; locked: boolean; passed: boolean };

/** One row per question per attempt, upserted on every answer change (autosave). is_correct/points_awarded fill in at submit. */
export type ExamAttemptAnswer = {
  attempt_id: string;
  question_id: string;
  choice_id: string | null;
  short_answer: string | null;
  is_correct: boolean | null;
  points_awarded: number | null;
  answered_at: string;
};

export type ExamAttemptEventType = "blur" | "visibility_hidden";

/** Tab-switch/blur log for the teacher to review — no client-side lockdown, just a timestamped trail. */
export type ExamAttemptEvent = {
  id: string;
  attempt_id: string;
  event_type: ExamAttemptEventType;
  at: string;
};

// แบบฝึกหัด — ungraded, retry-anytime practice, separate from ข้อสอบ above.
// Reuses the exam_questions bank as its question source. See migration 0053.

/** A set of bank questions to practice — either curated by a teacher (visible to every classroom currently studying the subject) or a student's own self-serve random pull. Every PracticeAttempt points at one of these either way. */
export type PracticeSet = {
  id: string;
  /** Null for a set hung off a ผังการเรียน topic alone (topic_id set). See migration 0174. */
  subject_id: string | null;
  created_by: string;
  is_teacher_curated: boolean;
  /** Required iff is_teacher_curated — see migration 0056's SubjectPicker -> lesson -> topic flow. Null on self-serve sets. */
  topic_id: string | null;
  title: string | null;
  /** Self-serve filters this pull was drawn from — null on teacher-curated sets. */
  topic: string | null;
  difficulty: ExamQuestionDifficulty | null;
  /** ฝึก draws this many random questions per try; null = all. Migration 0013. */
  practice_draw_count: number | null;
  created_at: string;
};

export type PracticeSetQuestion = {
  set_id: string;
  question_id: string;
  position: number;
};

export type PracticeAttemptStatus = "in_progress" | "submitted";

export type PracticeAttempt = {
  id: string;
  set_id: string;
  student_id: string;
  started_at: string;
  submitted_at: string | null;
  status: PracticeAttemptStatus;
  question_order: string[];
  score: number | null;
  config_id: string | null; // set on a scored attempt (โหมดเก็บคะแนน); null = plain practice
  max_score: number | null; // points of the draw, set at start for scored attempts and at submit for plain practice
  expires_at: string | null; // deadline of a timed scored attempt (0010); null = no limit
  created_at: string;
  updated_at: string;
};

/** One practice set scored for one room × subject (0008 practice_score_configs). The gradebook column is its score_item. */
export type PracticeScoreConfig = {
  id: string;
  set_id: string;
  question_count: number;
  opens_at: string | null;
  closes_at: string | null;
  attempts_per_day: number;
  pass_pct: number;
  duration_minutes: number | null; // time limit per try, null = untimed (0010)
};
/** Teacher list row: the config plus the column it feeds, the set's pool size and how many students have scored / passed. */
export type PracticeScoreConfigRow = PracticeScoreConfig & { topic_id: string | null; score_item_id: string; max_score: number; title: string | null; lesson: string | null; pool: number; done: number; passed: number };
/** A teacher's saved starting values for the scored-set form; a null value is not part of the preset. */
export type PracticeScorePreset = {
  id: string;
  name: string;
  question_count: number | null;
  max_score: number | null;
  attempts_per_day: number | null;
  pass_pct: number | null;
  duration_minutes: number | null;
  opens_at: string | null;
  closes_at: string | null;
};
/** One student's progress on a scored set (teacher sheet). Students with no try are absent; best_pct is the best submitted share (0–100). */
export type PracticeScoreStudent = { student_id: string; attempts: number; best_pct: number | null; in_progress: number };
/** What a student sees of a config: today's usage, an unfinished attempt and the best share so far (0–100). */
export type PracticeScoreMine = PracticeScoreConfig & { used_today: number; open_attempt_id: string | null; best_pct: number | null };

/** Graded immediately on save (not just at submit) — the whole point of practice is instant per-question feedback. */
export type PracticeAttemptAnswer = {
  attempt_id: string;
  question_id: string;
  choice_id: string | null;
  short_answer: string | null;
  is_correct: boolean | null;
  points_awarded: number | null;
  answered_at: string;
};

/** Teacher-posted material for one assignment (score_item). See migration 0039. */
export type AssignmentAttachment = {
  id: string;
  score_item_id: string;
  storage_path: string;
  file_name: string;
  uploaded_at: string;
};

/** A student's turn-in for one assignment. Blocked from editing again once graded unless `reopened`. See migration 0039. */
export type AssignmentSubmission = {
  id: string;
  score_item_id: string;
  student_id: string;
  content: string | null;
  submitted_at: string;
  reopened: boolean;
  created_at: string;
  updated_at: string;
};

export type SubmissionAttachment = {
  id: string;
  submission_id: string;
  storage_path: string;
  file_name: string;
  uploaded_at: string;
};

export type StudentItemScore = {
  id: string;
  score_item_id: string;
  student_id: string;
  score: number;
  /** Written feedback from the teacher, separate from the numeric score. See migration 0039. */
  feedback: string | null;
  created_at: string;
  updated_at: string;
};

export type GradeStatusCode = "ร" | "มส";

/** Presence of a row = override active; absence = grade computed normally from item scores. */
export type StudentGradeStatus = {
  teaching_assignment_id: string;
  student_id: string;
  status: GradeStatusCode;
  created_at: string;
  updated_at: string;
};

/** The entire grade for a grading_method='pass_fail' assignment — no score_items involved. */
export type StudentPassFailScore = {
  teaching_assignment_id: string;
  student_id: string;
  passed: boolean;
  /** Written feedback from the teacher. See migration 0039. */
  feedback: string | null;
  created_at: string;
  updated_at: string;
};

/** สอบสัมภาษณ์ item (e.g. "ท่องศัพท์") of a teaching assignment. Counts toward ร once publish_at has passed. See worker/d1/migrations/0029. */
export type InterviewItem = {
  id: string;
  teaching_assignment_id: string;
  label: string;
  publish_at: string;
  created_at: string;
};

/** A student's pass/fail on one interview item; re-testing overwrites it. */
export type StudentInterviewResult = {
  interview_item_id: string;
  student_id: string;
  passed: boolean;
  created_at: string;
};

/** One-time code a profile generates to link their LINE account by messaging it to the school's OA. See migration 0040. */
export type LineLinkCode = {
  code: string;
  profile_id: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
};

// ------------------------------------------------------------------ timetable
// See supabase/migrations/0019_timetable.sql for the full grill rationale.

export type PeriodType = "teaching" | "break";

/** Per department, per day — Mon/Wed/Fri commonly differ in real Thai private schools. */
export type PeriodDefinition = {
  id: string;
  department_id: string;
  /** Null = department default; set = overrides the default for this one grade. See migration 0031. */
  grade_level_id: string | null;
  day_of_week: number; // 1(จันทร์)..6(เสาร์)
  period_no: number;
  period_type: PeriodType;
  label: string;
  start_time: string;
  end_time: string;
  /** The timetable version this grid belongs to (worker/d1/migrations/0001_timetable_versions.sql). */
  version_id: string;
};

/**
 * A timetable as a whole (periods + which slots each class uses), valid from `effective_from` until the next active
 * version of the same department. The base version ("ตารางเดิม") starts at 0001-01-01; a draft has no date and is in force nowhere.
 */
export type TimetableVersion = {
  id: string;
  department_id: string;
  name: string;
  status: "draft" | "active";
  effective_from: string | null;
  created_at: string;
};

/** What switching to a draft timetable from a date changes (preview_timetable_activation / activate_timetable). */
export type TimetableActivationSummary = {
  assignments: number;
  moved: number;
  dropped_slots: number;
  dropped_topics: number;
  skipped: number;
  covers_cancelled: number;
  confirmed_covers_on_removed_slots: number;
  teachers: number;
};

/** One slot of a timetable version, with the room that version gives it. The slot (schedule_entries) itself never changes identity. */
export type TimetableVersionEntry = {
  version_id: string;
  entry_id: string;
  room_id: string | null;
};

/**
 * Weekly recurring template (no specific dates) placing a
 * teaching_assignment into a day+period slot. DB trigger blocks: booking
 * into a non-'teaching' period, teacher/classroom double-booking (unless
 * both assignments share group_id), and edits once the term is locked.
 */
export type ScheduleEntry = {
  id: string;
  teaching_assignment_id: string;
  day_of_week: number;
  period_no: number;
  /** Physical room (rooms, migration 0161); null = not assigned. */
  room_id: string | null;
  created_at: string;
};

/** Physical room a schedule entry is held in (ห้อง 305) — not a student group (Classroom). Migration 0161. */
/** ครูพิเศษ / วิทยากรภายนอก: a name only, school-wide, no account (worker migration 0003). */
export type ExternalTeacher = {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
};

/** กีฬาสี (worker migration 0004): one run per academic year (or more), students get a color, athletes enter events within their color's quota. */
export type SportsDay = { id: string; department_id: string; academic_year: number; name: string; event_date: string | null; created_at: string };
export type SportsColor = { id: string; sports_day_id: string; name: string; hex: string; created_at: string };
export type SportsColorMember = { sports_day_id: string; student_id: string; color_id: string; created_at: string };
export type SportsEventGender = "male" | "female" | "mixed";
export type DocStyle = { id: 1; font: "Sarabun" | "Noto Sans Thai" | "Noto Serif Thai"; accent: string; header_note: string; updated_at: string };
export type SportsEventKind = "individual" | "team";
export type SportsEvent = {
  id: string;
  sports_day_id: string;
  name: string;
  gender: SportsEventGender;
  kind: SportsEventKind;
  /** Players per team; null for an individual event. */
  team_size: number | null;
  /** Entries (people, or teams for a team event) each color may send. */
  quota: number;
  created_at: string;
};
export type SportsEventGradeLevel = { event_id: string; grade_level_id: string };
/** team_no: 1..quota, the team the athlete plays for (worker migration 0006). */
export type SportsAthlete = { id: string; event_id: string; student_id: string; team_no: number; created_at: string };

export type Room = {
  id: string;
  department_id: string;
  name: string;
  is_active: boolean;
  created_at: string;
};

/**
 * แผนการสอน — a teaching_assignment's content broken into sequential units
 * (สัปดาห์ที่/คาบที่, teacher picks the count). "Current" unit for a session
 * is derived client-side: lowest unit_no with completed_at still null — a
 * queue, not a calendar mapping. See migration 0020.
 */
export type TeachingPlanUnit = {
  id: string;
  teaching_assignment_id: string;
  unit_no: number;
  title: string;
  description: string | null;
  completed_at: string | null;
  completed_on_plan: boolean | null;
  /** บันทึกหลังการสอน — reflection note captured alongside completed_at. See migration 0021. */
  note: string | null;
  created_at: string;
  updated_at: string;
};

/** A topic placed into a real teaching period; taught-state lives per slot. See migration 0142. */
export type TeachingPlanSlot = {
  id: string;
  teaching_assignment_id: string;
  slot_date: string; // YYYY-MM-DD
  period_no: number;
  completed_at: string | null;
  completed_on_plan: boolean | null;
  note: string | null;
  created_at: string;
  updated_at: string;
};

/** A ผังการเรียน topic placed in a slot (0164) — a period can hold several. */
export type TeachingPlanSlotTopic = { slot_id: string; topic_id: string; position: number };

// ---------------------------------------------------------------- attendance
// เช็คชื่อเข้าโรงเรียน — homeroom, once per student per day. See
// supabase/migrations/0026_attendance.sql for the full grill rationale.

export type AttendanceStatus = "present" | "late" | "absent" | "leave";

/** classroom_id is a snapshot at check-in time, not derived from enrollment — see migration 0026. */
export type AttendanceRecord = {
  id: string;
  student_id: string;
  classroom_id: string;
  date: string;
  status: AttendanceStatus;
  note: string | null;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * เช็คชื่อรายคาบ — one row per (student, schedule_entry, date), separate
 * from AttendanceRecord (homeroom, once per day). schedule_entry_id is the
 * anchor, not a classroom snapshot — see migration 0037. Force-set to
 * 'leave' server-side when an approved StudentLeaveRequest covers the date;
 * synced/un-synced into AttendanceRecord('leave') by a trigger when ALL of
 * the student's scheduled periods that day are 'leave'.
 */
export type PeriodAttendanceRecord = {
  id: string;
  schedule_entry_id: string;
  student_id: string;
  date: string;
  status: AttendanceStatus;
  note: string | null;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

/**
 * ครูแทนเช็คชื่อ (เข้าแถว = classroom_id | รายคาบ = schedule_entry_id) —
 * migration 0139. มีผลเมื่อ status='confirmed' และใบลา approved.
 */
export type CoverStatus = "pending" | "confirmed" | "declined" | "cancelled";
export type AttendanceCover = {
  id: string;
  leave_request_id: string;
  date: string;
  classroom_id: string | null;
  schedule_entry_id: string | null;
  cover_staff_id: string;
  proposed_by: string;
  status: CoverStatus;
  created_at: string;
  updated_at: string;
};

// ----------------------------------------------------------------- behavior
// คะแนนพฤติกรรม — event log, not one row per day. See
// supabase/migrations/0027_behavior_records.sql.

/** classroom_id is a snapshot at record time, same rationale as AttendanceRecord. */
export type BehaviorRecord = {
  id: string;
  student_id: string;
  classroom_id: string;
  date: string;
  points: number;
  reason: string;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

export type BehaviorSeverity = "minor" | "moderate" | "severe";

/** Preset (label + fixed points) a teacher can pick instead of typing freehand. Not FK'd from BehaviorRecord. severity is only ever set when points < 0. */
export type BehaviorCategory = {
  id: string;
  label: string;
  points: number;
  severity: BehaviorSeverity | null;
  created_at: string;
};

// ----------------------------------------------------------- tuition (0095)
// ค่าเทอม. Money rows are never deleted: cancel an invoice via status, void a
// payment via voided_at/void_reason.

export type TuitionPaymentMethod = "cash" | "transfer" | "other";

export type TuitionInvoice = {
  id: string;
  student_id: string;
  term_id: string;
  title: string;
  amount: number;
  due_date: string | null;
  status: "open" | "cancelled";
  // null for bulk-created invoices until a PDF is attached (0101).
  file_path: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

// Default amount per term (0101): pre-fills the new-invoice form and drives bulk create.
export type TuitionTermAmount = {
  id: string; // audit trail only (0102); term_id is the key
  term_id: string;
  amount: number;
  updated_by: string;
  updated_at: string;
};

export type TuitionPayment = {
  id: string;
  invoice_id: string;
  receipt_no: number;
  amount: number;
  method: TuitionPaymentMethod;
  paid_at: string;
  note: string | null;
  voided_at: string | null;
  void_reason: string | null;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

// ------------------------------------------------------- บัตรเติมเงิน (0107)
// Balance = sum of non-voided card_transactions.amount (signed). Writes go through RPCs only.

export type PosTerminal = {
  id: string;
  name: string;
  active: boolean;
  /** The terminal's own cashier account (0212); null until an admin sets its PIN. Written only by the pos-pin function. */
  profile_id: string | null;
  created_at: string;
  updated_at: string;
};

/** Catalogue row (0124). `code` is system-generated ("P-000123") and printed as a Code128 label. */
export type PosProduct = {
  id: string;
  code: string;
  name: string;
  price: number; // whole baht, 1–500
  category: string | null;
  active: boolean;
  image_path: string | null; // object name in the pos-products bucket (0126)
  created_at: string;
  updated_at: string;
};

export type StudentWallet = {
  id: string;
  student_id: string;
  daily_limit: number | null; // null = unlimited
  created_at: string;
  updated_at: string;
};

export type StudentCardStatus = "active" | "frozen" | "replaced";

export type StudentCard = {
  id: string;
  student_id: string;
  card_uid: string;
  status: StudentCardStatus;
  frozen_by: "parent" | "school" | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CardTransactionType = "topup_cash" | "topup_slip" | "sale" | "refund_withdraw";

export type CardTransaction = {
  id: string;
  student_id: string;
  card_id: string | null;
  type: CardTransactionType;
  amount: number; // signed: top-ups > 0, sales / cash-outs < 0
  terminal_id: string | null;
  note: string | null;
  voided_at: string | null;
  void_reason: string | null;
  voided_by: string | null;
  recorded_by: string;
  created_at: string;
  updated_at: string;
};

/** pos_lookup() result — all a cashier ever sees of a student. */
export type PosStudent = {
  student_id: string;
  student_code: string;
  name: string;
  avatar_path: string | null;
  avatar_updated_at: string;
  classroom: string | null;
  department: string | null;
  balance: number;
  daily_limit: number | null;
  spent_today: number;
  card_status: StudentCardStatus | null;
};

export type CardSlipStatus = "pending" | "approved" | "rejected" | "voided";

export type CardSlipRequest = {
  id: string;
  student_id: string;
  requested_by: string;
  amount: number;
  transferred_at: string;
  slip_path: string; // card-slips bucket, <student_id>/<uuid>.jpg
  status: CardSlipStatus;
  approved_amount: number | null;
  reject_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  tx_id: string | null;
  created_at: string;
  updated_at: string;
};

/** student_cards.kind (migration 0152): qr = token the system issues; barcode / rfid = a physical card scanned in. */
export type CardKind = "qr" | "barcode" | "rfid";
/** card_live_cards() — never carries the full card_uid, only its last 4 characters. */
export type LiveCard = { id: string; student_id: string; kind: CardKind; status: StudentCardStatus; frozen_by: "parent" | "school" | null; last4: string; created_at: string };
/** card_history() — derived from audit_logs. */
export type CardHistoryRow = { at: string; actor: string | null; action: "bind" | "revoke" | "lock" | "unlock"; kind: CardKind; last4: string };

/** card_my_qr() — the live QR token (migration 0117); null when the student has none. */
export type StudentQr = { token: string; status: StudentCardStatus; frozen_by: "parent" | "school" | null };

/** card_portal_summary() — what a parent / student sees of the card. */
export type CardPortalSummary = {
  balance: number;
  daily_limit: number | null;
  spent_today: number;
  card_status: StudentCardStatus | null;
  /** Who froze it — a parent may only lift their own freeze (migration 0110). */
  card_frozen_by: "parent" | "school" | null;
};

type ReportTotals = { sales_count: number; sales_total: number; cash_topup_total: number; slip_topup_total: number };

/** card_report() — voided rows are excluded from every figure and listed in `voids`. */
export type CardReport = {
  totals: ReportTotals & { refund_total: number };
  by_terminal: (ReportTotals & { terminal_id: string | null; name: string | null })[];
  by_cashier: (Omit<ReportTotals, "slip_topup_total"> & { profile_id: string; name: string })[];
  voids: {
    id: string;
    type: CardTransactionType;
    amount: number;
    created_at: string;
    voided_at: string;
    void_reason: string;
    cashier: string;
    voided_by_name: string | null; // null on voids from before 0130
    student_name: string;
  }[];
};

/** card_topup_list() row — a cash / slip top-up, voided or not (migration 0130). */
export type CardTopupRow = {
  id: string;
  type: "topup_cash" | "topup_slip";
  amount: number;
  created_at: string;
  student_id: string;
  student_code: string;
  student_name: string;
  cashier: string;
  voided_at: string | null;
  void_reason: string | null;
  voided_by_name: string | null;
};

export type CardSaleRow = {
  id: string;
  amount: number;
  created_at: string;
  student_code: string;
  student_name: string;
  cashier: string;
  terminal: string | null;
  voided_at: string | null;
  items: { name: string; qty: number; price: number }[];
};

/** pos_sale / pos_sale_items. When a student PIN is required the sale is NOT made and ok is false (a wrong PIN is a result so the attempt counter commits). */
export type PosSaleResult =
  | { ok: true; tx_id: string; amount: number; balance: number }
  | { ok: false; status: "pin_required" }
  | { ok: false; status: "bad"; attempts_left: number }
  | { ok: false; status: "locked"; locked_until: string };

export type PosMyToday = {
  sales_count: number;
  sales_total: number;
  topup_total: number;
  transactions: {
    id: string;
    type: CardTransactionType;
    amount: number;
    created_at: string;
    voided_at: string | null;
    student_name: string;
  }[];
};

/** pos_student_recent() row — the POS student card's history (no cashier / terminal). */
export type PosStudentTx = { id: string; type: CardTransactionType; amount: number; created_at: string; voided_at: string | null };

// ------------------------------------------------------------- academic_terms
// See supabase/migrations/0018_academic_terms.sql for the full grill rationale.

export type TermType = "term1" | "term2" | "summer";
export type TermStatus = "upcoming" | "active" | "locked" | "archived";

/** Per department (KG/PRI/SEC keep independent calendars). status='locked'/'archived' freezes writes on teaching_assignments/student_classroom_enrollments for that department+year. */
export type AcademicTerm = {
  id: string;
  department_id: string;
  academic_year: number; // พ.ศ.
  term_type: TermType;
  start_date: string | null;
  end_date: string | null;
  status: TermStatus;
  created_at: string;
  updated_at: string;
};

export type AcademicEventType = "holiday" | "school_event" | "exam_period" | "teacher_workday" | "suspended";

/** ปฏิทินกิจกรรม/วันหยุด. No department link (see AcademicEventDepartment) = applies to the whole school. */
export type AcademicEvent = {
  id: string;
  name: string;
  event_type: AcademicEventType;
  start_date: string;
  end_date: string;
  students_attend: boolean;
  staff_attend: boolean;
  description: string | null;
  show_in_schedule: boolean;
  /** Flag only — no delivery job reads it yet. See migration 0085. */
  notify_users: boolean;
  /** Students attend but the periods overlapping start_time..end_time (or all periods when no window) are replaced by the event. See migration 0166. */
  replaces_classes: boolean;
  start_time: string | null;
  end_time: string | null;
  /** Dedupe key for API-synced rows, e.g. "iapp:2026-01-01" — null for manually created events. See migration 0045. */
  external_ref: string | null;
  created_at: string;
  updated_at: string;
};

/** Which grade levels an academic_event applies to — no rows = every grade of its departments. */
export type AcademicEventGradeLevel = {
  event_id: string;
  grade_level_id: string;
};

/** Which departments an academic_event applies to — no rows for an event = whole school. */
export type AcademicEventDepartment = {
  event_id: string;
  department_id: string;
};

type Table<Row, Insert = Partial<Row>> = {
  Row: Row;
  Insert: Insert;
  Update: Partial<Insert>;
  Relationships: [];
};

/** Columns the database fills in itself are never required on insert. */
type Generated = "id" | "created_at" | "updated_at";

/** Nullable and defaulted columns are optional on insert; the rest are not. */
type InsertOf<Row, Optional extends keyof Row> = Omit<Row, Generated | Optional> &
  Partial<Pick<Row, Extract<Optional, keyof Row>>>;

/**
 * Hand-written until the schema settles. Regenerate with:
 *   npx supabase gen types typescript --project-id <id> > src/lib/database.types.ts
 */
export type Database = {
  public: {
    Tables: {
      departments: Table<Department, InsertOf<Department, never>>;
      position_titles: Table<PositionTitle, InsertOf<PositionTitle, never>>;
      // profiles.id is the auth.users id, so it is supplied, not generated.
      profiles: Table<
        Profile,
        Omit<
          Profile,
          | "created_at"
          | "updated_at"
          | "department_id"
          | "prefix"
          | "email"
          | "phone"
          | "national_id"
          | "date_of_birth"
          | "line_user_id"
          | "line_notifications_enabled"
          | "is_active"
          | "teacher_code"
          | "learning_area_id"
          | "must_change_password"
          | "avatar_path"
          | "banner_path"
          | "banner_focus_x"
          | "banner_focus_y"
          | "banner_colors"
          | "house_no"
          | "village_no"
          | "alley"
          | "road"
          | "subdistrict"
          | "district"
          | "province"
          | "postal_code"
        > &
          Partial<
            Pick<
              Profile,
              | "department_id"
              | "prefix"
              | "email"
              | "phone"
              | "national_id"
              | "date_of_birth"
              | "line_user_id"
              | "line_notifications_enabled"
              | "is_active"
              | "teacher_code"
              | "learning_area_id"
              | "must_change_password"
              | "avatar_path"
              | "banner_path"
              | "banner_focus_x"
              | "banner_focus_y"
              | "banner_colors"
              | "house_no"
              | "village_no"
              | "alley"
              | "road"
              | "subdistrict"
              | "district"
              | "province"
              | "postal_code"
            >
          >
      >;
      profile_roles: Table<ProfileRole, InsertOf<ProfileRole, "position_title_id">>;
      students: Table<
        Student,
        InsertOf<
          Student,
          | "status"
          | "profile_id"
          | "national_id"
          | "avatar_path"
          | "date_of_birth"
          | "latitude"
          | "longitude"
          | "prefix"
          | "grade_level_id"
          | "phone"
          | "email"
          | "house_no"
          | "village_no"
          | "alley"
          | "road"
          | "subdistrict"
          | "district"
          | "province"
          | "postal_code"
          | "family_status"
          | "blood_type"
          | "chronic_disease"
          | "drug_allergy"
          | "food_allergy"
        >
      >;
      guardianships: Table<{ parent_id: string; student_id: string }>;
      guidance_results: Table<GuidanceResult, InsertOf<GuidanceResult, never>>;
      school_settings: Table<SchoolSettings>;
      department_settings: Table<DepartmentSettings>;
      learning_areas: Table<LearningArea, InsertOf<LearningArea, "parent_id">>;
      subjects: Table<
        Subject,
        InsertOf<
          Subject,
          "name_en" | "is_active" | "suggested_grade_level_id" | "suggested_term" | "grading_method" | "cover_path" | "cover_id" | "cover_focus_x" | "cover_focus_y" | "scene_theme"
        >
      >;
      subject_cover_library: Table<SubjectCoverLibrary, InsertOf<SubjectCoverLibrary, never>>;
      study_plans: Table<StudyPlan, InsertOf<StudyPlan, never>>;
      grade_levels: Table<GradeLevel, InsertOf<GradeLevel, "sort_order" | "is_entry_point">>;
      curriculum_cohorts: Table<CurriculumCohort, InsertOf<CurriculumCohort, never>>;
      curriculum_subjects: Table<
        CurriculumSubject,
        InsertOf<CurriculumSubject, "study_plan_id" | "term" | "score_collect_pct" | "score_exam_pct">
      >;
      learning_units: Table<LearningUnit, InsertOf<LearningUnit, "name_en" | "sort_order">>;
      kg_assessment_topics: Table<KgAssessmentTopic, InsertOf<KgAssessmentTopic, "sort_order">>;
      student_cohort_enrollments: Table<
        StudentCohortEnrollment,
        InsertOf<StudentCohortEnrollment, "study_plan_id">
      >;
      classrooms: Table<Classroom, InsertOf<Classroom, "is_active">>;
      student_classroom_enrollments: Table<
        StudentClassroomEnrollment,
        InsertOf<StudentClassroomEnrollment, never>
      >;
      transfer_intakes: Table<TransferIntake, InsertOf<TransferIntake, "intake_date">>;
      classroom_homeroom_teachers: Table<
        ClassroomHomeroomTeacher,
        InsertOf<ClassroomHomeroomTeacher, never>
      >;
      teaching_assignments: Table<
        TeachingAssignment,
        InsertOf<
          TeachingAssignment,
          "term" | "group_id" | "plan_group_id" | "score_collect_pct" | "score_exam_pct" | "split_exam_items" | "external_teacher_id" | "practice_budget"
        >
      >;
      external_teachers: Table<ExternalTeacher, InsertOf<ExternalTeacher, "id" | "created_at" | "updated_at">>;
      doc_style: Table<DocStyle>;
      sports_days: Table<SportsDay, InsertOf<SportsDay, "id" | "created_at" | "event_date">>;
      sports_colors: Table<SportsColor, InsertOf<SportsColor, "id" | "created_at">>;
      sports_color_members: Table<SportsColorMember, InsertOf<SportsColorMember, "created_at">>;
      sports_events: Table<SportsEvent, InsertOf<SportsEvent, "id" | "created_at" | "gender" | "kind" | "team_size" | "quota">>;
      sports_event_grade_levels: Table<SportsEventGradeLevel, SportsEventGradeLevel>;
      sports_athletes: Table<SportsAthlete, InsertOf<SportsAthlete, "id" | "created_at" | "team_no">>;
      score_items: Table<
        ScoreItem,
        InsertOf<ScoreItem, "description" | "due_date" | "publish_at" | "requires_submission" | "notified_at" | "mirror_key">
      >;
      assignment_attachments: Table<AssignmentAttachment, InsertOf<AssignmentAttachment, "uploaded_at">>;
      assignment_submissions: Table<
        AssignmentSubmission,
        InsertOf<AssignmentSubmission, "content" | "submitted_at" | "reopened">
      >;
      submission_attachments: Table<SubmissionAttachment, InsertOf<SubmissionAttachment, "uploaded_at">>;
      student_item_scores: Table<StudentItemScore, InsertOf<StudentItemScore, "feedback">>;
      student_grade_status: Table<StudentGradeStatus, InsertOf<StudentGradeStatus, never>>;
      interview_items: Table<InterviewItem, InsertOf<InterviewItem, "id" | "publish_at" | "created_at">>;
      student_interview_results: Table<StudentInterviewResult, InsertOf<StudentInterviewResult, never>>;
      student_pass_fail_scores: Table<StudentPassFailScore, InsertOf<StudentPassFailScore, "feedback">>;
      line_link_codes: Table<LineLinkCode, InsertOf<LineLinkCode, "used_at">>;
      teaching_plan_units: Table<
        TeachingPlanUnit,
        InsertOf<TeachingPlanUnit, "description" | "completed_at" | "completed_on_plan" | "note">
      >;
      teaching_plan_slots: Table<
        TeachingPlanSlot,
        InsertOf<TeachingPlanSlot, "completed_at" | "completed_on_plan" | "note">
      >;
      teaching_plan_slot_topics: Table<TeachingPlanSlotTopic, InsertOf<TeachingPlanSlotTopic, "position">>;
      period_definitions: Table<PeriodDefinition, InsertOf<PeriodDefinition, never>>;
      timetable_versions: Table<TimetableVersion, InsertOf<TimetableVersion, "name" | "status" | "effective_from">>;
      timetable_version_entries: Table<TimetableVersionEntry, InsertOf<TimetableVersionEntry, "room_id">>;
      schedule_entries: Table<ScheduleEntry, InsertOf<ScheduleEntry, "room_id">>;
      rooms: Table<Room, InsertOf<Room, "is_active">>;
      time_clock_records: Table<
        TimeClockRecord,
        InsertOf<
          TimeClockRecord,
          "clock_in_lat" | "clock_in_lng" | "clock_out_time" | "clock_out_lat" | "clock_out_lng" | "auto_clock_out"
        >
      >;
      premises_exit_requests: Table<
        PremisesExitRequest,
        InsertOf<PremisesExitRequest, "status" | "approved_by" | "approved_at" | "return_time" | "planned_return_time" | "no_return">
      >;
      student_premises_exit_requests: Table<
        StudentPremisesExitRequest,
        InsertOf<StudentPremisesExitRequest, "planned_return_time" | "no_return" | "return_time" | "status" | "approved_by" | "approved_at">
      >;
      push_subscriptions: Table<PushSubscriptionRow, InsertOf<PushSubscriptionRow, never>>;
      leave_types: Table<LeaveType, InsertOf<LeaveType, never>>;
      leave_requests: Table<
        LeaveRequest,
        InsertOf<LeaveRequest, "days" | "attachment_path" | "status" | "approved_by" | "approved_at">
      >;
      student_leave_requests: Table<
        StudentLeaveRequest,
        InsertOf<StudentLeaveRequest, "days" | "status" | "approved_by" | "approved_at">
      >;
      duty_points: Table<DutyPoint, InsertOf<DutyPoint, "active" | "mode" | "fixed_staff_id">>;
      duty_assignments: Table<DutyAssignment, InsertOf<DutyAssignment, never>>;
      duty_transfer_requests: Table<
        DutyTransferRequest,
        InsertOf<DutyTransferRequest, "status" | "duty_point_id" | "date" | "assignment_id">
      >;
      duty_weekly_template: Table<DutyWeeklyTemplate, InsertOf<DutyWeeklyTemplate, never>>;
      salary_grades: Table<SalaryGrade, InsertOf<SalaryGrade, "min_salary" | "max_salary">>;
      employee_positions: Table<
        EmployeePosition,
        InsertOf<EmployeePosition, "manager_id" | "job_title_id" | "career_path_notes" | "employee_status" | "end_date">
      >;
      employee_compensation: Table<EmployeeCompensation, InsertOf<EmployeeCompensation, "salary_grade_id">>;
      employee_status_history: Table<EmployeeStatusHistoryEntry, InsertOf<EmployeeStatusHistoryEntry, "effective_date">>;
      documents: Table<EmployeeDocument, InsertOf<EmployeeDocument, never>>;
      contracts: Table<Contract, InsertOf<Contract, "end_date" | "document_id">>;
      academic_terms: Table<AcademicTerm, InsertOf<AcademicTerm, "start_date" | "end_date" | "status">>;
      academic_events: Table<
        AcademicEvent,
        InsertOf<
          AcademicEvent,
          | "students_attend"
          | "staff_attend"
          | "external_ref"
          | "description"
          | "show_in_schedule"
          | "notify_users"
          | "replaces_classes"
          | "start_time"
          | "end_time"
        >
      >;
      academic_event_grade_levels: Table<AcademicEventGradeLevel, AcademicEventGradeLevel>;
      academic_event_departments: Table<AcademicEventDepartment, AcademicEventDepartment>;
      student_contacts: Table<
        StudentContact,
        InsertOf<
          StudentContact,
          | "relationship_note"
          | "is_primary"
          | "prefix"
          | "phone"
          | "email"
          | "house_no"
          | "village_no"
          | "alley"
          | "road"
          | "subdistrict"
          | "district"
          | "province"
          | "postal_code"
        >
      >;
      student_guardian_financials: Table<
        StudentGuardianFinancial,
        InsertOf<StudentGuardianFinancial, "occupation" | "workplace" | "monthly_income">
      >;
      attendance_records: Table<AttendanceRecord, InsertOf<AttendanceRecord, "note">>;
      period_attendance_records: Table<PeriodAttendanceRecord, InsertOf<PeriodAttendanceRecord, "note">>;
      attendance_covers: Table<AttendanceCover, InsertOf<AttendanceCover, "status" | "classroom_id" | "schedule_entry_id">>;
      behavior_records: Table<BehaviorRecord, InsertOf<BehaviorRecord, never>>;
      behavior_categories: Table<BehaviorCategory, InsertOf<BehaviorCategory, "severity">>;
      tuition_invoices: Table<TuitionInvoice, InsertOf<TuitionInvoice, "due_date" | "status">>;
      tuition_term_amounts: Table<TuitionTermAmount, Omit<TuitionTermAmount, "id" | "updated_at">>;
      tuition_payments: Table<
        TuitionPayment,
        InsertOf<TuitionPayment, "receipt_no" | "paid_at" | "note" | "voided_at" | "void_reason">
      >;
      pos_terminals: Table<PosTerminal, InsertOf<PosTerminal, "active" | "profile_id">>;
      pos_products: Table<PosProduct, Pick<PosProduct, "name" | "price"> & Partial<Pick<PosProduct, "category" | "active" | "image_path">>>;
      student_wallets: Table<StudentWallet, InsertOf<StudentWallet, "daily_limit">>;
      student_cards: Table<StudentCard, Partial<StudentCard>>;
      card_transactions: Table<CardTransaction, Record<string, never>>;
      card_slip_requests: Table<
        CardSlipRequest,
        Pick<CardSlipRequest, "student_id" | "requested_by" | "amount" | "transferred_at" | "slip_path">
      >;
      audit_logs: Table<{
        id: number;
        actor_id: string | null;
        actor_roles: Role[];
        action: string;
        table_name: string;
        record_id: string;
        changes: unknown;
        created_at: string;
      }>;
      exam_questions: Table<ExamQuestion, InsertOf<ExamQuestion, "subject_id" | "plan_topic_id" | "correct_answer" | "points" | "difficulty" | "topic" | "tags">>;
      exam_question_choices: Table<ExamQuestionChoice, InsertOf<ExamQuestionChoice, "is_correct" | "position">>;
      exam_sessions: Table<
        ExamSession,
        InsertOf<
          ExamSession,
          | "opens_at"
          | "closes_at"
          | "room_id"
          | "exam_type"
          | "round"
          | "is_enabled"
          | "duration_minutes"
          | "max_attempts"
          | "shuffle_questions"
          | "shuffle_choices"
          | "strict_mode"
          | "sync_to_gradebook"
          | "gradebook_item_id"
          | "review_released"
        >
      >;
      exam_topic_sets: Table<
        ExamTopicSet,
        InsertOf<ExamTopicSet, "exam_type" | "round" | "no_exam" | "approval_status" | "approval_note" | "approved_by" | "approved_at">
      >;
      exam_topic_set_topics: Table<ExamTopicSetTopic, ExamTopicSetTopic>;
      exam_session_targets: Table<ExamSessionTarget, ExamSessionTarget>;
      exam_session_sets: Table<ExamSessionSet, InsertOf<ExamSessionSet, "gradebook_item_id">>;
      exam_seat_templates: Table<ExamSeatTemplate, InsertOf<ExamSeatTemplate, "created_by">>;
      exam_session_seating: Table<ExamSessionSeating, InsertOf<ExamSessionSeating, "template_id" | "updated_at">>;
      exam_session_rooms: Table<ExamSessionRoom, InsertOf<ExamSessionRoom, "id" | "room_id" | "seat_rows" | "seat_cols" | "template_id">>;
      exam_session_seats: Table<ExamSessionSeat, ExamSessionSeat>;
      exam_session_special_seats: Table<ExamSessionSpecialSeat, never>;
      exam_session_questions: Table<ExamSessionQuestion, ExamSessionQuestion>;
      exam_session_practice_questions: Table<ExamSessionPracticeQuestion, ExamSessionPracticeQuestion>;
      exam_attempt_grants: Table<ExamAttemptGrant, never>;
      exam_attempts: Table<
        ExamAttempt,
        InsertOf<
          ExamAttempt,
          | "attempt_no"
          | "started_at"
          | "submitted_at"
          | "status"
          | "question_order"
          | "score"
          | "holder_session"
          | "holder_seen_at"
          | "takeover_session"
          | "takeover_requested_at"
          | "is_manual"
          | "manual_note"
          | "manual_by"
          | "is_scan"
          | "scan_extra"
        >
      >;
      exam_security_events: Table<ExamSecurityEvent, InsertOf<ExamSecurityEvent, "attempt_id" | "student_id" | "device" | "ip" | "actor" | "at">>;
      exam_session_codes: Table<ExamSessionCode, ExamSessionCode>;
      exam_code_state: Table<ExamCodeState, InsertOf<ExamCodeState, "fails" | "locked" | "passed">>;
      exam_attempt_answers: Table<
        ExamAttemptAnswer,
        InsertOf<ExamAttemptAnswer, "choice_id" | "short_answer" | "is_correct" | "points_awarded" | "answered_at">
      >;
      exam_attempt_events: Table<ExamAttemptEvent, InsertOf<ExamAttemptEvent, "at">>;
      study_map_library: Table<{ id: string; name: string; theme: "forest" }>;
      study_map_assignments: Table<{ plan_subject_id: string; grade_level_id: string; map_id: string }, { plan_subject_id: string; grade_level_id: string; map_id: string }>;
      plan_subjects: Table<PlanSubject, InsertOf<PlanSubject, "color" | "icon">>;
      plan_lessons: Table<PlanLesson, InsertOf<PlanLesson, "sort_order">>;
      plan_lesson_subjects: Table<PlanLessonSubject, InsertOf<PlanLessonSubject, never>>;
      dept_overview_hidden_subjects: Table<DeptOverviewHiddenSubject, InsertOf<DeptOverviewHiddenSubject, "created_at">>;
      plan_topics: Table<PlanTopic, InsertOf<PlanTopic, "sort_order">>;
      practice_sets: Table<PracticeSet, InsertOf<PracticeSet, "subject_id" | "title" | "topic_id" | "topic" | "difficulty" | "practice_draw_count">>;
      practice_set_questions: Table<PracticeSetQuestion, PracticeSetQuestion>;
      practice_attempts: Table<
        PracticeAttempt,
        InsertOf<PracticeAttempt, "started_at" | "submitted_at" | "status" | "question_order" | "score" | "config_id" | "max_score" | "expires_at">
      >;
      practice_attempt_answers: Table<
        PracticeAttemptAnswer,
        InsertOf<PracticeAttemptAnswer, "choice_id" | "short_answer" | "is_correct" | "points_awarded" | "answered_at">
      >;
    };
    Views: Record<string, never>;
    Functions: {
      leave_policy: {
        Args: { audience: string; action?: string; effective?: string; latest?: number; value?: unknown; preview?: number };
        Returns: unknown;
      };
      guidance_submit: {
        Args: { p_answers: number[]; p_test?: string };
        Returns: { id: string; code: string; scores: Record<string, number> };
      };
      create_timetable_draft: {
        Args: { p_department_id: string; p_name?: string; p_blank?: boolean };
        Returns: string;
      };
      delete_timetable_draft: {
        Args: { p_version_id: string };
        Returns: void;
      };
      preview_timetable_activation: {
        Args: { p_version_id: string; p_effective_from: string };
        Returns: TimetableActivationSummary;
      };
      activate_timetable: {
        Args: { p_version_id: string; p_effective_from: string };
        Returns: TimetableActivationSummary & { activation_id: string };
      };
      undo_timetable_activation: {
        Args: { p_version_id: string };
        Returns: void;
      };
      place_timetable_slot: {
        Args: { p_version_id: string; p_assignment_id: string; p_day_of_week: number; p_period_no: number; p_room_id?: string | null };
        Returns: string;
      };
      move_timetable_slot: {
        Args: { p_version_id: string; p_entry_id: string; p_day_of_week: number; p_period_no: number };
        Returns: string;
      };
      remove_timetable_slot: {
        Args: { p_version_id: string; p_entry_id: string };
        Returns: void;
      };
      set_timetable_slot_room: {
        Args: { p_version_id: string; p_entry_id: string; p_room_id: string | null };
        Returns: void;
      };
      teaching_doc_save: {
        Args: { p_lesson_id: string; p_topic_id: string | null; p_version: number; p_body: string };
        Returns: { id: string; version: number };
      };
      teaching_doc_set_visible: {
        Args: { p_doc_id: string; p_visible: boolean };
        Returns: unknown;
      };
      set_plan_link: {
        Args: { p_assignment: string; p_mates: string[] };
        Returns: { copied: number; skipped: number }[];
      };
      set_exam_session_seats: {
        Args: { p_session: string; p_seats: { student_id: string; room: string; seat_row: number; seat_col: number }[] };
        Returns: void;
      };
      add_exam_session_room: {
        Args: { p_session: string };
        Returns: string;
      };
      add_exam_special_seat: {
        Args: { p_room_row: string };
        Returns: string;
      };
      set_exam_special_seat: {
        Args: { p_seat: string; p_student: string | null };
        Returns: void;
      };
      exam_room_conflicts: {
        Args: { p_room: string; p_opens: string; p_closes: string; p_exclude?: string | null };
        Returns: { session_id: string; title: string; exam_type: string | null; round: number | null; opens_at: string; closes_at: string; teacher_name: string }[];
      };
      exam_seating_status: {
        Args: { p_sessions: string[] };
        Returns: { session_id: string; rooms_total: number; rooms_no_room: number; rooms_no_grid: number; clash: boolean; capacity: number; roster: number; seated: number }[];
      };
      exam_room_conflict_seats: {
        Args: { p_session: string; p_room: string };
        Returns: { session_id: string; title: string; opens_at: string; student_name: string; student_code: string; seat_row: number; seat_col: number; seat_rows: number; seat_cols: number }[];
      };
      attendance_duties: {
        Args: { p_profile: string; p_date: string };
        Returns: { classroom_id: string | null; schedule_entry_id: string | null; label: string; period_no: number | null }[];
      };
      my_attendance_covers: {
        Args: { p_from: string; p_to: string };
        Returns: {
          id: string;
          date: string;
          status: CoverStatus;
          classroom_id: string;
          schedule_entry_id: string | null;
          label: string;
          owner_name: string;
          leave_status: LeaveStatus;
          room_label: string;
          period_no: number | null;
          subject_code: string | null;
          subject_name: string | null;
          owner_avatar_path: string | null;
          owner_updated_at: string | null;
        }[];
      };
      student_lifetime_exp: {
        Args: Record<string, never>;
        Returns: {
          sub_on_time: number;
          sub_late: number;
          att_present: number;
          att_late: number;
          behavior_points: number;
        }[];
      };
      submit_exam_attempt: {
        Args: { p_attempt_id: string; p_answers?: { question_id: string; choice_id: string | null; short_answer: string | null }[] };
        Returns: void;
      };
      set_exam_attempt_manual_score: {
        Args: { p_session_id: string; p_student_id: string; p_score: number; p_note: string };
        Returns: "synced" | "off" | "not_synced";
      };
      grant_exam_retake: {
        Args: { p_session_id: string; p_student_ids: string[] };
        Returns: number;
      };
      save_exam_answers: {
        Args: { p_attempt_id: string; p_answers: { question_id: string; choice_id: string | null; short_answer: string | null }[] };
        Returns: void;
      };
      handover_teaching_assignments: {
        Args: { p_items: { assignment_id: string; to_teacher: string }[]; p_effective?: string };
        Returns: {
          moved: number;
          topic_sets: number;
          sessions_moved: number;
          sessions_left: number;
          plans_unlinked: number;
        };
      };
      submit_exam_topic_set: { Args: { p_id: string }; Returns: undefined };
      submit_no_exam_set: { Args: { p_assignment: string; p_exam_type: string; p_round?: number | null }; Returns: string };
      request_exam_no_exam: { Args: { p_id: string }; Returns: undefined };
      cancel_exam_no_exam: { Args: { p_id: string }; Returns: undefined };
      revoke_exam_topic_set_approval: { Args: { p_id: string }; Returns: undefined };
      self_approve_exam_topic_set: { Args: { p_id: string }; Returns: undefined };
      approver_set_no_exam: { Args: { p_id: string; p_no_exam: boolean }; Returns: undefined };
      decide_exam_topic_set: { Args: { p_id: string; p_approve: boolean; p_note?: string | null }; Returns: undefined };
      exam_review_key: { Args: { p_attempt: string }; Returns: ExamReviewKeyRow[] };
      exam_attempt_paper: { Args: { p_attempt_id: string }; Returns: ExamAttemptPaper };
      save_exam_scan: { Args: { p_session_id: string; p_student_id: string; p_answers: { question_id: string; choice_id: string | null }[]; p_extra: number }; Returns: "synced" | "off" | "not_synced" };
      practice_check: { Args: { p_session: string; p_question: string; p_choice?: string | null; p_text?: string | null }; Returns: PracticeCheckResult };
      verify_exam_code: { Args: { p_session_id: string; p_code: string }; Returns: "ok" | "wrong" | "locked" };
      unlock_exam_code: { Args: { p_session_id: string; p_student_id: string }; Returns: void };
      claim_exam_attempt: { Args: { p_attempt_id: string }; Returns: ExamClaimStatus };
      approve_exam_takeover: { Args: { p_attempt_id: string }; Returns: void };
      keep_other_sessions: { Args: Record<string, never>; Returns: boolean };
      save_practice_answer: {
        Args: { p_attempt_id: string; p_question_id: string; p_choice_id: string | null; p_short_answer: string | null };
        Returns: PracticeAttemptAnswer;
      };
      submit_practice_attempt: {
        Args: { p_attempt_id: string };
        Returns: PracticeAttempt;
      };
      practice_score_save: {
        Args: { p_id?: string | null; p_assignment_id: string; p_set_id: string; p_question_count: number; p_opens_at: string | null; p_closes_at: string | null; p_attempts_per_day: number; p_pass_pct: number; p_max_score: number; p_duration_minutes: number | null };
        Returns: string;
      };
      practice_score_copy: { Args: { p_id: string; p_assignment_ids: string[] }; Returns: number };
      practice_score_delete: { Args: { p_id: string }; Returns: void };
      practice_score_list: { Args: { p_assignment_id: string }; Returns: PracticeScoreConfigRow[] };
      practice_budget_set: { Args: { p_assignment_id: string; p_budget: number | null }; Returns: void };
      practice_topic_hidden_list: { Args: { p_assignment_id: string }; Returns: { topic_id: string }[] };
      practice_topic_set_hidden: { Args: { p_assignment_id: string; p_topic_id: string; p_hidden: boolean }; Returns: void };
      practice_lesson_hidden_list: { Args: { p_assignment_id: string }; Returns: { lesson_id: string }[] };
      practice_lesson_set_hidden: { Args: { p_assignment_id: string; p_lesson_id: string; p_hidden: boolean }; Returns: void };
      practice_score_mine: { Args: Record<string, never>; Returns: PracticeScoreMine[] };
      practice_score_preset_list: { Args: Record<string, never>; Returns: PracticeScorePreset[] };
      practice_score_preset_save: {
        Args: { p_name: string; p_question_count: number | null; p_max_score: number | null; p_attempts_per_day: number | null; p_pass_pct: number | null; p_duration_minutes: number | null; p_opens_at: string | null; p_closes_at: string | null };
        Returns: string;
      };
      practice_score_preset_delete: { Args: { p_id: string }; Returns: void };
      practice_score_students: { Args: { p_config_id: string }; Returns: PracticeScoreStudent[] };
      practice_score_start: { Args: { p_config_id: string }; Returns: PracticeAttempt };
      staff_attendance_status: {
        Args: { p_start: string; p_end: string };
        Returns: StaffAttendanceStatusRow[];
      };
      set_staff_attendance_override: {
        Args: { p_profile_id: string; p_date: string; p_status: AttendanceStatus; p_reason: string };
        Returns: void;
      };
      clear_staff_attendance_override: {
        Args: { p_profile_id: string; p_date: string };
        Returns: void;
      };
      pos_lookup: {
        Args: { p_card_uid: string | null; p_student_id: string | null };
        Returns: PosStudent;
      };
      pos_sale: {
        Args: { p_card_uid: string; p_amount: number; p_terminal_id: string | null; p_client_tx_id: string | null; p_pin: string | null };
        Returns: PosSaleResult;
      };
      pos_sale_items: {
        Args: { p_card_uid: string; p_items: { product_id: string; qty: number; price: number }[]; p_terminal_id: string | null; p_client_tx_id: string | null; p_pin: string | null };
        Returns: PosSaleResult;
      };
      card_settings_get: {
        Args: Record<string, never>;
        Returns: { pin_threshold: number };
      };
      card_settings_set: {
        Args: { p_pin_threshold: number };
        Returns: void;
      };
      card_rfid_status: {
        Args: { p_student_id: string };
        Returns: { status: "active" | "frozen"; frozen_by: "parent" | "school" | null; last4: string } | null;
      };
      card_set_rfid_frozen: {
        Args: { p_student_id: string; p_frozen: boolean };
        Returns: undefined;
      };
      card_pin_status: {
        Args: { p_student_id: string };
        Returns: { has_pin: boolean; pin_threshold: number };
      };
      card_set_pin: {
        Args: { p_student_id: string; p_pin: string };
        Returns: void;
      };
      card_reset_pin: {
        Args: { p_student_id: string };
        Returns: void;
      };
      pos_topup_cash: {
        Args: { p_card_uid: string | null; p_student_id: string | null; p_amount: number; p_terminal_id: string | null; p_client_tx_id: string | null };
        Returns: { ok: true; tx_id: string; amount: number; balance: number };
      };
      card_void_topup: {
        Args: { p_tx_id: string; p_reason: string };
        Returns: { ok: true; balance: number };
      };
      card_topup_list: {
        Args: { p_from: string; p_to: string; p_q: string | null };
        Returns: CardTopupRow[];
      };
      card_sales_list: {
        Args: { p_from: string; p_to: string; p_q: string | null };
        Returns: CardSaleRow[];
      };
      pos_void: {
        Args: { p_tx_id: string; p_reason: string };
        Returns: { ok: true; balance: number };
      };
      card_refund_withdraw: {
        Args: { p_student_id: string; p_amount: number; p_note: string | null };
        Returns: { ok: true; tx_id: string; balance: number };
      };
      card_bind: {
        Args: { p_student_id: string; p_card_uid: string; p_kind: "barcode" | "rfid" };
        Returns: void;
      };
      card_revoke: {
        Args: { p_card_id: string };
        Returns: void;
      };
      card_set_locked: {
        Args: { p_card_id: string; p_locked: boolean };
        Returns: void;
      };
      card_live_cards: {
        Args: Record<string, never>;
        Returns: LiveCard[];
      };
      card_history: {
        Args: { p_student_id: string };
        Returns: CardHistoryRow[];
      };
      pos_student_by_code: {
        Args: { p_code: string };
        Returns: string;
      };
      card_issue_qr: {
        Args: { p_student_id: string };
        Returns: void;
      };
      card_issue_qr_bulk: {
        Args: { p_student_ids: string[] };
        Returns: number;
      };
      card_live_status: {
        Args: Record<string, never>;
        Returns: { student_id: string; status: string }[];
      };
      card_my_qr: {
        Args: { p_student_id: string };
        Returns: StudentQr | null;
      };
      card_slip_approve: {
        Args: { p_request_id: string; p_amount: number | null };
        Returns: { ok: true; tx_id: string; balance: number };
      };
      card_slip_reject: {
        Args: { p_request_id: string; p_reason: string };
        Returns: void;
      };
      my_card_students: {
        Args: Record<string, never>;
        Returns: Pick<Student, "id" | "student_code" | "prefix" | "first_name" | "last_name" | "avatar_path" | "updated_at" | "department_id" | "grade_level_id" | "profile_id">[];
      };
      card_portal_summary: {
        Args: { p_student_id: string };
        Returns: CardPortalSummary;
      };
      card_parent_set_limit: {
        Args: { p_student_id: string; p_limit: number | null };
        Returns: void;
      };
      card_parent_set_frozen: {
        Args: { p_student_id: string; p_frozen: boolean };
        Returns: void;
      };
      card_report: {
        Args: { p_from: string; p_to: string };
        Returns: CardReport;
      };
      pos_boot: {
        Args: Record<string, never>;
        Returns: { terminals: PosTerminal[]; products: PosProduct[] };
      };
      pos_my_today: {
        Args: Record<string, never>;
        Returns: PosMyToday;
      };
      pos_student_recent: {
        Args: { p_student_id: string };
        Returns: PosStudentTx[];
      };
      pos_student_topups: {
        Args: { p_student_id: string };
        Returns: PosStudentTx[];
      };
      save_push_subscription: {
        Args: { p_endpoint: string; p_p256dh: string; p_auth: string };
        Returns: void;
      };
      set_line_notifications_enabled: {
        Args: { p_profile_id: string; p_enabled: boolean };
        Returns: void;
      };
    };
    Enums: {
      app_role: Role;
      student_status: StudentStatus;
      subject_type: SubjectType;
      grading_method: GradingMethod;
      development_domain: DevelopmentDomain;
      blood_type: BloodType;
      guardian_relationship: GuardianRelationship;
      term_type: TermType;
      term_status: TermStatus;
      academic_event_type: AcademicEventType;
      behavior_severity: BehaviorSeverity;
      score_item_kind: ScoreItemKind;
      exam_question_type: ExamQuestionType;
      exam_question_difficulty: ExamQuestionDifficulty;
      exam_attempt_status: ExamAttemptStatus;
      exam_approval_status: ExamApprovalStatus;
      exam_attempt_event_type: ExamAttemptEventType;
      practice_attempt_status: PracticeAttemptStatus;
      employee_status: EmployeeStatus;
      contract_type: ContractType;
      document_category: DocumentCategory;
      duty_transfer_status: DutyTransferStatus;
    };
    CompositeTypes: Record<string, never>;
  };
};
