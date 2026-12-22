import type { AutomationCommandPayload } from "./service.js";

// Daseo delta 176. A tab closed under a running command took its page along: a wait's next look at
// it threw Electron's "Object has been destroyed", and a page script never answered at all.

/** How long a command whose tab is gone may still answer by itself, e.g. the click that closed it. */
const CLOSED_TAB_ANSWER_MS = 1_000;

export interface ClosableTabContents {
  isDestroyed(): boolean;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
}

/** Runs a tab's command; when the tab is destroyed before it succeeded, the answer says so. */
export async function runUntilTabCloses(input: {
  contents: ClosableTabContents;
  requestId: string;
  run: () => Promise<AutomationCommandPayload>;
}): Promise<AutomationCommandPayload> {
  const { contents } = input;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let giveUp: () => void = () => {};
  const closed = new Promise<null>((resolve) => {
    giveUp = () => resolve(null);
  });
  const onDestroyed = () => {
    timer = setTimeout(giveUp, CLOSED_TAB_ANSWER_MS);
  };
  contents.once("destroyed", onDestroyed);
  try {
    const payload = await Promise.race([input.run(), closed]);
    if (payload && (payload.ok || !contents.isDestroyed())) return payload;
  } catch (error) {
    if (!contents.isDestroyed()) throw error;
  } finally {
    clearTimeout(timer);
    contents.removeListener("destroyed", onDestroyed);
  }
  return {
    requestId: input.requestId,
    ok: false,
    error: {
      code: "browser_tab_not_found",
      message: "The tab was closed while this command ran.",
      retryable: false,
    },
  };
}
