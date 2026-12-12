import { describe, expect, test } from "vitest";
import type { PushPayload } from "../push/index.js";
import { BrowserHostStallPushNotifier, createMacSecurityPromptProbe } from "./host-stall.js";

describe("createMacSecurityPromptProbe", () => {
  test("asks once per cache window and never off macOS", async () => {
    let clock = 0;
    let runs = 0;
    const probe = createMacSecurityPromptProbe({
      platform: "darwin",
      now: () => clock,
      cacheMs: 3_000,
      isRunning: async () => {
        runs += 1;
        return true;
      },
    });
    expect(await probe()).toBe(true);
    clock = 2_999;
    expect(await probe()).toBe(true);
    expect(runs).toBe(1);
    clock = 3_000;
    await probe();
    expect(runs).toBe(2);

    const linux = createMacSecurityPromptProbe({
      platform: "linux",
      isRunning: async () => {
        throw new Error("must not run");
      },
    });
    expect(await linux()).toBe(false);
  });

  test("a failing check reads as no prompt", async () => {
    const probe = createMacSecurityPromptProbe({
      platform: "darwin",
      isRunning: async () => {
        throw new Error("pgrep missing");
      },
    });
    expect(await probe()).toBe(false);
  });
});

describe("BrowserHostStallPushNotifier", () => {
  function notifier() {
    let clock = 0;
    const sent: PushPayload[] = [];
    const subject = new BrowserHostStallPushNotifier({
      serverId: "srv-1",
      now: () => clock,
      send: async (payload) => {
        sent.push(payload);
      },
    });
    return {
      subject,
      sent,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  test("sends one push per stall episode", () => {
    const { subject, sent, advance } = notifier();
    subject.stalled({ securityPrompt: true });
    advance(60_000);
    subject.stalled({ securityPrompt: true });
    subject.stalled({ securityPrompt: false });
    expect(sent).toEqual([
      {
        title: "Daseo",
        body: "Daseo on the Mac is stuck behind a macOS prompt. Answer the prompt on the Mac.",
        data: { serverId: "srv-1" },
      },
    ]);
  });

  test("a recovery between stalls starts a new episode", () => {
    const { subject, sent, advance } = notifier();
    subject.stalled({ securityPrompt: true });
    advance(1_000);
    subject.answered();
    subject.stalled({ securityPrompt: false });
    expect(sent.map((payload) => payload.body)).toEqual([
      "Daseo on the Mac is stuck behind a macOS prompt. Answer the prompt on the Mac.",
      "The Daseo app on the Mac is not responding, so browser tools are stuck. Check the Mac screen.",
    ]);
  });

  test("a stall that never ends repeats only after 30 minutes", () => {
    const { subject, sent, advance } = notifier();
    subject.stalled({ securityPrompt: true });
    advance(30 * 60_000 - 1);
    subject.stalled({ securityPrompt: true });
    expect(sent).toHaveLength(1);
    advance(1);
    subject.stalled({ securityPrompt: true });
    expect(sent).toHaveLength(2);
  });
});
