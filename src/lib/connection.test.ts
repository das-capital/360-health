import { describe, expect, it } from "vitest";
import { canAutoSync } from "./connection";

const PHONE = "Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36";
const COMPUTER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36";
const on = (type: string | undefined, userAgent = PHONE) =>
  canAutoSync({ userAgent, connection: Object.assign(new EventTarget(), { type }) });

describe("canAutoSync", () => {
  it("syncs by itself on Wi-Fi", () => expect(on("wifi")).toBe(true));
  it("does not on mobile data or without a connection", () => {
    expect(on("cellular")).toBe(false);
    expect(on("none")).toBe(false);
  });
  it("does not guess on a phone that won't say", () => {
    expect(on(undefined)).toBe(false);
    expect(on("unknown")).toBe(false);
    expect(canAutoSync({ userAgent: PHONE })).toBe(false);
  });
  it("syncs on a computer, which never says", () => expect(on(undefined, COMPUTER)).toBe(true));
});
