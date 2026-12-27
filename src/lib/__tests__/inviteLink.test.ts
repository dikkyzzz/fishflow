import { describe, expect, it } from "vitest";
import {
  buildDeepLink,
  buildInviteUrl,
  extractInviteCode,
  extractInviteCodeFromArgv,
  isValidInviteCode,
  sanitizeInviteCode,
} from "@/lib/inviteLink";

describe("invite links & fishflow:// deep links", () => {
  it("builds web invite URLs and deep links from a code", () => {
    expect(buildInviteUrl("ab12cd")).toBe("https://realfish.biz.id/join?code=AB12CD");
    expect(buildDeepLink("ab12cd")).toBe("fishflow://join/AB12CD");
    expect(sanitizeInviteCode(" ab-12!cd ")).toBe("AB12CD");
  });

  it("extracts codes from web URLs, deep links, and raw codes", () => {
    expect(extractInviteCode("https://realfish.biz.id/join?code=k7m2qx")).toBe("K7M2QX");
    expect(extractInviteCode("https://www.realfish.biz.id/join/?code=ab12cd&utm=wa")).toBe("AB12CD");
    expect(extractInviteCode("https://realfish.biz.id/join/AB12CD")).toBe("AB12CD");
    expect(extractInviteCode("fishflow://join/AB12CD")).toBe("AB12CD");
    expect(extractInviteCode("fishflow://join/AB12CD/")).toBe("AB12CD");
    expect(extractInviteCode("fishflow://join?code=AB12CD")).toBe("AB12CD");
    expect(extractInviteCode("k7m2qx")).toBe("K7M2QX");
  });

  it("rejects invalid or missing codes", () => {
    expect(extractInviteCode("")).toBeNull();
    expect(extractInviteCode("https://realfish.biz.id/")).toBeNull();
    expect(extractInviteCode("https://realfish.biz.id/join?code=ab")).toBeNull();
    expect(extractInviteCode("fishflow://open")).toBeNull();
    expect(extractInviteCode("ab")).toBeNull();
    expect(isValidInviteCode("A1B2")).toBe(true);
    expect(isValidInviteCode("A1")).toBe(false);
  });

  it("extracts invite codes from OS argv arrays for single-instance launches", () => {
    expect(extractInviteCodeFromArgv(["fishflow.exe", "--flag"])).toBeNull();
    expect(extractInviteCodeFromArgv(["fishflow.exe", "fishflow://join/ZX90QW"])).toBe("ZX90QW");
    expect(extractInviteCodeFromArgv(["fishflow.exe", "https://realfish.biz.id/join?code=ZX90QW"])).toBe("ZX90QW");
    expect(extractInviteCodeFromArgv(["fishflow.exe", "https://evil.example/join?code=ZX90QW"])).toBeNull();
  });
});
