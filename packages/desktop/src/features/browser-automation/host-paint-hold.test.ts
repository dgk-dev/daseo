import { describe, expect, test } from "vitest";
import { HostPaintHolds, type HostPaintTarget } from "./host-paint-hold.js";

class FakeHost implements HostPaintTarget {
  public readonly id = 1;
  public visibility = "hidden";
  public destroyed = false;
  public open = 0;
  public maxOpen = 0;
  public captures = 0;
  public readonly options: Array<{ stayHidden: boolean }> = [];
  public captureMs = 5;
  public failures = 0;
  public readonly mainFrame = { executeJavaScript: async () => this.visibility };

  public isDestroyed(): boolean {
    return this.destroyed;
  }
  public async capturePage(_rect: unknown, options: { stayHidden: boolean }): Promise<unknown> {
    this.captures += 1;
    this.options.push(options);
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error("UnknownVizError");
    }
    this.open += 1;
    this.maxOpen = Math.max(this.maxOpen, this.open);
    await wait(this.captureMs);
    this.open -= 1;
    return {};
  }
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("HostPaintHolds (delta 182)", () => {
  test("leaves a host on screen, or a tab without one, alone", async () => {
    const holds = new HostPaintHolds({ lingerMs: 0 });
    const host = new FakeHost();
    host.visibility = "visible";

    expect(await holds.run(host, async () => "done")).toBe("done");
    expect(await holds.run(null, async () => "done")).toBe("done");
    expect(host.captures).toBe(0);
  });

  test("keeps a hidden host drawing for the whole task, still hidden, then stops", async () => {
    const holds = new HostPaintHolds({ lingerMs: 0 });
    const host = new FakeHost();
    const uncovered: number[] = [];

    await holds.run(host, async () => {
      for (let index = 0; index < 10; index += 1) {
        await wait(4);
        if (host.open === 0) uncovered.push(index);
      }
    });

    expect(uncovered).toEqual([]);
    expect(host.maxOpen).toBe(2);
    expect(host.options.every((options) => options.stayHidden)).toBe(true);
    await wait(20);
    const after = host.captures;
    await wait(20);
    expect(host.captures).toBe(after);
    expect(host.open).toBe(0);
  });

  test("shares the captures between overlapping holds and ends with the last", async () => {
    const holds = new HostPaintHolds({ lingerMs: 0 });
    const host = new FakeHost();

    await Promise.all([
      holds.run(host, () => wait(20)),
      holds.run(host, async () => {
        await wait(50);
        expect(host.open).toBeGreaterThan(0);
      }),
    ]);

    expect(host.maxOpen).toBe(2);
  });

  test("retries a failed capture, and runs the task when the host never draws", async () => {
    const host = new FakeHost();
    host.failures = 3;
    await new HostPaintHolds({ lingerMs: 0 }).run(host, async () => undefined);
    expect(host.maxOpen).toBeGreaterThan(0);

    const stuck = new FakeHost();
    stuck.captureMs = 60_000;
    const startedAt = Date.now();
    expect(await new HostPaintHolds({ lingerMs: 0 }).run(stuck, async () => "ran")).toBe("ran");
    expect(Date.now() - startedAt).toBeLessThan(1_500);
  });

  test("a failing task still ends the hold", async () => {
    const host = new FakeHost();
    await expect(
      new HostPaintHolds({ lingerMs: 0 }).run(host, async () => {
        throw new Error("no picture");
      }),
    ).rejects.toThrow("no picture");
    await wait(20);
    const after = host.captures;
    await wait(20);
    expect(host.captures).toBe(after);
  });

  test("goes on drawing for a moment between two commands", async () => {
    const holds = new HostPaintHolds({ lingerMs: 60 });
    const host = new FakeHost();
    await holds.run(host, async () => undefined);
    await wait(30);
    expect(host.open).toBeGreaterThan(0);
    await holds.run(host, async () => undefined);
    await wait(120);
    expect(host.open).toBe(0);
  });
});
