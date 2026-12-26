import { randomUUID } from "node:crypto";

// Daseo delta 187, main's half of the press guard (packages/app/src/desktop/browser/automation/
// press-guard.ts holds the why). One press at a time per app window: ask the window's page whether
// the person leaves room for it, press, tell the page it is over.

export const PRESS_GUARD_EVENT = "paseo:event:browser-press-guard";
export const PRESS_GUARD_ANSWER_CHANNEL = "paseo:browser:press-guard-answer";

/** Why a real press was not made. `unavailable`: the app's page did not answer. */
export type PressRefusal = "typing" | "composing" | "pointer" | "other-page" | "unavailable";
export type PressOutcome = { pressed: true } | { pressed: false; reason: PressRefusal };

const TYPING_QUIET_MS = 1_000;
const ANSWER_TIMEOUT_MS = 500;
const QUIET_POLL_MS = 100;

export interface PressHost {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface PressReport {
  awayMs: number;
  restored: boolean;
}

type Answer = { ok: true; ownPage: boolean } | { ok: false; reason: PressRefusal };

export interface PressRequest {
  host: PressHost;
  browserId: string;
  windowFocused: () => boolean;
  /** Runs once the press is allowed; `ownPage` when the person's keyboard is already in this tab. */
  press: (input: { ownPage: boolean; stillQuiet: () => boolean }) => Promise<boolean>;
  onDone?: (report: PressReport) => void;
}

export class PressGuard {
  private readonly waiting = new Map<
    string,
    { hostId: number; settle: (value: unknown) => void }
  >();
  private readonly queues = new Map<number, Promise<unknown>>();
  private readonly lastKeyAt = new Map<number, number>();

  public constructor(private readonly now: () => number = Date.now) {}

  /** A key the person pressed in a window or in one of its tabs, seen before any page gets it. */
  public notePersonKey(hostId: number): void {
    this.lastKeyAt.set(hostId, this.now());
  }

  public forgetHost(hostId: number): void {
    this.lastKeyAt.delete(hostId);
    this.queues.delete(hostId);
    for (const entry of Array.from(this.waiting.values())) {
      if (entry.hostId === hostId) entry.settle(null);
    }
  }

  /** The app page's reply; one from another window is ignored. */
  public receive(hostId: number, reply: unknown): void {
    if (typeof reply !== "object" || reply === null) return;
    const { token } = reply as { token?: unknown };
    const entry = typeof token === "string" ? this.waiting.get(token) : undefined;
    if (!entry || entry.hostId !== hostId) return;
    entry.settle(reply);
  }

  /** Waits for a moment a press may be made in; false when none came within `timeoutMs`. */
  public async waitForQuiet(
    input: Pick<PressRequest, "host" | "browserId" | "windowFocused">,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      const answer = this.typedRecently(input.host.id)
        ? ({ ok: false, reason: "typing" } as const)
        : await this.ask("check", input);
      if (answer.ok) return true;
      // Those do not pass by waiting a moment.
      if (answer.reason === "other-page" || answer.reason === "unavailable") return false;
      if (this.now() + QUIET_POLL_MS > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, QUIET_POLL_MS));
    }
  }

  public run(request: PressRequest): Promise<PressOutcome> {
    const hostId = request.host.id;
    const previous = this.queues.get(hostId) ?? Promise.resolve();
    const work = previous.then(() => this.runNow(request));
    const tail = work.catch(() => undefined);
    this.queues.set(hostId, tail);
    void tail.finally(() => {
      if (this.queues.get(hostId) === tail) this.queues.delete(hostId);
    });
    return work;
  }

  private async runNow(request: PressRequest): Promise<PressOutcome> {
    const { host } = request;
    if (this.typedRecently(host.id)) return { pressed: false, reason: "typing" };
    const token = randomUUID();
    const answer = await this.ask("begin", request, token);
    if (!answer.ok) {
      // The page may have begun after all, just too late to say so.
      if (answer.reason === "unavailable") this.end(request, token);
      return { pressed: false, reason: answer.reason };
    }
    try {
      const pressed = await request.press({
        ownPage: answer.ownPage,
        // A key that came in while the page was asked.
        stillQuiet: () => !this.typedRecently(host.id),
      });
      return pressed ? { pressed: true } : { pressed: false, reason: "typing" };
    } finally {
      this.end(request, token);
    }
  }

  private typedRecently(hostId: number): boolean {
    return this.now() - (this.lastKeyAt.get(hostId) ?? Number.NEGATIVE_INFINITY) < TYPING_QUIET_MS;
  }

  private async ask(
    kind: "check" | "begin",
    input: Pick<PressRequest, "host" | "browserId" | "windowFocused">,
    token: string = randomUUID(),
  ): Promise<Answer> {
    const reply = await this.request(input.host, {
      kind,
      browserId: input.browserId,
      token,
      windowFocused: input.windowFocused(),
    });
    const answer = (reply as { answer?: Answer } | null)?.answer;
    return answer && typeof answer.ok === "boolean" ? answer : { ok: false, reason: "unavailable" };
  }

  private end(request: PressRequest, token: string): void {
    const payload = { kind: "end", browserId: request.browserId, token, windowFocused: false };
    // Not awaited: the page looks once more 50 ms later, and the agent need not wait for that.
    void this.request(request.host, payload).then((reply) => {
      const ended = (reply as { ended?: PressReport } | null)?.ended;
      if (ended) request.onDone?.(ended);
      return undefined;
    });
  }

  private request(
    host: PressHost,
    payload: { kind: string; browserId: string; token: string; windowFocused: boolean },
  ): Promise<unknown> {
    if (host.isDestroyed()) return Promise.resolve(null);
    const { token } = payload;
    let settle: (value: unknown) => void = () => {};
    const reply = new Promise((resolve) => {
      settle = resolve;
    });
    const timer = setTimeout(settle, ANSWER_TIMEOUT_MS, null);
    this.waiting.set(token, { hostId: host.id, settle });
    host.send(PRESS_GUARD_EVENT, payload);
    return reply.finally(() => {
      clearTimeout(timer);
      this.waiting.delete(token);
    });
  }
}

const pressGuard = new PressGuard();

export function getPressGuard(): PressGuard {
  return pressGuard;
}
