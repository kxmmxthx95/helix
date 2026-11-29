// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";
import { syncHolidays } from "./holidays";

let raw: ReturnType<typeof schemaDb>["raw"];
let d1: D1Database;
const rows = (sql: string) => raw.prepare(sql).all() as Record<string, any>[];
const gcal = (items: object[], ok = true) => (async () => (ok ? Response.json({ items }) : new Response("quota", { status: 403 }))) as unknown as typeof fetch;
const day = (summary: string, start: string, endExclusive: string) => ({ summary, start: { date: start }, end: { date: endExclusive } });
beforeEach(() => { const t = schemaDb(); raw = t.raw; d1 = t.d1; });

describe("sync-holidays", () => {
  it("inserts whole-school holidays in Thai (compensation days too, unknown names stay English), end date inclusive, nobody attends", async () => {
    const r = await syncHolidays(d1, "k", [2026], gcal([
      day("New Year's Day", "2026-01-01", "2026-01-02"), day("Day off for Makha Bucha", "2026-03-03", "2026-03-04"), day("Songkran", "2026-04-13", "2026-04-16"),
      day("Something New", "2026-05-05", "2026-05-06"), { summary: "timed", start: {}, end: {} },
    ]));
    expect(r).toEqual({ upserted: 4, errors: [] });
    expect(rows("SELECT name, start_date, end_date, external_ref, students_attend, staff_attend FROM academic_events ORDER BY start_date")).toEqual([
      { name: "วันขึ้นปีใหม่", start_date: "2026-01-01", end_date: "2026-01-01", external_ref: "gcal:2026-01-01", students_attend: 0, staff_attend: 0 },
      { name: "ชดเชยวันมาฆบูชา", start_date: "2026-03-03", end_date: "2026-03-03", external_ref: "gcal:2026-03-03", students_attend: 0, staff_attend: 0 },
      { name: "วันสงกรานต์", start_date: "2026-04-13", end_date: "2026-04-15", external_ref: "gcal:2026-04-13", students_attend: 0, staff_attend: 0 },
      { name: "Something New", start_date: "2026-05-05", end_date: "2026-05-05", external_ref: "gcal:2026-05-05", students_attend: 0, staff_attend: 0 },
    ]);
  });
  it("a re-run refreshes name and dates but keeps an admin's attend flags, and leaves hand-made events alone", async () => {
    await syncHolidays(d1, "k", [2026], gcal([day("Labor Day", "2026-05-01", "2026-05-02")]));
    raw.prepare("UPDATE academic_events SET students_attend = 1 WHERE external_ref = 'gcal:2026-05-01'").run();
    raw.prepare("INSERT INTO academic_events (name, event_type, start_date, end_date) VALUES ('งานโรงเรียน', 'school_event', '2026-05-01', '2026-05-01')").run();
    const r = await syncHolidays(d1, "k", [2026], gcal([day("Labor Day", "2026-05-01", "2026-05-03")]));
    expect(r.upserted).toBe(1);
    expect(rows("SELECT name, end_date, students_attend FROM academic_events WHERE external_ref IS NOT NULL")).toEqual([{ name: "วันแรงงานแห่งชาติ", end_date: "2026-05-02", students_attend: 1 }]);
    expect(rows("SELECT COUNT(*) AS n FROM academic_events")[0]!.n).toBe(2);
  });
  it("a failing year is reported and does not stop the next one", async () => {
    let n = 0;
    const f = (async () => (++n === 1 ? new Response("quota", { status: 403 }) : Response.json({ items: [day("Chakri Day", "2027-04-06", "2027-04-07")] }))) as unknown as typeof fetch;
    expect(await syncHolidays(d1, "k", [2026, 2027], f)).toEqual({ upserted: 1, errors: ["year 2026: quota"] });
  });
});
