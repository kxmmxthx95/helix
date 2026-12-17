// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";
import { handleWrite } from "../api/write";
import { assess, initial, rulesAt, type Policy, type Category } from "../../../shared/leave";

let db: ReturnType<typeof schemaDb>;
const env = () => ({ DB: db.d1, SUPABASE_URL: "test", SUPABASE_ANON_KEY: "test" });
function req(user: string, body: unknown) {
  return new Request("https://test.local/", { method: "POST", headers: { authorization: "Bearer " + user }, body: JSON.stringify(body) });
}
const effective = "2098-01-01";
async function rpc(args: object, user = "boss") {
  return (await handleRpc(req(user, { audience: "student", effective, latest: 0, ...args }), env(), "leave_policy")).data;
}
const read = async (audience = "student") => await rpc({ audience }) as Policy;
const type: Category = { id: "t", name: "ลา", code: "L", max_days_per_year: 5, requires_attachment_after_days: null, count: "all", enabled: true, overrides: {} };
const insert = (start: string, end = start, extra = {}, user = "kid") => handleWrite(req(user, {
  table: "student_leave_requests", op: "insert",
  values: { student_id: "s", submitted_by: user, leave_type_id: "t", reason: "test", start_date: start, end_date: end, ...extra },
}), env());

beforeEach(() => {
  vi.stubGlobal("fetch", async (_: unknown, init: RequestInit) => Response.json({ id: (init.headers as Record<string,string>).authorization!.slice(7) }));
  db = schemaDb({ rules: true });
  db.raw.exec(`
    INSERT INTO departments(id,code,name) VALUES ('d','SEC','d');
    INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('boss','B','L',NULL), ('kid','K','L','d');
    INSERT INTO profile_roles(profile_id,role) VALUES ('boss','director'), ('kid','student');
    INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s','1','K','L','d','kid');
    INSERT INTO leave_types(id,code,name,max_days_per_year) VALUES ('t','L','ลา',5);
  `);
});
afterEach(() => vi.unstubAllGlobals());

it("isolates both copies, preserves the baseline and restricts settings and audit data", async () => {
  await expect(rpc({ action: "save", value: type }, "kid")).rejects.toMatchObject({ status: 403 });
  await expect(rpc({ action: "history" }, "kid")).rejects.toMatchObject({ status: 403 });
  await rpc({ action: "save", value: { ...type, name: "เปลี่ยน", enabled: false } });
  expect(rulesAt(await read("staff"), effective).types.get("t")).toEqual(type);
  const p = await read();
  expect(rulesAt(p,"2097-12-31").types.get("t")).toEqual(type);
  expect(rulesAt(p,effective).types.get("t")?.enabled).toBe(false);
  expect(p.versions[1]?.actor).toBeUndefined();
  expect((await rpc({ action:"history" }) as Policy).versions[1]).toMatchObject({ actor: "boss", previous: type });
  await expect(insert(effective)).rejects.toThrow(/ไม่เปิด/);
  await expect(rpc({ action:"save", value:type })).rejects.toThrow(/กฎมีการเปลี่ยนแปลง/);
  await rpc({ action: "save", latest: 1, value: { ...type, id: "", code: "ใหม่" } });
  expect(rulesAt(await read(),effective).types.size).toBe(2);
  expect(rulesAt(await read("staff"),effective).types.size).toBe(1);
});

it("requires a fresh cycle preview and calculates the affected balances", async () => {
  await insert("2097-12-01");
  const value = { ...initial("student"), cycle: "fiscal" };
  const preview = async () => await rpc({ action:"preview", value }) as { revision: number };
  const before = await preview();
  expect(before).toMatchObject({ affected:1, changed:1, pending:1 });
  await insert("2098-02-01");
  await expect(rpc({ action:"save", value, preview:before.revision })).rejects.toThrow(/ผลกระทบ/);
  await rpc({ action:"save", value, preview:(await preview()).revision });
  expect(rulesAt(await read(),effective).defaults.cycle).toBe("fiscal");
});

it("enforces inherited rules, exempts authorized teacher dates only, and still checks evidence and overlap", async () => {
  await rpc({ action:"save", value: { ...initial("student"), ahead: 1 } });
  await rpc({ action:"save", latest:1, value: { ...type, requires_attachment_after_days: 0 } });
  await expect(insert(effective)).rejects.toThrow(/ล่วงหน้า/);
  const approved = { approved_by:"boss", status:"approved" };
  await expect(insert(effective,effective,approved,"boss")).rejects.toThrow(/เอกสาร/);
  await insert(effective,effective,{ ...approved, attachment_path:"boss/proof" },"boss");
  await expect(insert(effective,effective,approved,"boss")).rejects.toThrow(/ซ้อน/);
});

it("counts a school Saturday, skips closures, blocks only missing calendars and splits effective dates", async () => {
  const p = await read();
  p.versions.push({ effective:"2098-01-03", revision:1, value:{ ...type, count:"school", max_days_per_year:3 } });
  const run = (dept:string) => assess(p,dept,"t",[],"2098-01-02","2098-01-06");
  expect(run("d").error).toContain("ปฏิทิน");
  p.terms.push({ department_id:"d", academic_year:2641, term_type:"term1", start_date:effective, end_date:"2098-03-10" });
  p.events.push({ department_id:"d", start_date:"2098-01-04", end_date:"2098-01-04", attend:1 },
    { department_id:null, start_date:"2098-01-06", end_date:"2098-01-06", attend:0 });
  expect(run("d").parts).toMatchObject([{ requested:1, after:4 },{ requested:2, after:0 }]);
  expect(run("other").error).toContain("ปฏิทิน");
  expect(assess(p,"other","t",[],effective,effective).error).toBe("");
});

it("uses day boundaries in Bangkok, honors explicit unlimited overrides and keeps the original default", async () => {
  const p = await read();
  const run = (start: string, time = "08:00") => assess(p,"d","t",[],start,start,false,{date:effective,time});
  expect(run(effective,"07:59").error).toBe("");
  expect(run(effective).error).toContain("08:00");
  p.versions.push({ effective, revision:1, value:{ ...initial("student"), back:1, ahead:2 } });
  expect(run("2098-01-04").error).toContain("ล่วงหน้า");
  p.versions.push({ effective, revision:2, value:{ ...type, overrides:{ cutoff:null, ahead:null } } });
  expect(run(effective).error).toBe("");
  expect(run("2098-01-04").error).toBe("");
  p.versions.push({ effective, revision:3, value:{ ...type, overrides:{ min:2, ahead:3 } } });
  expect(run("2098-01-02").error).toContain("อย่างน้อย");
  expect(run("2098-01-03").error).toBe("");
  expect(assess(p,"d","t",[],effective,effective,false,{date:"2098-01-05",time:"07:00"}).error).toContain("ย้อนหลัง");
});

it("counts workdays across a fiscal boundary and preserves already-used days after a cut", async () => {
  const p = await read("staff");
  p.versions.push({ effective, revision:1, value:{...initial("staff"),cycle:"fiscal"} },
    { effective, revision:2, value:{ ...type, count:"weekdays" } });
  const result = assess(p,"d","t",[],"2098-09-28","2098-10-04");
  expect(result.days).toBe(5);
  expect(result.parts.map(r => r.period.year)).toEqual([2098,2099]);
  p.versions.push({ effective:"2098-10-20", revision:3, value:{...type,max_days_per_year:1} });
  const rows = [{ start_date:"2098-10-01", end_date:"2098-10-07", status:"approved", leave_type_id:"t" }];
  expect(assess(p,"d","t",rows,"2098-11-01","2098-11-01").parts[0]).toMatchObject({ approved:5, remaining:0, after:-1 });
});

it("rejects invalid settings and direct writes and does not grant teacher exemptions to a student", async () => {
  await expect(rpc({ action:"save", value:{...type,overrides:{cutoff:"25:00"}} })).rejects.toThrow();
  await expect(rpc({ action:"save", value:{...type,overrides:{cycle:"fiscal"}} })).rejects.toThrow();
  await expect(rpc({ action:"save", value:{...type,id:""} })).rejects.toThrow(/ซ้ำ/);
  await expect(handleWrite(req("boss",{table:"leave_types",op:"delete",filters:[{col:"id",op:"eq",val:"t"}]}),env())).rejects.toMatchObject({status:403});
  await expect(insert(effective,effective,{status:"approved",approved_by:"kid"})).rejects.toMatchObject({status:403});
});

it("applies the configured school calendar from D1 and restores the legacy checks outside the batch", async () => {
  db.raw.exec(`
    INSERT INTO academic_terms(department_id,academic_year,term_type,start_date,end_date)
      VALUES ('d',2641,'term1','2098-01-01','2098-05-01');
    INSERT INTO academic_events(id,name,event_type,start_date,end_date,students_attend)
      VALUES ('sat','ชดเชย','school_event','2098-01-04','2098-01-04',1);
    INSERT INTO academic_event_departments(event_id,department_id) VALUES ('sat','d');
    UPDATE leave_types SET requires_attachment_after_days=1 WHERE id='t';
  `);
  await rpc({action:"save", value:{ ...type, count:"school", max_days_per_year:2 }});
  await insert("2098-01-03","2098-01-05");
  await expect(insert("2098-01-06")).rejects.toThrow(/เกินสิทธิ์/);
  expect(db.raw.prepare("SELECT settings FROM _ctx").get()).toMatchObject({settings:null});
  expect(() => db.raw.exec("INSERT INTO student_leave_requests(student_id,submitted_by,leave_type_id,start_date,end_date,reason) VALUES ('s','kid','t','2098-03-01','2098-03-03','test')")).toThrow(/แนบเอกสาร/);
});

it("auto-approves a homeroom teacher within scope only, without waiving the quota", async () => {
  db.raw.exec(`
    INSERT INTO profiles(id,first_name,last_name,department_id,learning_area_id) VALUES ('teacher','A','B','d','la');
    INSERT INTO profile_roles(profile_id,role) VALUES ('teacher','teacher');
    INSERT INTO grade_levels(id,department_id,code,name) VALUES ('g','d','g','G');
    INSERT INTO classrooms(id,grade_level_id,name) VALUES ('c','g','C');
    UPDATE _ctx SET uid='boss';
    UPDATE students SET grade_level_id='g' WHERE id='s';
    UPDATE _ctx SET uid=NULL;
    INSERT INTO academic_terms(department_id,academic_year,term_type,status) VALUES ('d',2641,'term1','active');
    INSERT INTO student_classroom_enrollments(student_id,classroom_id,academic_year) VALUES ('s','c',2641);
  `);
  const record = (end:string) => insert(effective,end,{ approved_by:"teacher", status:"approved" },"teacher");
  await expect(record(effective)).rejects.toMatchObject({status:403});
  db.raw.exec("INSERT INTO classroom_homeroom_teachers(classroom_id,teacher_id,academic_year) VALUES ('c','teacher',2641)");
  await rpc({action:"save",value:{...initial("student"),ahead:0}});
  await expect(record("2098-01-06")).rejects.toThrow(/เกินสิทธิ์/);
  await record(effective);
  expect(db.raw.prepare("SELECT status,recorded_by FROM attendance_records").get()).toMatchObject({status:"leave",recorded_by:"teacher"});
});

it("deletes a category only in the selected group from its effective date and preserves pending requests", async () => {
  await insert("2098-02-02");
  await rpc({ action:"save", effective:"2098-02-01", value:{ ...type, name:"Scheduled" } });
  const remove = { action:"delete", value:"t", latest:1 };
  await expect(rpc(remove, "kid")).rejects.toMatchObject({ status:403 });
  await expect(rpc({ ...remove, latest:0 })).rejects.toThrow(/เปลี่ยนแปลง/);
  await rpc(remove);
  const p = await read();
  expect(rulesAt(p,"2097-12-31").types.has("t")).toBe(true);
  expect(rulesAt(p,effective).types.has("t")).toBe(false);
  expect(rulesAt(p,"2098-02-02").types.has("t")).toBe(false);
  expect(rulesAt(await read("staff"),effective).types.get("t")).toEqual(type);
  await expect(insert("2098-02-03")).rejects.toThrow(/ไม่เปิด/);
  expect(db.raw.prepare("SELECT status,leave_type_id FROM student_leave_requests").get()).toMatchObject({status:"pending",leave_type_id:"t"});
  const audit = await rpc({ action:"history" }) as Policy;
  expect(audit.versions.find(v => v.revision === 2)).toMatchObject({actor:"boss", previous:type, value:{id:"t", deleted:true}});
  await rpc({action:"save",latest:2,value:{...type,id:""}});
  const replacement = [...rulesAt(await read(),effective).types.values()][0]!;
  expect(replacement.code).toBe(type.code);
  expect(replacement.id).not.toBe("t");
});
