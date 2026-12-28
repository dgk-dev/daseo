import {
  BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS,
  BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS,
  type BrowserAutomationCommand,
  type BrowserAutomationCommandName,
} from "./rpc-schemas.js";

// Daseo delta 190. How long a browser command may take, in one place. The desktop ends every
// command at its own limit and says why; the daemon's limit is made from it and is always longer,
// so no command is reported as failed while it still runs (a full-page picture had 30 s on the
// desktop and 15 s here: it failed, and the next picture waited for it).

/** A wait without its own timeoutMs. */
export const BROWSER_WAIT_DEFAULT_MS = 5_000;
export const BROWSER_PAGE_FUNCTION_LIMIT_MS = 14_000;
export const BROWSER_VIEWPORT_CAPTURE_LIMIT_MS = 5_000;
export const BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS = 30_000;
/** A new page whose document is still waiting for a file of its own is answered as it is. */
export const BROWSER_NAVIGATION_PAGE_LIMIT_MS = 10_000;
/** A server that sends no page at all in this long. */
export const BROWSER_NAVIGATION_COMMIT_LIMIT_MS = 14_000;

/** Waking the tab, its first frame, and asking whether its page answers. */
const DESKTOP_SETUP_MS = 6_000;
/** In front of the desktop's own clock: creating the tab's page view (5 s), and the way there and back. */
const DAEMON_MARGIN_MS = 6_000;
// Arming the watch before the action, and handing the page over.
const PAGE_AFTER_OVERHEAD_MS = 2_000;

type CommandLimits = {
  [Name in BrowserAutomationCommandName]: number | ((args: CommandArgs<Name>) => number);
};
type CommandArgs<Name extends BrowserAutomationCommandName> = Extract<
  BrowserAutomationCommand,
  { command: Name }
>["args"];

// What the command itself may take. A click waits for its element (5 s), for a free moment and the
// element again (6.5 s), and for the page it opens (5 s).
const COMMAND_LIMITS: CommandLimits = {
  list_tabs: 4_000,
  tab_report: 4_000,
  new_tab: 4_000,
  keep_tab: 4_000,
  close_tab: 4_000,
  passkeys: 4_000,
  passkey_use: 4_000,
  handle_dialog: 4_000,
  resize: 8_000,
  logs: 14_000,
  snapshot: 14_000,
  find: 14_000,
  read: BROWSER_PAGE_FUNCTION_LIMIT_MS + 500,
  styles: 14_000,
  evaluate: BROWSER_PAGE_FUNCTION_LIMIT_MS + 500,
  scroll: 14_000,
  hover: 14_000,
  fill: 14_000,
  select: 14_000,
  type: 14_000,
  keypress: 14_000,
  click: 18_000,
  drag: 18_000,
  upload: 18_000,
  // Up to one restart of a page that does not answer comes before the load.
  navigate: BROWSER_NAVIGATION_COMMIT_LIMIT_MS + 4_000,
  back: BROWSER_NAVIGATION_COMMIT_LIMIT_MS + 4_000,
  forward: BROWSER_NAVIGATION_COMMIT_LIMIT_MS + 4_000,
  reload: BROWSER_NAVIGATION_COMMIT_LIMIT_MS + 4_000,
  // The capture's own limit, and putting the page back.
  screenshot: (args) =>
    (args.fullPage ? BROWSER_FULL_PAGE_CAPTURE_LIMIT_MS : BROWSER_VIEWPORT_CAPTURE_LIMIT_MS) +
    2_000,
  wait: (args) => (args.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS) + 1_000,
  // Arming the watch takes up to 1 s for each of the debugger and the page.
  settle: (args) =>
    (args.timeoutMs ?? BROWSER_WAIT_DEFAULT_MS) +
    PAGE_AFTER_OVERHEAD_MS +
    (args.snapshot ? BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS : 0),
  network: 14_000,
  network_export: 14_000,
  stream_start: 14_000,
  stream_stop: 14_000,
  stream_input: 14_000,
};

/** What the desktop may take for the command, from the moment its main process has it. */
export function browserDesktopTimeLimitMs(command: BrowserAutomationCommand): number {
  const limit = COMMAND_LIMITS[command.command] as number | ((args: unknown) => number);
  const own = typeof limit === "number" ? limit : limit(command.args);
  const withSnapshot =
    command.command !== "settle" && (command.args as { snapshot?: unknown }).snapshot === true;
  return DESKTOP_SETUP_MS + own + (withSnapshot ? PAGE_AFTER_MS : 0);
}

const PAGE_AFTER_MS =
  BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS +
  BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS +
  PAGE_AFTER_OVERHEAD_MS;

/** How long the daemon waits for the desktop's answer. */
export function browserDaemonTimeLimitMs(command: BrowserAutomationCommand): number {
  return browserDesktopTimeLimitMs(command) + DAEMON_MARGIN_MS;
}
