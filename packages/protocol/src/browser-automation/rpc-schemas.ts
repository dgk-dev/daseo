import { z } from "zod";

export const BrowserAutomationErrorCodeSchema = z.enum([
  "browser_disabled",
  "browser_no_host",
  "browser_tab_not_found",
  "browser_tab_closed",
  "browser_timeout",
  "screenshot_no_frame",
  "browser_denied",
  "browser_unsupported",
  "browser_stale_ref",
  "browser_unknown_error",
]);

const BROWSER_AUTOMATION_BROWSER_ID_PATTERN =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\d{13,}-[0-9a-f]+)$/i;
const BROWSER_AUTOMATION_BROWSER_ID_MESSAGE =
  "browserId must be a real id returned by browser_new_tab or browser_list_tabs";
const BROWSER_AUTOMATION_WAIT_CONDITION_MESSAGE =
  "browser_wait requires exactly one of text, url, selector, script, load, or download";
const BROWSER_AUTOMATION_FIND_QUERY_MESSAGE = "browser_find requires role, name, or both";

export const BROWSER_AUTOMATION_COMMAND_NAMES = [
  "list_tabs",
  "new_tab",
  "snapshot",
  "click",
  "fill",
  "wait",
  "type",
  "keypress",
  "navigate",
  "back",
  "forward",
  "reload",
  "screenshot",
  "upload",
  "select",
  "hover",
  "drag",
  "logs",
  "evaluate",
  "scroll",
  "resize",
  "close_tab",
  "stream_start",
  "stream_stop",
  "stream_input",
  "network",
  "read",
  "find",
  "styles",
  "passkeys",
  "handle_dialog",
  "tab_report",
  "network_export",
  "passkey_use",
  "settle",
  "keep_tab",
] as const;

export const BrowserAutomationCommandNameSchema = z.enum(BROWSER_AUTOMATION_COMMAND_NAMES);

export const BrowserAutomationBrowserIdSchema = z
  .string({ error: () => BROWSER_AUTOMATION_BROWSER_ID_MESSAGE })
  .min(1, BROWSER_AUTOMATION_BROWSER_ID_MESSAGE)
  .regex(BROWSER_AUTOMATION_BROWSER_ID_PATTERN, BROWSER_AUTOMATION_BROWSER_ID_MESSAGE);

const BrowserAutomationTabTargetSchema = z
  .object({
    browserId: BrowserAutomationBrowserIdSchema,
  })
  .strict();

// `@f1e3`: a ref inside a cross-origin iframe (Daseo delta 110).
const BrowserAutomationRefSchema = z.string().regex(/^@(?:f\d+)?e\d+$/);
/**
 * Daseo delta 93: how a confirm or prompt this command raises is answered at once. Without it
 * the dialog is held open for browser_handle_dialog.
 */
const BrowserAutomationDialogPreArmFields = {
  dialog: z.enum(["accept", "dismiss"]).optional(),
  /** Text a prompt answered with `dialog: "accept"` returns; the prompt's default when absent. */
  promptText: z.string().max(10_000).optional(),
};
/**
 * Daseo delta 104: after the action, wait until the page settles (no request in flight, the DOM
 * unchanged, the document loaded) and return its snapshot as `pageAfter` on the response. Sent
 * only to a host that advertises `settle`; an older host's strict args reject it.
 */
const BrowserAutomationSnapshotAfterFields = {
  snapshot: z.boolean().optional(),
};
/**
 * Daseo delta 175: true when the agent itself issued this write, so a snapshot may show the value
 * back. Absent (a credential tool, an older daemon), the field reads `filled=true`. Sent only to a
 * host that advertises `keep_tab`; an older host's strict args reject it.
 */
const BrowserAutomationValueVisibleFields = {
  valueVisible: z.boolean().optional(),
};
/** Daseo delta 175: why a tab stays open after its agent is done, for the user to look at. */
const BrowserAutomationKeepOpenSchema = z.string().min(1).max(200);
/** Delta 104: how long an action with `snapshot` waits for the page to settle. */
export const BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS = 4_000;
/** Delta 104: how long the snapshot after a settle may take before it is given up. */
export const BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS = 5_000;
const BrowserAutomationBase64UrlSchema = z.string().regex(/^[A-Za-z0-9_-]+$/);
const BrowserAutomationMouseButtonSchema = z.enum(["left", "right", "middle"]);
const BrowserAutomationInputModifierSchema = z.enum(["Alt", "Control", "Meta", "Shift"]);
const BrowserAutomationHttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  }, "URL must use http or https");

export const BrowserAutomationListTabsCommandSchema = z.object({
  command: z.literal("list_tabs"),
  args: z.object({}).strict().default({}),
});

export const BrowserAutomationNewTabCommandSchema = z.object({
  command: z.literal("new_tab"),
  args: z
    .object({
      url: BrowserAutomationHttpUrlSchema.optional(),
      /** Delta 175: sent only to a host that advertises `keep_tab`. */
      keepOpen: BrowserAutomationKeepOpenSchema.optional(),
    })
    .strict()
    .default({}),
});

export const BrowserAutomationSnapshotCommandSchema = z.object({
  command: z.literal("snapshot"),
  args: BrowserAutomationTabTargetSchema.extend({
    /** Render only this element's subtree (a ref from an earlier snapshot or find). */
    ref: BrowserAutomationRefSchema.optional(),
    /** Keep only elements that carry a ref and the containers that lead to them. */
    interactive: z.boolean().optional(),
  }),
});

export const BrowserAutomationClickCommandSchema = z.object({
  command: z.literal("click"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    button: BrowserAutomationMouseButtonSchema.default("left"),
    doubleClick: z.boolean().default(false),
    modifiers: z.array(BrowserAutomationInputModifierSchema).default([]),
    ...BrowserAutomationDialogPreArmFields,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationFillCommandSchema = z.object({
  command: z.literal("fill"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    value: z.string(),
    ...BrowserAutomationValueVisibleFields,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

/** `load` waits for the load event; `networkidle` for no requests in flight for 500 ms. */
export const BrowserAutomationWaitLoadStateSchema = z.enum(["load", "networkidle"]);

export const BrowserAutomationWaitCommandSchema = z.object({
  command: z.literal("wait"),
  args: BrowserAutomationTabTargetSchema.extend({
    text: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    /** CSS selector that must match an element (existence only, not visibility). */
    selector: z.string().min(1).optional(),
    /** JavaScript expression (or function) polled until it returns a truthy value. */
    script: z.string().min(1).optional(),
    load: BrowserAutomationWaitLoadStateSchema.optional(),
    /** Daseo delta 92: the tab's pending or next download, until it finishes. */
    download: z.boolean().optional(),
    timeoutMs: z.number().int().positive().max(30_000).optional(),
  }).refine(
    (args) =>
      [args.text, args.url, args.selector, args.script, args.load, args.download].filter(Boolean)
        .length === 1,
    { message: BROWSER_AUTOMATION_WAIT_CONDITION_MESSAGE },
  ),
});

export const BrowserAutomationTypeCommandSchema = z.object({
  command: z.literal("type"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema.optional(),
    text: z.string(),
    ...BrowserAutomationValueVisibleFields,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationKeypressCommandSchema = z.object({
  command: z.literal("keypress"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema.optional(),
    key: z.string().min(1),
    ...BrowserAutomationDialogPreArmFields,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationNavigateCommandSchema = z.object({
  command: z.literal("navigate"),
  args: BrowserAutomationTabTargetSchema.extend({
    url: BrowserAutomationHttpUrlSchema,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationBackCommandSchema = z.object({
  command: z.literal("back"),
  args: BrowserAutomationTabTargetSchema.extend(BrowserAutomationSnapshotAfterFields),
});

export const BrowserAutomationForwardCommandSchema = z.object({
  command: z.literal("forward"),
  args: BrowserAutomationTabTargetSchema.extend(BrowserAutomationSnapshotAfterFields),
});

export const BrowserAutomationReloadCommandSchema = z.object({
  command: z.literal("reload"),
  args: BrowserAutomationTabTargetSchema.extend(BrowserAutomationSnapshotAfterFields),
});

export const BrowserAutomationScreenshotCommandSchema = z.object({
  command: z.literal("screenshot"),
  args: BrowserAutomationTabTargetSchema.extend({
    fullPage: z.boolean().default(false),
    /** Capture only this element (scrolled into view, clipped to the viewport). */
    ref: BrowserAutomationRefSchema.optional(),
  }),
});

export const BrowserAutomationUploadCommandSchema = z.object({
  command: z.literal("upload"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    filePaths: z.array(z.string().min(1)).min(1),
  }),
});

export const BrowserAutomationSelectCommandSchema = z.object({
  command: z.literal("select"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    value: z.string(),
    ...BrowserAutomationValueVisibleFields,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationHoverCommandSchema = z.object({
  command: z.literal("hover"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationDragCommandSchema = z.object({
  command: z.literal("drag"),
  args: BrowserAutomationTabTargetSchema.extend({
    sourceRef: BrowserAutomationRefSchema,
    targetRef: BrowserAutomationRefSchema,
  }),
});

/** Console severities from least to most severe; a `level` filter keeps that one and above. */
export const BrowserAutomationConsoleLevelSchema = z.enum(["debug", "info", "warning", "error"]);

export const BrowserAutomationLogsCommandSchema = z.object({
  command: z.literal("logs"),
  args: BrowserAutomationTabTargetSchema.extend({
    maxEntries: z.number().int().positive().max(200).default(50),
    level: BrowserAutomationConsoleLevelSchema.optional(),
  }),
});

export const BrowserAutomationEvaluateCommandSchema = z.object({
  command: z.literal("evaluate"),
  args: BrowserAutomationTabTargetSchema.extend({
    function: z.string().min(1),
    ref: BrowserAutomationRefSchema.optional(),
    ...BrowserAutomationDialogPreArmFields,
  }),
});

/** Daseo delta 93: answers the confirm or prompt held open on the tab. */
export const BrowserAutomationHandleDialogCommandSchema = z.object({
  command: z.literal("handle_dialog"),
  args: BrowserAutomationTabTargetSchema.extend({
    accept: z.boolean(),
    promptText: z.string().max(10_000).optional(),
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

/**
 * Daseo delta 97: every resident browser tab on the host with its memory state. Read-only: it
 * wakes no tab and marks none used.
 */
export const BrowserAutomationTabReportCommandSchema = z.object({
  command: z.literal("tab_report"),
  args: z.object({}).strict().default({}),
});

export const BrowserAutomationScrollCommandSchema = z.object({
  command: z.literal("scroll"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema.optional(),
    deltaX: z.number(),
    deltaY: z.number(),
    ...BrowserAutomationSnapshotAfterFields,
  }),
});

export const BrowserAutomationResizeCommandSchema = z.object({
  command: z.literal("resize"),
  args: BrowserAutomationTabTargetSchema.extend({
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    /** Emulate a phone: touch, mobile viewport rules, an Android Chrome user agent. */
    mobile: z.boolean().optional(),
    /** User agent (and its client hints) the tab reports, e.g. an in-app browser's. */
    userAgent: z.string().min(1).max(1024).optional(),
    deviceScaleFactor: z.number().min(0.5).max(4).optional(),
  }),
});

export const BrowserAutomationCloseTabCommandSchema = z.object({
  command: z.literal("close_tab"),
  args: BrowserAutomationTabTargetSchema,
});

export const BrowserAutomationStreamStartCommandSchema = z.object({
  command: z.literal("stream_start"),
  args: BrowserAutomationTabTargetSchema.extend({
    maxWidth: z.number().int().min(120).max(4096).optional(),
    maxHeight: z.number().int().min(120).max(4096).optional(),
    quality: z.number().int().min(10).max(100).optional(),
    minFrameIntervalMs: z.number().int().min(0).max(1_000).optional(),
  }),
});

export const BrowserAutomationStreamStopCommandSchema = z.object({
  command: z.literal("stream_stop"),
  args: BrowserAutomationTabTargetSchema,
});

// Coordinates are CSS pixels in the streamed guest viewport, taken from the
// width/height carried by the latest browser stream frame metadata.
export const BrowserAutomationStreamInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("tap"),
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    button: BrowserAutomationMouseButtonSchema.optional(),
    doubleTap: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("scroll"),
    x: z.number().nonnegative(),
    y: z.number().nonnegative(),
    deltaX: z.number(),
    deltaY: z.number(),
  }),
  z.object({
    kind: z.literal("text"),
    text: z.string().min(1).max(4096),
  }),
  z.object({
    kind: z.literal("key"),
    key: z.enum([
      "Enter",
      "Backspace",
      "Tab",
      "Escape",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Delete",
    ]),
  }),
  z.object({ kind: z.literal("back") }),
  z.object({ kind: z.literal("forward") }),
  z.object({ kind: z.literal("reload") }),
  z.object({
    kind: z.literal("navigate"),
    url: BrowserAutomationHttpUrlSchema,
  }),
]);

export const BrowserAutomationStreamInputCommandSchema = z.object({
  command: z.literal("stream_input"),
  args: BrowserAutomationTabTargetSchema.extend({
    input: BrowserAutomationStreamInputSchema,
  }),
});

export const BrowserAutomationNetworkActionSchema = z.enum(["start", "stop", "list"]);
// CDP resource types grouped for agents: xhr and fetch are the site's own API
// calls, document is a page or frame load, other is everything else.
export const BrowserAutomationNetworkResourceTypeSchema = z.enum([
  "xhr",
  "fetch",
  "document",
  "other",
]);

export const BrowserAutomationNetworkCommandSchema = z.object({
  command: z.literal("network"),
  args: BrowserAutomationTabTargetSchema.extend({
    action: BrowserAutomationNetworkActionSchema,
    urlIncludes: z.string().min(1).optional(),
    method: z.string().min(1).optional(),
    resourceType: BrowserAutomationNetworkResourceTypeSchema.optional(),
    /** Return only requests completed after this cursor (the `cursor` of an earlier list). */
    since: z.number().int().nonnegative().optional(),
    maxEntries: z.number().int().positive().max(200).default(50),
    includeBodies: z.boolean().default(false),
    includeRequestBodies: z.boolean().default(false),
    /**
     * Daseo delta 99: add each entry's response headers, credentials redacted. Sent only to a host
     * that advertises `network_export`; an older host's strict args reject it.
     */
    includeResponseHeaders: z.boolean().optional(),
  }),
});

/**
 * Daseo delta 99: writes the tab's network capture to a sanitized HAR 1.2 file on the desktop
 * host. A separate command (not a `network` action) because the action enum is closed and an
 * older host's parser would reject a new value; the broker gates it on `supportedCommands`.
 */
export const BrowserAutomationNetworkExportCommandSchema = z.object({
  command: z.literal("network_export"),
  args: BrowserAutomationTabTargetSchema.extend({
    /** Absolute path on the desktop host; absent writes ~/Downloads/Daseo/network-<host>-<time>.har. */
    path: z.string().min(1).optional(),
    /** `api` embeds the kept bodies (xhr, fetch, document, eventsource, textual); `none` none. */
    bodies: z.enum(["api", "none"]).default("api"),
    urlIncludes: z.string().min(1).optional(),
    method: z.string().min(1).optional(),
    resourceType: BrowserAutomationNetworkResourceTypeSchema.optional(),
    since: z.number().int().nonnegative().optional(),
    includeWebSocket: z.boolean().default(true),
    overwrite: z.boolean().default(false),
  }),
});

export const BrowserAutomationReadScopeSchema = z.enum(["main", "page"]);
export const BROWSER_AUTOMATION_READ_DEFAULT_MAX_CHARS = 40_000;
export const BROWSER_AUTOMATION_READ_MAX_CHARS = 120_000;

export const BrowserAutomationReadCommandSchema = z.object({
  command: z.literal("read"),
  args: BrowserAutomationTabTargetSchema.extend({
    /** `main` picks the article with Readability and falls back to `page`; ignored with `ref`. */
    scope: BrowserAutomationReadScopeSchema.default("main"),
    ref: BrowserAutomationRefSchema.optional(),
    links: z.boolean().default(true),
    maxChars: z
      .number()
      .int()
      .positive()
      .max(BROWSER_AUTOMATION_READ_MAX_CHARS)
      .default(BROWSER_AUTOMATION_READ_DEFAULT_MAX_CHARS),
  }),
});

export const BrowserAutomationFindCommandSchema = z.object({
  command: z.literal("find"),
  args: BrowserAutomationTabTargetSchema.extend({
    role: z.string().min(1).optional(),
    /** Accessible name: case-insensitive substring, exact with `exact`, or `/regex/flags`. */
    name: z.string().min(1).optional(),
    exact: z.boolean().default(false),
    limit: z.number().int().positive().max(50).default(10),
  }).refine((args) => Boolean(args.role || args.name), {
    message: BROWSER_AUTOMATION_FIND_QUERY_MESSAGE,
  }),
});

export const BrowserAutomationStylesCommandSchema = z.object({
  command: z.literal("styles"),
  args: BrowserAutomationTabTargetSchema.extend({
    ref: BrowserAutomationRefSchema,
    /** Keep declarations of these properties; a shorthand also keeps its longhands. */
    properties: z.array(z.string().min(1)).max(50).optional(),
    maxRules: z.number().int().positive().max(100).default(30),
  }),
});

export const BrowserAutomationPasskeysActionSchema = z.enum(["list", "status", "delete"]);

// Daseo delta 78: the browser's agent-owned software passkeys (list / status / delete).
export const BrowserAutomationPasskeysCommandSchema = z.object({
  command: z.literal("passkeys"),
  args: z
    .object({
      action: BrowserAutomationPasskeysActionSchema.default("list"),
      /** `status` reports on this tab's site; `list` and `delete` need no tab. */
      browserId: BrowserAutomationBrowserIdSchema.optional(),
      /** base64url credential id, as `browser_passkeys list` shows it; required by `delete`. */
      credentialId: z.string().min(1).optional(),
      /** `list` only: keep passkeys whose relying party is this host or a parent of it. */
      rpId: z.string().min(1).optional(),
    })
    .strict(),
});

/**
 * Daseo delta 102: signs in with a stored passkey on a tab whose page waits for one (a passkey
 * request held because nobody clicked, or one waiting for an account choice). A separate command,
 * not a `passkeys` action, because that action enum is closed and an older host's parser would
 * reject a new value; the broker gates it on `supportedCommands`.
 */
export const BrowserAutomationPasskeyUseCommandSchema = z.object({
  command: z.literal("passkey_use"),
  args: BrowserAutomationTabTargetSchema.extend({
    /** Credential id, user name, or display name of the account; needed when several wait. */
    account: z.string().min(1).optional(),
  }),
});

/**
 * Daseo delta 104: waits until the tab's page has settled: not loading, no request in flight for a
 * quiet window, and the DOM unchanged for a quiet window with the document complete. Always
 * answers with `settled` true or false at the deadline; `snapshot` adds the page's snapshot. A
 * separate command (not a `wait` condition) so the broker can gate it on `supportedCommands`.
 */
export const BrowserAutomationSettleCommandSchema = z.object({
  command: z.literal("settle"),
  args: BrowserAutomationTabTargetSchema.extend({
    timeoutMs: z.number().int().positive().max(30_000).optional(),
    snapshot: z.boolean().optional(),
  }),
});

/**
 * Daseo delta 175: marks an open tab to stay after its agent is done, or removes the mark when
 * `keepOpen` is absent. Also the capability a host advertises for `keepOpen` on `new_tab` and
 * `valueVisible` on `fill`, `type`, and `select`.
 */
export const BrowserAutomationKeepTabCommandSchema = z.object({
  command: z.literal("keep_tab"),
  args: BrowserAutomationTabTargetSchema.extend({
    keepOpen: BrowserAutomationKeepOpenSchema.optional(),
  }),
});

export const BrowserAutomationCommandSchema = z.discriminatedUnion("command", [
  BrowserAutomationListTabsCommandSchema,
  BrowserAutomationNewTabCommandSchema,
  BrowserAutomationSnapshotCommandSchema,
  BrowserAutomationClickCommandSchema,
  BrowserAutomationFillCommandSchema,
  BrowserAutomationWaitCommandSchema,
  BrowserAutomationTypeCommandSchema,
  BrowserAutomationKeypressCommandSchema,
  BrowserAutomationNavigateCommandSchema,
  BrowserAutomationBackCommandSchema,
  BrowserAutomationForwardCommandSchema,
  BrowserAutomationReloadCommandSchema,
  BrowserAutomationScreenshotCommandSchema,
  BrowserAutomationUploadCommandSchema,
  BrowserAutomationSelectCommandSchema,
  BrowserAutomationHoverCommandSchema,
  BrowserAutomationDragCommandSchema,
  BrowserAutomationLogsCommandSchema,
  BrowserAutomationEvaluateCommandSchema,
  BrowserAutomationScrollCommandSchema,
  BrowserAutomationResizeCommandSchema,
  BrowserAutomationCloseTabCommandSchema,
  BrowserAutomationStreamStartCommandSchema,
  BrowserAutomationStreamStopCommandSchema,
  BrowserAutomationStreamInputCommandSchema,
  BrowserAutomationNetworkCommandSchema,
  BrowserAutomationReadCommandSchema,
  BrowserAutomationFindCommandSchema,
  BrowserAutomationStylesCommandSchema,
  BrowserAutomationPasskeysCommandSchema,
  BrowserAutomationHandleDialogCommandSchema,
  BrowserAutomationTabReportCommandSchema,
  BrowserAutomationNetworkExportCommandSchema,
  BrowserAutomationPasskeyUseCommandSchema,
  BrowserAutomationSettleCommandSchema,
  BrowserAutomationKeepTabCommandSchema,
]);

export const BrowserAutomationTabInfoSchema = z.object({
  browserId: BrowserAutomationBrowserIdSchema,
  workspaceId: z.string().min(1).optional(),
  kind: z.enum(["tab", "popup"]).optional(),
  rootBrowserId: BrowserAutomationBrowserIdSchema.optional(),
  openerBrowserId: BrowserAutomationBrowserIdSchema.optional(),
  url: z.string(),
  title: z.string(),
  isActive: z.boolean().default(false),
  isLoading: z.boolean().default(false),
  /** How long the tab has been loading, present only while it is. */
  loadingForMs: z.number().int().nonnegative().optional(),
  canGoBack: z.boolean().optional(),
  canGoForward: z.boolean().optional(),
});

export const BrowserAutomationListTabsResultSchema = z.object({
  command: z.literal("list_tabs"),
  tabs: z.array(BrowserAutomationTabInfoSchema),
  /**
   * Daseo delta 98: how many of these tabs the calling agent opened that no person has looked at,
   * sent only when there are more than three.
   */
  unseenOpenedByAgent: z.number().int().positive().optional(),
});

export const BrowserAutomationNewTabResultSchema = z.object({
  command: z.literal("new_tab"),
  browserId: BrowserAutomationBrowserIdSchema,
  workspaceId: z.string().min(1),
  url: z.string().min(1),
});

export const BrowserAutomationSnapshotStatsSchema = z
  .object({
    nodeCount: z.number().int().nonnegative(),
    refCount: z.number().int().nonnegative(),
    textLength: z.number().int().nonnegative(),
    iframeCount: z.number().int().nonnegative().optional(),
    maxDepth: z.number().int().nonnegative().optional(),
  })
  .strict();

export const BrowserAutomationSnapshotResultSchema = z.object({
  command: z.literal("snapshot"),
  browserId: BrowserAutomationBrowserIdSchema,
  workspaceId: z.string().min(1).optional(),
  url: z.string(),
  title: z.string(),
  format: z.literal("aria-yaml"),
  snapshot: z.string(),
  truncated: z.boolean(),
  stats: BrowserAutomationSnapshotStatsSchema,
  /** Daseo delta 92: the page was still loading when this ran, so the DOM may be partial. */
  loading: z.boolean().optional(),
});

/**
 * Daseo delta 100: what a click (or Enter or Space on a ref) caused, as one line: a navigation,
 * popup, tab, download, or page dialog; a dialog or menu that appeared (or is still fading in);
 * state, content, or text that changed near the element; or no change within 500 ms. Absent from
 * older desktops.
 */
const BrowserAutomationInputEffectField = {
  effect: z.string().optional(),
};

export const BrowserAutomationClickResultSchema = z.object({
  command: z.literal("click"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  x: z.number().optional(),
  y: z.number().optional(),
  ...BrowserAutomationInputEffectField,
});

export const BrowserAutomationFillResultSchema = z.object({
  command: z.literal("fill"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  /** Daseo delta 190: what the page made of the text, when it formats it (a phone number). */
  holds: z.string().optional(),
});

/** Daseo delta 92: a file an agent tab downloaded into ~/Downloads/Daseo. */
export const BrowserAutomationDownloadSchema = z.object({
  fileName: z.string(),
  path: z.string(),
  url: z.string().optional(),
  state: z.enum(["progressing", "completed", "cancelled", "interrupted"]),
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative().optional(),
});

export const BrowserAutomationWaitResultSchema = z.object({
  command: z.literal("wait"),
  browserId: BrowserAutomationBrowserIdSchema,
  matched: z.enum(["text", "url", "selector", "script", "load", "networkidle", "download"]),
  download: BrowserAutomationDownloadSchema.optional(),
});

export const BrowserAutomationTypeResultSchema = z.object({
  command: z.literal("type"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema.optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  /** Daseo delta 190: what got the text as key presses, since it takes no text. */
  keysTo: z.string().optional(),
});

export const BrowserAutomationKeypressResultSchema = z.object({
  command: z.literal("keypress"),
  browserId: BrowserAutomationBrowserIdSchema,
  key: z.string().min(1),
  ref: BrowserAutomationRefSchema.optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  ...BrowserAutomationInputEffectField,
});

// The main-frame response that committed the navigation. Absent when no
// cross-document commit was seen (same-document moves, downloads, old hosts).
const BrowserAutomationNavigationStatusFields = {
  httpStatus: z.number().int().optional(),
  httpStatusText: z.string().optional(),
  /**
   * Daseo delta 190: the new page is in, but its document was still waiting when the answer went
   * out; the files it waits for (a style sheet or script that never comes), the first few.
   */
  stillLoading: z.array(z.string()).optional(),
  /** Daseo delta 190: the page did not answer, so its process was ended before it was loaded. */
  restarted: z.boolean().optional(),
};

export const BrowserAutomationNavigateResultSchema = z.object({
  command: z.literal("navigate"),
  browserId: BrowserAutomationBrowserIdSchema,
  /** Where the tab committed (after redirects); the requested URL when no commit was seen. */
  url: z.string().min(1),
  ...BrowserAutomationNavigationStatusFields,
});

export const BrowserAutomationBackResultSchema = z.object({
  command: z.literal("back"),
  browserId: BrowserAutomationBrowserIdSchema,
  url: z.string().optional(),
  ...BrowserAutomationNavigationStatusFields,
});

export const BrowserAutomationForwardResultSchema = z.object({
  command: z.literal("forward"),
  browserId: BrowserAutomationBrowserIdSchema,
  url: z.string().optional(),
  ...BrowserAutomationNavigationStatusFields,
});

export const BrowserAutomationReloadResultSchema = z.object({
  command: z.literal("reload"),
  browserId: BrowserAutomationBrowserIdSchema,
  url: z.string().optional(),
  ...BrowserAutomationNavigationStatusFields,
});

export const BrowserAutomationScreenshotResultSchema = z.object({
  command: z.literal("screenshot"),
  browserId: BrowserAutomationBrowserIdSchema,
  mimeType: z.literal("image/png"),
  dataBase64: z.string().min(1),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  /**
   * Set when the tab is shown in a pane in Responsive mode: its viewport follows that pane, and
   * this is the pane's size in CSS pixels at capture time.
   */
  followsPane: z
    .object({ width: z.number().int().positive(), height: z.number().int().positive() })
    .optional(),
  /**
   * Daseo delta 190: a full page that is taller than the picture, in CSS pixels: too tall for one
   * picture, or it grew while it was captured.
   */
  pageCut: z
    .object({
      pageHeight: z.number().int().positive(),
      shownHeight: z.number().int().positive(),
      reason: z.enum(["too_tall", "grew", "out_of_time"]),
    })
    .optional(),
});

export const BrowserAutomationUploadResultSchema = z.object({
  command: z.literal("upload"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  filePaths: z.array(z.string().min(1)).min(1),
});

export const BrowserAutomationSelectResultSchema = z.object({
  command: z.literal("select"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  /** The chosen option's value. */
  value: z.string(),
  /** Daseo delta 175: the chosen option's label, when the request matched the label. */
  label: z.string().optional(),
  /**
   * Daseo delta 176: the page changed the field after the choice. `label` is what it shows now
   * ("" when nothing is chosen), left out when the caller may not see the field's value.
   */
  changedAfterwards: z.object({ label: z.string().optional() }).optional(),
});

export const BrowserAutomationHoverResultSchema = z.object({
  command: z.literal("hover"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  x: z.number().optional(),
  y: z.number().optional(),
});

export const BrowserAutomationDragResultSchema = z.object({
  command: z.literal("drag"),
  browserId: BrowserAutomationBrowserIdSchema,
  sourceRef: BrowserAutomationRefSchema,
  targetRef: BrowserAutomationRefSchema,
  sourceX: z.number().optional(),
  sourceY: z.number().optional(),
  targetX: z.number().optional(),
  targetY: z.number().optional(),
});

export const BrowserAutomationConsoleLogEntrySchema = z.object({
  level: z.string(),
  message: z.string(),
  source: z.string().optional(),
  line: z.number().int().optional(),
  timestamp: z.number(),
  /** Logged before the tab's latest main-frame navigation, so by an earlier page. */
  previousPage: z.boolean().optional(),
});

export const BrowserAutomationNetworkLogEntrySchema = z.object({
  url: z.string(),
  method: z.string().optional(),
  status: z.number().int().optional(),
  type: z.string().optional(),
  startTime: z.number(),
  duration: z.number(),
  transferSize: z.number().optional(),
});

export const BrowserAutomationLogsResultSchema = z.object({
  command: z.literal("logs"),
  browserId: BrowserAutomationBrowserIdSchema,
  console: z.array(BrowserAutomationConsoleLogEntrySchema),
  network: z.array(BrowserAutomationNetworkLogEntrySchema),
  /** Daseo delta 190: older console messages the tab no longer keeps. */
  droppedConsoleCount: z.number().int().nonnegative().optional(),
});

export const BrowserAutomationEvaluateResultSchema = z.object({
  command: z.literal("evaluate"),
  browserId: BrowserAutomationBrowserIdSchema,
  resultJson: z.string(),
  truncated: z.boolean(),
  /** Daseo delta 92: the page was still loading when this ran, so the DOM may be partial. */
  loading: z.boolean().optional(),
  /** Daseo delta 190: a file chooser or picker the function opened, which was kept closed. */
  note: z.string().optional(),
});

export const BrowserAutomationScrollResultSchema = z.object({
  command: z.literal("scroll"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema.optional(),
  deltaX: z.number(),
  deltaY: z.number(),
  x: z.number().optional(),
  y: z.number().optional(),
});

export const BrowserAutomationResizeResultSchema = z.object({
  command: z.literal("resize"),
  browserId: BrowserAutomationBrowserIdSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Present while device emulation is on. */
  emulation: z
    .object({
      mobile: z.boolean(),
      userAgent: z.string(),
      deviceScaleFactor: z.number(),
    })
    .optional(),
});

export const BrowserAutomationCloseTabResultSchema = z.object({
  command: z.literal("close_tab"),
  browserId: BrowserAutomationBrowserIdSchema,
});

export const BrowserAutomationStreamStartResultSchema = z.object({
  command: z.literal("stream_start"),
  browserId: BrowserAutomationBrowserIdSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

export const BrowserAutomationStreamStopResultSchema = z.object({
  command: z.literal("stream_stop"),
  browserId: BrowserAutomationBrowserIdSchema,
});

// Daseo delta 60: what the page is focused on after a remote input, so the phone can open
// its keyboard when a tap landed on a text field and close it when the tap landed elsewhere.
export const BrowserAutomationStreamFocusSchema = z.object({
  editable: z.boolean(),
  multiline: z.boolean().optional(),
  inputType: z.string().max(64).optional(),
});

export const BrowserAutomationStreamInputResultSchema = z.object({
  command: z.literal("stream_input"),
  browserId: BrowserAutomationBrowserIdSchema,
  focus: BrowserAutomationStreamFocusSchema.optional(),
});

export const BrowserAutomationCapturedRequestSchema = z.object({
  /** Completion order within the tab's capture; `since` pages by it. */
  seq: z.number().int().positive(),
  method: z.string(),
  url: z.string(),
  resourceType: z.string(),
  status: z.number().int().optional(),
  mimeType: z.string().optional(),
  /** Chromium's error text when the request failed or was canceled. */
  failed: z.string().optional(),
  /** Epoch milliseconds when the request was sent. */
  startedAt: z.number(),
  durationMs: z.number().nonnegative().optional(),
  /** Page-set request headers; browser-managed ones are left out and credentials read `<redacted>`. */
  requestHeaders: z.record(z.string(), z.string()),
  requestBody: z.string().optional(),
  requestBodyTruncated: z.boolean().optional(),
  responseBody: z.string().optional(),
  responseBodyTruncated: z.boolean().optional(),
  /** Why a requested response body is missing: binary, evicted, redirect, failed, budget. */
  responseBodyUnavailable: z.string().optional(),
  /** Daseo delta 99: response headers when asked for; credential values read `<redacted>`. */
  responseHeaders: z.record(z.string(), z.string()).optional(),
});

export const BrowserAutomationNetworkResultSchema = z.object({
  command: z.literal("network"),
  browserId: BrowserAutomationBrowserIdSchema,
  action: BrowserAutomationNetworkActionSchema,
  capturing: z.boolean(),
  entries: z.array(BrowserAutomationCapturedRequestSchema).optional(),
  /** The last returned `seq`, to pass as `since` next time. */
  cursor: z.number().int().nonnegative().optional(),
  hasMore: z.boolean().optional(),
  pendingCount: z.number().int().nonnegative().optional(),
  /** Requests dropped because the tab buffer was full. */
  droppedCount: z.number().int().nonnegative().optional(),
  /** Daseo delta 190: start on a tab whose capture was running: the requests it threw away. */
  clearedCount: z.number().int().nonnegative().optional(),
});

const NetworkExportCountSchema = z.number().int().nonnegative();

/** Daseo delta 99: what a network export wrote; the HAR itself stays on the desktop host. */
export const BrowserAutomationNetworkExportResultSchema = z.object({
  command: z.literal("network_export"),
  browserId: BrowserAutomationBrowserIdSchema,
  /** Absolute path on the machine that runs the Daseo desktop app; absent when nothing was written. */
  path: z.string().optional(),
  bytes: NetworkExportCountSchema,
  entries: NetworkExportCountSchema,
  pages: NetworkExportCountSchema,
  /** Requests still in flight at export; they are not in the file. */
  pendingCount: NetworkExportCountSchema,
  /** Completed requests the tab buffer had already dropped. */
  droppedCount: NetworkExportCountSchema,
  /** Requests for data:, blob:, about:, and other non-network URLs, left out of the file. */
  skippedNonNetwork: NetworkExportCountSchema.optional(),
  bodies: z.object({
    embedded: NetworkExportCountSchema,
    truncated: NetworkExportCountSchema,
    unavailable: z.record(z.string(), NetworkExportCountSchema),
  }),
  webSockets: z.object({
    sockets: NetworkExportCountSchema,
    frames: NetworkExportCountSchema,
    framesDropped: NetworkExportCountSchema,
  }),
  /** What the sanitizer replaced, by kind (headers, cookies, parameters, bodyFields, ...). */
  redactions: z.record(z.string(), NetworkExportCountSchema),
  /** Hosts by request count, at most 15. */
  hosts: z.array(z.object({ host: z.string(), requests: NetworkExportCountSchema })),
  window: z
    .object({
      /** Epoch milliseconds of the first and last exported request. */
      firstStartedAt: z.number(),
      lastStartedAt: z.number(),
    })
    .optional(),
});

export const BrowserAutomationReadResultSchema = z.object({
  command: z.literal("read"),
  browserId: BrowserAutomationBrowserIdSchema,
  url: z.string(),
  title: z.string(),
  format: z.literal("markdown"),
  /** What was read: `page` also when `main` found no article. */
  scope: z.enum(["main", "page", "ref"]),
  /** Why a `main` read returned the whole page: a product page, or no article holding the h1. */
  mainFallback: z.enum(["product_page", "no_article"]).optional(),
  /** Structured-data summary (when the page has one) followed by the Markdown body. */
  content: z.string(),
  truncated: z.boolean(),
  stats: z.object({
    /** Length of the full content before `maxChars` cut it. */
    chars: z.number().int().nonnegative(),
    links: z.number().int().nonnegative(),
    structuredDataFound: z.boolean(),
  }),
  /** Daseo delta 92: the page was still loading when this ran, so the DOM may be partial. */
  loading: z.boolean().optional(),
});

export const BrowserAutomationFindMatchSchema = z.object({
  /** Present for actionable matches; the same ref a snapshot shows for the element. */
  ref: BrowserAutomationRefSchema.optional(),
  role: z.string(),
  name: z.string(),
  /** Snapshot notation: `checked=true`, `disabled=true`, `focused=true`, `level=2`. */
  states: z.array(z.string()),
  /** Nearest landmark or dialog around the element, e.g. `navigation "Main menu"`. */
  landmark: z.string().optional(),
  /** Text of a match without a ref when it adds to the name. */
  text: z.string().optional(),
});

export const BrowserAutomationFindResultSchema = z.object({
  command: z.literal("find"),
  browserId: BrowserAutomationBrowserIdSchema,
  matches: z.array(BrowserAutomationFindMatchSchema),
  /** All matches on the page; `matches` holds at most `limit` of them. */
  total: z.number().int().nonnegative(),
});

export const BrowserAutomationStyleDeclarationSchema = z.object({
  name: z.string(),
  value: z.string(),
  important: z.boolean().optional(),
  /** A higher-precedence declaration of the same property wins over this one. */
  overridden: z.boolean().optional(),
  /** Chromium could not parse the value, so the declaration is ignored. */
  invalid: z.boolean().optional(),
});

export const BrowserAutomationStyleRuleSchema = z.object({
  /** The selector, `element.style` for the style attribute, or `attributes` for presentational hints. */
  selector: z.string(),
  /** Stylesheet URL, or the page URL for an inline <style>; absent for the style attribute. */
  source: z.string().optional(),
  /** 1-based line of the rule in its source. */
  line: z.number().int().positive().optional(),
  /** Enclosing @media, @container, @supports, @layer, and @scope conditions, outermost first. */
  conditions: z.array(z.string()).optional(),
  /** Set for rules matched on an ancestor; only inherited properties are kept from them. */
  inheritedFrom: z.string().optional(),
  declarations: z.array(BrowserAutomationStyleDeclarationSchema),
});

export const BrowserAutomationStylesResultSchema = z.object({
  command: z.literal("styles"),
  browserId: BrowserAutomationBrowserIdSchema,
  ref: BrowserAutomationRefSchema,
  /** The element as tag#id.class. */
  element: z.string(),
  /** Highest cascade precedence first. */
  rules: z.array(BrowserAutomationStyleRuleSchema),
  /** Computed values of the properties the rules set (or of `properties`). */
  computed: z.record(z.string(), z.string()),
  /** Browser-default rules left out. */
  userAgentRules: z.number().int().nonnegative(),
  truncated: z.boolean(),
});

export const BrowserAutomationPasskeyInfoSchema = z.object({
  /** base64url, equal to `PublicKeyCredential.id` on the page. Never the private key. */
  credentialId: BrowserAutomationBase64UrlSchema,
  rpId: z.string(),
  userName: z.string().optional(),
  userDisplayName: z.string().optional(),
  createdAt: z.string(),
  lastUsedAt: z.string().optional(),
  /** Page URL the site registered it from. */
  createdOnUrl: z.string().optional(),
  signCount: z.number().int().nonnegative(),
});

/** Delta 102: an account a waiting passkey request could sign in with; the name is masked. */
export const BrowserAutomationPasskeyRequestAccountSchema = z.object({
  credentialId: BrowserAutomationBase64UrlSchema,
  /** User name with most of it hidden, e.g. `al•••@example.com`. */
  account: z.string(),
});

/** Delta 102: a passkey request the tab's page waits on. */
export const BrowserAutomationPasskeyRequestSchema = z.object({
  rpId: z.string(),
  /**
   * `no_gesture`: started with no click or key (page load); `choose_account`: several accounts;
   * `navigated_after_gesture`: the page navigated after the click, so it waits for confirmation.
   * An open string: a newer host may add reasons.
   */
  reason: z.string(),
  /** ISO time the request started waiting. */
  since: z.string(),
  accounts: z.array(BrowserAutomationPasskeyRequestAccountSchema),
});

export const BrowserAutomationPasskeysResultSchema = z.object({
  command: z.literal("passkeys"),
  action: BrowserAutomationPasskeysActionSchema,
  passkeys: z.array(BrowserAutomationPasskeyInfoSchema),
  /** Present for `status`. */
  tab: z
    .object({
      browserId: BrowserAutomationBrowserIdSchema,
      /** Host of the tab's current page; absent for non-HTTP pages. */
      host: z.string().optional(),
      /** Whether the software authenticator is installed in the tab right now. */
      installed: z.boolean(),
      /** Delta 102: a passkey request the page waits on; `browser_passkeys use` answers it. */
      request: BrowserAutomationPasskeyRequestSchema.optional(),
    })
    .optional(),
  /** Present for `delete`: whether a stored passkey was removed. */
  deleted: z.boolean().optional(),
  storage: z.object({
    path: z.string(),
    /** Private keys are encrypted at rest with the app key (delta 92). */
    encrypted: z.boolean(),
  }),
});

export const BrowserAutomationPasskeyUseResultSchema = z.object({
  command: z.literal("passkey_use"),
  browserId: BrowserAutomationBrowserIdSchema,
  /**
   * `used`: the waiting request was answered with `used`; `choose`: several accounts and none (or
   * an unknown one) named; `none`: the page waits on no passkey request.
   */
  outcome: z.enum(["used", "choose", "none"]),
  used: BrowserAutomationPasskeyRequestAccountSchema.extend({ rpId: z.string() }).optional(),
  request: BrowserAutomationPasskeyRequestSchema.optional(),
  /** `choose` after an `account` that matched none of the waiting request's accounts. */
  unmatchedAccount: z.string().optional(),
});

export const BrowserAutomationDialogEventSchema = z.object({
  type: z.enum(["alert", "confirm", "prompt", "beforeunload"]),
  message: z.string(),
  defaultValue: z.string().optional(),
  action: z.enum(["accepted", "dismissed"]),
  promptText: z.string().optional(),
  timestamp: z.number(),
  /**
   * Daseo delta 93: who or what answered when it was not the policy of the command that saw it,
   * e.g. "unanswered" (held 60 s), "page_left" (the tab navigated away), "person" (answered in
   * the tab's pane), "agent". A plain string so a newer reason never fails an older parser.
   */
  reason: z.string().optional(),
  /** Daseo delta 93: the page that opened it (the frame's URL). */
  url: z.string().optional(),
});

/**
 * Daseo delta 93: a confirm or prompt held open on the tab; the page waits for its answer.
 * `expiresAt` is when it is dismissed if nobody answers (absent while a person holds it).
 */
export const BrowserAutomationOpenDialogSchema = z.object({
  browserId: BrowserAutomationBrowserIdSchema,
  type: z.enum(["alert", "confirm", "prompt"]),
  message: z.string(),
  defaultValue: z.string().optional(),
  url: z.string().optional(),
  openedAt: z.number(),
  expiresAt: z.number().optional(),
});

export const BrowserAutomationHandleDialogResultSchema = z.object({
  command: z.literal("handle_dialog"),
  browserId: BrowserAutomationBrowserIdSchema,
  answered: BrowserAutomationDialogEventSchema,
});

export const BrowserAutomationTabLifecycleStateSchema = z.enum([
  "active",
  "throttled",
  "frozen",
  "discarded",
]);

export const BrowserAutomationTabReportEntrySchema = z.object({
  browserId: BrowserAutomationBrowserIdSchema,
  workspaceId: z.string().min(1).optional(),
  kind: z.enum(["tab", "popup"]).optional(),
  url: z.string(),
  title: z.string(),
  state: BrowserAutomationTabLifecycleStateSchema,
  /** A pane, command, capture, or phone stream holds it awake. */
  held: z.boolean(),
  /** Whole minutes since a person or agent last used it. */
  idleMinutes: z.number().int().nonnegative(),
  rendererPid: z.number().int().positive().optional(),
  /** macOS memory footprint of the renderer process (Activity Monitor "Memory"). */
  footprintBytes: z.number().int().nonnegative().optional(),
  /**
   * What keeps the page when the tab is due for a discard (edited, downloading, freeze-exempt,
   * shared-renderer, no-pid, destroyed, popup); absent when nothing does. Open string so a newer
   * host can name a new reason.
   */
  discardBlockedBy: z.string().min(1).optional(),
});

export const BrowserAutomationTabReportResultSchema = z.object({
  command: z.literal("tab_report"),
  tabs: z.array(BrowserAutomationTabReportEntrySchema),
  /** Minutes unused after which a frozen tab is discarded without memory pressure; 0 is off. */
  discardIdleAfterMinutes: z.number().nonnegative().optional(),
  /** macOS memory pressure level: 1 normal, 2 warning, 4 critical. */
  pressureLevel: z.number().int().optional(),
});

/**
 * Daseo delta 104: whether the page settled, and the snapshot when one was asked for. Also the
 * `pageAfter` of an action sent with `snapshot`.
 */
export const BrowserAutomationSettleResultSchema = z.object({
  command: z.literal("settle"),
  browserId: BrowserAutomationBrowserIdSchema,
  settled: z.boolean(),
  elapsedMs: z.number().int().nonnegative(),
  /** What was still going on at the deadline (absent when settled). */
  loading: z.boolean().optional(),
  /** When settled: requests open so long (a long poll) that they were not waited for. */
  inflightRequests: z.number().int().nonnegative().optional(),
  /** How long before the deadline the DOM last changed. */
  domChangedMsAgo: z.number().int().nonnegative().optional(),
  /** False when the tab's requests could not be watched (no debugger), so only the DOM counted. */
  networkWatched: z.boolean().optional(),
  /** Daseo delta 190: the files a document that is still loading waits for, the first few. */
  stillLoading: z.array(z.string()).optional(),
  snapshot: BrowserAutomationSnapshotResultSchema.optional(),
  /** Why the asked-for snapshot is missing. */
  snapshotError: z.string().optional(),
});

/** Daseo delta 175: the tab's keep-open reason after the command; absent when it has none. */
export const BrowserAutomationKeepTabResultSchema = z.object({
  command: z.literal("keep_tab"),
  browserId: BrowserAutomationBrowserIdSchema,
  keepOpen: z.string().optional(),
});

export const BrowserAutomationResultSchema = z.discriminatedUnion("command", [
  BrowserAutomationListTabsResultSchema,
  BrowserAutomationNewTabResultSchema,
  BrowserAutomationSnapshotResultSchema,
  BrowserAutomationClickResultSchema,
  BrowserAutomationFillResultSchema,
  BrowserAutomationWaitResultSchema,
  BrowserAutomationTypeResultSchema,
  BrowserAutomationKeypressResultSchema,
  BrowserAutomationNavigateResultSchema,
  BrowserAutomationBackResultSchema,
  BrowserAutomationForwardResultSchema,
  BrowserAutomationReloadResultSchema,
  BrowserAutomationScreenshotResultSchema,
  BrowserAutomationUploadResultSchema,
  BrowserAutomationSelectResultSchema,
  BrowserAutomationHoverResultSchema,
  BrowserAutomationDragResultSchema,
  BrowserAutomationLogsResultSchema,
  BrowserAutomationEvaluateResultSchema,
  BrowserAutomationScrollResultSchema,
  BrowserAutomationResizeResultSchema,
  BrowserAutomationCloseTabResultSchema,
  BrowserAutomationStreamStartResultSchema,
  BrowserAutomationStreamStopResultSchema,
  BrowserAutomationStreamInputResultSchema,
  BrowserAutomationNetworkResultSchema,
  BrowserAutomationReadResultSchema,
  BrowserAutomationFindResultSchema,
  BrowserAutomationStylesResultSchema,
  BrowserAutomationPasskeysResultSchema,
  BrowserAutomationHandleDialogResultSchema,
  BrowserAutomationTabReportResultSchema,
  BrowserAutomationNetworkExportResultSchema,
  BrowserAutomationPasskeyUseResultSchema,
  BrowserAutomationSettleResultSchema,
  BrowserAutomationKeepTabResultSchema,
]);

export const BrowserAutomationErrorSchema = z.object({
  code: BrowserAutomationErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean().default(false),
  /**
   * Daseo delta 92: the desktop app's main process did not answer a ping, so the failure is
   * the app being blocked, not the page. Set by the desktop renderer; absent everywhere else.
   */
  hostUnresponsive: z.boolean().optional(),
});

/**
 * Daseo delta 92: something that happened in a tab between tool calls (a popup or new tab it
 * opened, a popup that closed, a download), delivered once with the next result for that tab or
 * for the agent that used it.
 */
export const BrowserAutomationTabEventSchema = z.object({
  type: z.enum([
    "popup_opened",
    "tab_opened",
    "tab_closed",
    "download_started",
    "download_finished",
    "download_failed",
  ]),
  browserId: z.string(),
  timestamp: z.number(),
  url: z.string().optional(),
  /** The new popup's or (delta 190) tab's own browserId. */
  popupBrowserId: z.string().optional(),
  download: BrowserAutomationDownloadSchema.optional(),
});

export const BrowserAutomationExecuteRequestSchema = z
  .object({
    type: z.literal("browser.automation.execute.request"),
    requestId: z.string().min(1),
    agentId: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
    command: BrowserAutomationCommandSchema,
  })
  .strict();

export const BrowserAutomationExecuteResponseSchema = z.object({
  type: z.literal("browser.automation.execute.response"),
  payload: z.discriminatedUnion("ok", [
    z.object({
      requestId: z.string().min(1),
      ok: z.literal(true),
      result: BrowserAutomationResultSchema,
      dialogs: z.array(BrowserAutomationDialogEventSchema).optional(),
      events: z.array(BrowserAutomationTabEventSchema).optional(),
      /** Daseo delta 93: a confirm or prompt the page holds open after this command. */
      openDialog: BrowserAutomationOpenDialogSchema.optional(),
      /** Daseo delta 104: the settled page after an action sent with `snapshot`. */
      pageAfter: BrowserAutomationSettleResultSchema.optional(),
    }),
    z.object({
      requestId: z.string().min(1),
      ok: z.literal(false),
      error: BrowserAutomationErrorSchema,
      dialogs: z.array(BrowserAutomationDialogEventSchema).optional(),
      events: z.array(BrowserAutomationTabEventSchema).optional(),
      /** Daseo delta 93: a confirm or prompt the page holds open after this command. */
      openDialog: BrowserAutomationOpenDialogSchema.optional(),
    }),
  ]),
});

export type BrowserAutomationErrorCode = z.infer<typeof BrowserAutomationErrorCodeSchema>;
export type BrowserAutomationCommandName = z.infer<typeof BrowserAutomationCommandNameSchema>;
export type BrowserAutomationCommand = z.infer<typeof BrowserAutomationCommandSchema>;
export type BrowserAutomationResult = z.infer<typeof BrowserAutomationResultSchema>;
export type BrowserAutomationConsoleLevel = z.infer<typeof BrowserAutomationConsoleLevelSchema>;
export type BrowserAutomationConsoleLogEntry = z.infer<
  typeof BrowserAutomationConsoleLogEntrySchema
>;
export type BrowserAutomationNetworkLogEntry = z.infer<
  typeof BrowserAutomationNetworkLogEntrySchema
>;
export type BrowserAutomationDialogEvent = z.infer<typeof BrowserAutomationDialogEventSchema>;
export type BrowserAutomationOpenDialog = z.infer<typeof BrowserAutomationOpenDialogSchema>;
export type BrowserAutomationHandleDialogResult = z.infer<
  typeof BrowserAutomationHandleDialogResultSchema
>;
export type BrowserAutomationExecuteRequest = z.infer<typeof BrowserAutomationExecuteRequestSchema>;
export type BrowserAutomationExecuteResponse = z.infer<
  typeof BrowserAutomationExecuteResponseSchema
>;
export type BrowserAutomationStreamInput = z.infer<typeof BrowserAutomationStreamInputSchema>;
export type BrowserAutomationNetworkCommandArgs = z.infer<
  typeof BrowserAutomationNetworkCommandSchema
>["args"];
export type BrowserAutomationCapturedRequest = z.infer<
  typeof BrowserAutomationCapturedRequestSchema
>;
export type BrowserAutomationNetworkResult = z.infer<typeof BrowserAutomationNetworkResultSchema>;
export type BrowserAutomationNetworkExportCommandArgs = z.infer<
  typeof BrowserAutomationNetworkExportCommandSchema
>["args"];
export type BrowserAutomationNetworkExportResult = z.infer<
  typeof BrowserAutomationNetworkExportResultSchema
>;
export type BrowserAutomationWaitLoadState = z.infer<typeof BrowserAutomationWaitLoadStateSchema>;
export type BrowserAutomationReadCommandArgs = z.infer<
  typeof BrowserAutomationReadCommandSchema
>["args"];
export type BrowserAutomationReadResult = z.infer<typeof BrowserAutomationReadResultSchema>;
export type BrowserAutomationFindCommandArgs = z.infer<
  typeof BrowserAutomationFindCommandSchema
>["args"];
export type BrowserAutomationFindMatch = z.infer<typeof BrowserAutomationFindMatchSchema>;
export type BrowserAutomationFindResult = z.infer<typeof BrowserAutomationFindResultSchema>;
export type BrowserAutomationStylesCommandArgs = z.infer<
  typeof BrowserAutomationStylesCommandSchema
>["args"];
export type BrowserAutomationStyleRule = z.infer<typeof BrowserAutomationStyleRuleSchema>;
export type BrowserAutomationStylesResult = z.infer<typeof BrowserAutomationStylesResultSchema>;
export type BrowserAutomationPasskeysAction = z.infer<typeof BrowserAutomationPasskeysActionSchema>;
export type BrowserAutomationPasskeysCommandArgs = z.infer<
  typeof BrowserAutomationPasskeysCommandSchema
>["args"];
export type BrowserAutomationPasskeyInfo = z.infer<typeof BrowserAutomationPasskeyInfoSchema>;
export type BrowserAutomationPasskeysResult = z.infer<typeof BrowserAutomationPasskeysResultSchema>;
export type BrowserAutomationPasskeyRequest = z.infer<typeof BrowserAutomationPasskeyRequestSchema>;
export type BrowserAutomationPasskeyUseCommandArgs = z.infer<
  typeof BrowserAutomationPasskeyUseCommandSchema
>["args"];
export type BrowserAutomationPasskeyUseResult = z.infer<
  typeof BrowserAutomationPasskeyUseResultSchema
>;
export type BrowserAutomationResizeCommandArgs = z.infer<
  typeof BrowserAutomationResizeCommandSchema
>["args"];
export type BrowserAutomationResizeResult = z.infer<typeof BrowserAutomationResizeResultSchema>;
export type BrowserAutomationDownload = z.infer<typeof BrowserAutomationDownloadSchema>;
export type BrowserAutomationTabEvent = z.infer<typeof BrowserAutomationTabEventSchema>;
export type BrowserAutomationSettleResult = z.infer<typeof BrowserAutomationSettleResultSchema>;
export type BrowserAutomationSnapshotResult = z.infer<typeof BrowserAutomationSnapshotResultSchema>;
export type BrowserAutomationTabReportEntry = z.infer<typeof BrowserAutomationTabReportEntrySchema>;
export type BrowserAutomationTabReportResult = z.infer<
  typeof BrowserAutomationTabReportResultSchema
>;
