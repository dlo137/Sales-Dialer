import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import {
  forgetAccount,
  getRegisteredPhone,
  hasFinishedWelcome,
  registerPhone,
  subscribeAccount,
} from "@/services/account";

beforeEach(() => {
  getDb().delete(settings).run();
});

describe("phone registration", () => {
  it("asks a new install, and stops asking once a number is saved", () => {
    expect(hasFinishedWelcome()).toBe(false);
    expect(getRegisteredPhone()).toBeNull();
    registerPhone("+14075550100");
    expect(getRegisteredPhone()).toBe("+14075550100");
    expect(hasFinishedWelcome()).toBe(true);
  });

  it("asks again once the account is forgotten: the number is required", () => {
    registerPhone("+14075550100");
    forgetAccount();
    expect(hasFinishedWelcome()).toBe(false);
    expect(getRegisteredPhone()).toBeNull();
  });

  it("replaces a number and tells listeners", () => {
    let calls = 0;
    const stop = subscribeAccount(() => calls++);
    registerPhone("+14075550100");
    registerPhone("+14075550199");
    stop();
    expect(getRegisteredPhone()).toBe("+14075550199");
    expect(calls).toBe(2);
  });
});
