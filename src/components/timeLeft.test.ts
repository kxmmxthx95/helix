import { expect, it } from "vitest";
import { timeLeft } from "./PracticeScoreTab";

const now = Date.parse("2026-12-08T00:00:00Z");
const at = (mins: number) => new Date(now + mins * 60_000).toISOString();

it("shows days+hours, hours+minutes or minutes until close; ไม่กำหนด without a close time; หมดเวลา once closed", () => {
  expect(timeLeft({ opens_at: null, closes_at: at(2 * 1440 + 3 * 60) }, now)).toBe("2 วัน 3 ชม.");
  expect(timeLeft({ opens_at: null, closes_at: at(5 * 60 + 10) }, now)).toBe("5 ชม. 10 นาที");
  expect(timeLeft({ opens_at: null, closes_at: at(12) }, now)).toBe("12 นาที");
  expect(timeLeft({ opens_at: null, closes_at: null }, now)).toBe("ไม่กำหนด");
  expect(timeLeft({ opens_at: null, closes_at: at(-1) }, now)).toBe("หมดเวลา");
});
