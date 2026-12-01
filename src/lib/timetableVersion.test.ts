import { describe, expect, it } from "vitest";
import { activationLines } from "@/components/TimetableVersionsSheet";
import { computeSlots } from "@/lib/planGrid";
import { inForce, spanOf, versionAt } from "@/lib/timetableVersion";

const v = (id: string, department_id: string, status: "draft" | "active", effective_from: string | null) => ({ id, department_id, status, effective_from });
const versions = [v("base", "d", "active", "0001-01-01"), v("v2", "d", "active", "2026-12-08"), v("v3", "d", "active", "2027-01-10"), v("draft", "d", "draft", null), v("other", "e", "active", "0001-01-01")];

describe("timetable versions", () => {
  it("the version in force is the latest active one that has started; drafts never are", () => {
    expect(versionAt(versions, "d", "2026-12-07")?.id).toBe("base");
    expect(versionAt(versions, "d", "2026-12-08")?.id).toBe("v2");
    expect(versionAt(versions, "d", "2027-01-10")?.id).toBe("v3");
    expect(versionAt(versions, "e", "2030-01-01")?.id).toBe("other");
    expect(versionAt([v("d1", "d", "draft", null)], "d", "2030-01-01")).toBeUndefined();
  });

  it("spans: each version runs until the next one starts", () => {
    expect(spanOf(versions, "base")).toEqual({ valid_from: "0001-01-01", valid_until: "2026-12-08" });
    expect(spanOf(versions, "v3")).toEqual({ valid_from: "2027-01-10", valid_until: null });
    expect(spanOf(versions, "draft")).toBeNull();
  });

  it("rows are kept per department's version in force on the date, or for a pinned version", () => {
    const rows = [{ version_id: "base", n: 1 }, { version_id: "v2", n: 2 }, { version_id: "other", n: 3 }, { version_id: "draft", n: 4 }];
    expect(inForce(rows, versions, "2026-12-01").map((r) => r.n)).toEqual([1, 3]);
    expect(inForce(rows, versions, "2026-12-09").map((r) => r.n)).toEqual([2, 3]);
    expect(inForce(rows, versions, "2026-12-09", "draft").map((r) => r.n)).toEqual([4]);
  });

  it("a slot is a lesson only inside its version's span", () => {
    const monday = { day_of_week: 1, period_no: 1, valid_from: "0001-01-01", valid_until: "2026-12-08" };
    const tuesday = { day_of_week: 2, period_no: 1, valid_from: "2026-12-08", valid_until: null };
    const cells = computeSlots({ start: "2026-12-07", end: "2026-12-15" }, [monday, tuesday], []);
    expect(cells.map((c) => `${c.date}#${c.periodNo}`)).toEqual(["2026-12-07#1", "2026-12-08#1", "2026-12-15#1"]);
  });

  it("the preview lists what to look at first", () => {
    const lines = activationLines({ assignments: 3, moved: 5, dropped_slots: 2, dropped_topics: 2, skipped: 0, covers_cancelled: 1, confirmed_covers_on_removed_slots: 1, teachers: 4 });
    expect(lines[0]).toMatchObject({ warn: true, text: expect.stringContaining("2 รายการ") });
    expect(lines.filter((l) => l.warn)).toHaveLength(2);
    expect(activationLines({ assignments: 0, moved: 0, dropped_slots: 0, dropped_topics: 0, skipped: 0, covers_cancelled: 0, confirmed_covers_on_removed_slots: 0, teachers: 0 }).some((l) => l.warn)).toBe(false);
  });
});
