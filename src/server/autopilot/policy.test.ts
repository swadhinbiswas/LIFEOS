import { describe, expect, it } from "vitest";

import {
  ACTION_POLICIES,
  AUTOPILOT_ACTIONS,
  classifyAction,
  evaluatePolicy,
  isAutopilotAction,
  type PolicySettings,
} from "./policy";

const settings: PolicySettings = {
  allowedRecipients: ["boss@example.test"],
  allowedTemplates: ["intro", "weekly-note"],
  allowedAccounts: ["acct-1"],
  dailySendCap: 2,
  dailyPublishCap: 1,
  undoWindowMinutes: 15,
};

describe("autopilot policy engine (ADR-147)", () => {
  it("classifies every listed action into the three policy tiers explicitly", () => {
    const auto = [
      "data.read",
      "data.sort",
      "data.tag",
      "data.summarize",
      "task.create",
      "task.update",
      "reminder.send",
      "draft.create",
      "job.pipeline_update",
      "calendar.read",
    ];
    const limited = ["email.send", "social.publish"];
    const queue = [
      "payment.create",
      "data.delete",
      "email.send_new_recipient",
      "job.apply",
      "message.legal",
      "message.sensitive",
      "account.change",
      "password.change",
    ];
    expect([...auto, ...limited, ...queue].sort()).toEqual([...AUTOPILOT_ACTIONS].sort());
    for (const action of auto) expect(classifyAction(action).tier).toBe("auto");
    for (const action of limited) expect(classifyAction(action).tier).toBe("limited");
    for (const action of queue) expect(classifyAction(action).tier).toBe("queue");
    for (const action of AUTOPILOT_ACTIONS) expect(ACTION_POLICIES[action].label).toBeTruthy();
  });

  it("runs auto actions freely", () => {
    for (const action of [
      "data.read",
      "data.sort",
      "data.tag",
      "data.summarize",
      "task.create",
      "task.update",
      "reminder.send",
      "draft.create",
    ]) {
      const decision = evaluatePolicy({
        action,
        settings,
        usage: { sendsToday: 0, publishesToday: 0 },
      });
      expect(decision).toMatchObject({
        tier: "auto",
        classification: "auto",
        decision: "allow",
        requiresApproval: false,
      });
    }
  });

  it("always queues payments, deletion, new recipients, job applications, sensitive and account changes", () => {
    for (const action of [
      "payment.create",
      "data.delete",
      "email.send_new_recipient",
      "job.apply",
      "message.legal",
      "message.sensitive",
      "account.change",
      "password.change",
    ]) {
      const decision = evaluatePolicy({
        action,
        settings,
        usage: { sendsToday: 0, publishesToday: 0 },
      });
      expect(decision).toMatchObject({
        tier: "queue",
        classification: "queue",
        decision: "queue",
        requiresApproval: true,
      });
    }
  });

  it("allows an allowlisted template + recipient within the daily send cap", () => {
    const decision = evaluatePolicy({
      action: "email.send",
      templateKey: "intro",
      recipient: "BOSS@example.test",
      settings,
      usage: { sendsToday: 1, publishesToday: 0 },
      providerSupportsUndo: false,
    });
    expect(decision).toMatchObject({
      tier: "limited",
      classification: "limited",
      decision: "allow",
      requiresApproval: false,
    });
    expect(decision.undoWindowMinutes).toBeUndefined();
  });

  it("queues a send when template, recipient, or daily cap fails", () => {
    const base = {
      action: "email.send",
      templateKey: "intro",
      recipient: "boss@example.test",
      settings,
      usage: { sendsToday: 0, publishesToday: 0 },
    };
    expect(evaluatePolicy({ ...base, templateKey: "cold-outreach" })).toMatchObject({
      classification: "queue",
      decision: "queue",
      reason: "template is not allowlisted",
    });
    expect(evaluatePolicy({ ...base, recipient: "stranger@example.test" })).toMatchObject({
      classification: "queue",
      decision: "queue",
      reason: "new recipient is not allowlisted",
    });
    expect(evaluatePolicy({ ...base, usage: { sendsToday: 2, publishesToday: 0 } })).toMatchObject({
      classification: "queue",
      decision: "queue",
      reason: "daily send cap reached",
    });
  });

  it("gates social publishing on allowlisted template + account + daily cap and records undo window", () => {
    const base = {
      action: "social.publish",
      templateKey: "weekly-note",
      accountId: "acct-1",
      settings,
      usage: { sendsToday: 0, publishesToday: 0 },
      providerSupportsUndo: true,
    };
    const allowed = evaluatePolicy(base);
    expect(allowed).toMatchObject({
      tier: "limited",
      classification: "limited",
      decision: "allow",
    });
    expect(allowed.undoWindowMinutes).toBe(15);
    expect(evaluatePolicy({ ...base, templateKey: "unlisted" })).toMatchObject({
      classification: "queue",
      reason: "template is not allowlisted",
    });
    expect(evaluatePolicy({ ...base, accountId: "acct-2" })).toMatchObject({
      classification: "queue",
      reason: "social account is not allowlisted",
    });
    expect(evaluatePolicy({ ...base, usage: { sendsToday: 0, publishesToday: 1 } })).toMatchObject({
      classification: "queue",
      reason: "daily publish cap reached",
    });
  });

  it("fails closed for unknown actions", () => {
    expect(isAutopilotAction("bank.transfer")).toBe(false);
    expect(
      evaluatePolicy({
        action: "bank.transfer",
        settings,
        usage: { sendsToday: 0, publishesToday: 0 },
      }),
    ).toMatchObject({
      tier: "queue",
      classification: "queue",
      decision: "queue",
      requiresApproval: true,
      reason: "unrecognized action fails closed to approval",
    });
  });
});
