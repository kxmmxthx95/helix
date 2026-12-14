/** Christmas skin on the student home: 1 Dec – 5 Jan, Bangkok date. `?xmas=1` / `?xmas=0` forces it on/off (preview/testing). */
export function isXmasSeason(now: Date = new Date(), search: string = ""): boolean {
  const force = new URLSearchParams(search).get("xmas");
  if (force === "1") return true;
  if (force === "0") return false;
  const parts = new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: "Asia/Bangkok" }).formatToParts(now);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  return month === 12 || (month === 1 && day <= 5);
}

/** Default cover for students who never picked one (same radial-gradient format as BANNER_PRESETS). */
export const XMAS_COVER = ["#9b1c2c", "#c8323f", "#14532d", "#1f7a45", "#e9c46a"];
