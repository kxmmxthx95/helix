import { describe, expect, it } from "vitest";
import { noteServerTime, serverNow } from "./serverClock";

describe("serverClock", () => {
  it("follows the server's x-now, read halfway through the round trip; ignores a missing or broken header", () => {
    const sent = Date.now();
    noteServerTime(String(sent + 5 * 60_000 + 100), sent, sent + 200); // server 5 minutes ahead, 200 ms round trip
    expect(serverNow() - Date.now()).toBeGreaterThan(5 * 60_000 - 50);
    expect(serverNow() - Date.now()).toBeLessThan(5 * 60_000 + 50);
    noteServerTime(null, 0, 0);
    noteServerTime("nope", 0, 0);
    expect(Math.round((serverNow() - Date.now()) / 1000)).toBe(300);
  });
});
