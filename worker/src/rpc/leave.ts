import { balance, bangkok, isoDate, ordered, periodAt, rulesAt, type Audience, type Category, type Defaults, type Policy, type RequestDays, type Timing, type Version } from "../../../shared/leave";
import { ApiFailure } from "../api/manifest";
import type { Sql } from "../api/compile";
import { fail, type Ctx, type Rpc } from "./common";

export const source = (audience: Audience) => audience === "staff"
  ? { table: "leave_requests", people: "profiles", owner: "profile_id" }
  : { table: "student_leave_requests", people: "students", owner: "student_id" };

export function policyQueries(audience: Audience, audit = false): Sql[] {
  return [
    { sql: "SELECT version FROM leave_epoch WHERE id=1", params: [] },
    { sql: `SELECT id,code,name,max_days_per_year,requires_attachment_after_days FROM leave_types
            WHERE id NOT IN (SELECT json_extract(value,'$.id') FROM leave_rules WHERE previous IS NULL AND json_extract(value,'$.id') IS NOT NULL)`, params: [] },
    { sql: `SELECT revision,effective,value${audit ? ",previous,saved,actor,(SELECT trim(first_name || ' ' || last_name) FROM profiles WHERE id=actor) AS actor_name" : ""} FROM leave_rules WHERE audience=?`, params: [audience] },
    { sql: "SELECT department_id,academic_year,term_type,start_date,end_date FROM academic_terms WHERE start_date IS NOT NULL AND end_date IS NOT NULL", params: [] },
    { sql: `SELECT e.start_date,e.end_date,e.${audience === "staff" ? "staff_attend" : "students_attend"} AS attend,d.department_id
            FROM academic_events e LEFT JOIN academic_event_departments d ON e.id=d.event_id`, params: [] },
  ];
}

export function policyFrom(audience: Audience, data: Record<string, unknown>[][]): Policy {
  const [epoch, base, edits, terms, events] = data;
  const versions: Version[] = base!.map(row => ({ effective: "0001-01-01", revision: 0,
    value: { ...row, enabled: true, count: "all", overrides: {} } as Category }));
  for (const row of edits!) versions.push({ ...row, value: JSON.parse(String(row.value)),
    previous: row.previous ? JSON.parse(String(row.previous)) : null } as Version);
  return { audience, versions: ordered(versions), terms: terms as Policy["terms"], events: events as Policy["events"], revision: Number(epoch![0]!.version) };
}

function validate(value: unknown): Category | Defaults {
  const invalid = () => fail("ข้อมูลกฎการลาไม่ถูกต้อง");
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  const v = value as Category | Defaults;
  const days = (n: unknown) => n === null || (typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 36500);
  const timing = (t: Partial<Timing>) => {
    if (!t || typeof t !== "object" || Array.isArray(t)) return invalid();
    for (const [k,n] of Object.entries(t)) {
      if (k === "cutoff") {
        if (n !== null && (typeof n !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(n))) invalid();
      } else if (!["min","back","ahead"].includes(k) || !days(n) || (k === "min" && n === null)) invalid();
    }
  };
  if ("id" in v) {
    if (typeof v.id !== "string" || typeof v.name !== "string" || typeof v.code !== "string" ||
        !v.name.trim() || !v.code.trim() || v.name.length > 150 || v.code.length > 60 ||
        !days(v.max_days_per_year) || !days(v.requires_attachment_after_days) || typeof v.enabled !== "boolean" ||
        !["all","weekdays","school"].includes(v.count) || Object.keys(v).length !== 8) return invalid();
    timing(v.overrides);
    return { ...v, name: v.name.trim(), code: v.code.trim() };
  }
  const { cycle, ...rest } = v;
  if (!["calendar","fiscal","academic"].includes(cycle) || Object.keys(rest).length !== 4) return invalid();
  timing(rest);
  return v;
}

function checkRules(p: Policy, effective: string) {
  for (const date of new Set([effective, ...p.versions.filter(v => v.effective > effective).map(v => v.effective)])) {
    const { defaults, types } = rulesAt(p, date);
    const codes = new Set<string>();
    const check = (v: Timing) => {
      if (v.ahead !== null && v.min > v.ahead) fail("วันลาล่วงหน้าขั้นต่ำต้องไม่เกินจำนวนวันสูงสุด");
    };
    check(defaults);
    for (const t of types.values()) {
      if (codes.has(t.code.toLowerCase())) fail("รหัสประเภทการลาซ้ำในกลุ่มนี้");
      codes.add(t.code.toLowerCase());
      check({ ...defaults, ...t.overrides });
    }
  }
}

type PersonRow = RequestDays & { person: string; dept: string | null };
function impact(before: Policy, after: Policy, date: string, rows: PersonRow[]) {
  const people = new Map<string, PersonRow[]>();
  for (const r of rows) {
    const list = people.get(r.person) ?? [];
    list.push(r);
    people.set(r.person, list);
  }
  let affected = 0, changed = 0, over = 0, pending = 0, incomplete = 0;
  const types = rulesAt(after, date).types;
  for (const list of people.values()) {
    const dept = list[0]!.dept;
    const a = periodAt(before, dept, date), b = periodAt(after, dept, date);
    if (!a || !b) { incomplete++; continue; }
    const active = list.filter(r => (r.start_date <= a.end && r.end_date >= a.start) || (r.start_date <= b.end && r.end_date >= b.start));
    if (!active.length) continue;
    affected++;
    pending += active.filter(r => r.status === "pending").length;
    let difference = false, exceeded = false, missing = false;
    for (const t of types.values()) {
      const old = balance(before, dept, t, active, a), next = balance(after, dept, t, active, b);
      if (!old || !next) { missing = true; continue; }
      if (old.remaining !== next.remaining) difference = true;
      if (next.limit !== null && next.approved + next.pending > next.limit) exceeded = true;
    }
    changed += Number(difference);
    over += Number(exceeded);
    incomplete += Number(missing);
  }
  return { affected, changed, over, pending, incomplete };
}

async function manage(c: Ctx) {
  const audience = c.args.audience;
  if (audience !== "staff" && audience !== "student") return fail("เลือกกลุ่มผู้ลา");
  const action = c.args.action ?? "read";
  const admin = action !== "read";
  const org = c.helper("is_org_wide");
  if (admin && !(await c.one<{ ok: number }>(`SELECT ${org.sql} AS ok`, ...org.params))?.ok)
    throw new ApiFailure(403, "42501", "ไม่มีสิทธิ์ตั้งค่าการลา");
  const p = policyFrom(audience, await c.read(policyQueries(audience, admin)));
  if (!admin || action === "history") return p;
  if (action !== "preview" && action !== "save" && action !== "delete") return fail("คำสั่งไม่ถูกต้อง");
  const effective = c.args.effective;
  if (!isoDate(effective) || effective < bangkok().date) return fail("วันเริ่มใช้ต้องไม่ย้อนหลัง");
  const latest = Math.max(0, ...p.versions.map(v => v.revision));
  if (latest !== c.args.latest) return fail("กฎมีการเปลี่ยนแปลง กรุณาปิดแล้วเปิดแบบฟอร์มใหม่");
  const current = rulesAt(p, effective);
  let value: Category | Defaults;
  if (action === "delete") {
    const type = typeof c.args.value === "string" && current.types.get(c.args.value);
    if (!type) return fail("ไม่พบประเภทการลาในกลุ่มและวันที่นี้");
    value = { ...type, enabled: false, deleted: true };
  } else {
    value = validate(c.args.value);
  }
  const create = "id" in value && !value.id;
  const previous = "id" in value ? current.types.get(value.id) : current.defaults;
  if (!create && !previous) return fail("ไม่พบประเภทการลาในกลุ่มและวันที่นี้");
  if (create && "id" in value) value.id = crypto.randomUUID();
  const next = { ...p, versions: ordered([...p.versions, { effective, value, revision: latest + 1 }]) };
  checkRules(next, effective);
  const cycleChange = "cycle" in value && value.cycle !== current.defaults.cycle;
  if (action === "preview") {
    const { owner, table, people } = source(audience);
    const rows = await c.all<PersonRow>(`SELECT r.${owner} AS person, p.department_id AS dept, r.status,r.start_date,r.end_date,r.leave_type_id
      FROM ${table} r JOIN ${people} p ON r.${owner}=p.id WHERE r.status IN ('pending','approved')`);
    return { ...impact(p, next, effective, rows), revision: p.revision };
  }
  if (cycleChange && c.args.preview !== p.revision) return fail("กรุณาตรวจผลกระทบอีกครั้งก่อนบันทึก");
  const stmts: Sql[] = [
    { sql: `SELECT CASE WHEN NOT (${org.sql}) OR (SELECT version FROM leave_epoch) <> ? THEN json('conflict') END`, params: [...org.params,p.revision] },
  ];
  if (create && "id" in value) stmts.push({ sql: "INSERT INTO leave_types(id,code,name) VALUES (?,?,?)", params: [value.id,value.id,value.name] });
  stmts.push({ sql: "INSERT INTO leave_rules(audience,effective,value,previous,actor) VALUES (?,?,?,?,?)",
    params: [audience,effective,JSON.stringify(value),previous ? JSON.stringify(previous) : null,c.who.uid] });
  await c.write(stmts);
  return true;
}
export const leave: Record<string, Rpc> = { leave_policy: manage };
