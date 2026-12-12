/**
 * Server time as seen by this device. Exam windows and deadlines are server times, and a phone's clock can be minutes off:
 * every worker response carries x-now (ms), read halfway through the round trip.
 */
let offset = 0;

export const serverNow = () => Date.now() + offset;

export function noteServerTime(header: string | null, sent: number, received: number) {
  const t = Number(header);
  if (header && Number.isFinite(t)) offset = t - (sent + received) / 2;
}
