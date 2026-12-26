import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import type { AppReleaseChannel } from "../features/auto-updater.js";

export interface DesktopSettings {
  releaseChannel: AppReleaseChannel;
  notifications: {
    playSound: boolean;
  };
  daemon: {
    manageBuiltInDaemon: boolean;
    keepRunningAfterQuit: boolean;
  };
  browser: {
    /**
     * Daseo delta 33: browser tabs nobody uses are throttled after 2 minutes and frozen after 15,
     * and wake before every command, capture, phone stream, or pane display. False restores the
     * old behavior: every tab runs unthrottled from attach. File-only; no UI.
     */
    suspendIdleTabs: boolean;
    /**
     * Daseo delta 97: minutes a frozen tab may stay unused before its renderer is ended to give
     * the memory back, without memory pressure. It keeps URL, title, and history and reloads when
     * next used. 0 turns it off; memory-pressure discards (delta 43) still run. File-only; no UI.
     */
    discardIdleTabsAfterMinutes: number;
    /**
     * Daseo delta 98: browser tabs an agent opened and no person ever looked at are closed once
     * their agent is archived or has sent no browser command for `autoCloseAgentTabsAfterHours`,
     * into the workspace's recently closed list. `on` (the default since delta 160) closes;
     * `rehearse` only logs `would close`; `off` does neither. File-only; no UI.
     */
    autoCloseAgentTabs: BrowserAutoCloseMode;
    autoCloseAgentTabsAfterHours: number;
    /**
     * Daseo delta 160: how many tabs opened by agents one workspace may hold open at once. An
     * agent's `browser_new_tab` past it is refused with the list of tabs it may close; a person's
     * open never is. Whole number, at least 1. File-only; no UI.
     */
    maxAgentTabsPerWorkspace: number;
    /**
     * Daseo delta 187: agents click, double-click, and drag with real mouse input in every tab,
     * with the keyboard given back at once. False restores page-made clicks in tabs the person is
     * not in. Read at app start. File-only; no UI.
     */
    realClicks: boolean;
  };
}

export type BrowserAutoCloseMode = "off" | "rehearse" | "on";

interface DesktopSettingsPatch {
  releaseChannel?: AppReleaseChannel;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
  browser?: Partial<DesktopSettings["browser"]>;
}

export interface DesktopSettingsStore {
  get(): Promise<DesktopSettings>;
  patch(patch: unknown): Promise<DesktopSettings>;
  migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings>;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  notifications: {
    playSound: true,
  },
  daemon: {
    manageBuiltInDaemon: true,
    keepRunningAfterQuit: false,
  },
  browser: {
    suspendIdleTabs: true,
    discardIdleTabsAfterMinutes: 180,
    autoCloseAgentTabs: "on",
    autoCloseAgentTabsAfterHours: 24,
    maxAgentTabsPerWorkspace: 20,
    realClicks: true,
  },
};

const DESKTOP_SETTINGS_FILENAME = "desktop-settings.json";

const ReleaseChannelSchema = z.enum(["stable", "beta"]);

const NotificationsSchema = z
  .looseObject({
    playSound: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.notifications.playSound),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.notifications }));

const DaemonSchema = z
  .looseObject({
    manageBuiltInDaemon: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon),
    keepRunningAfterQuit: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.daemon }));

const BrowserSchema = z
  .looseObject({
    suspendIdleTabs: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.browser.suspendIdleTabs),
    discardIdleTabsAfterMinutes: z
      .number()
      .int()
      .nonnegative()
      .catch(DEFAULT_DESKTOP_SETTINGS.browser.discardIdleTabsAfterMinutes),
    autoCloseAgentTabs: z
      .enum(["off", "rehearse", "on"])
      .catch(DEFAULT_DESKTOP_SETTINGS.browser.autoCloseAgentTabs),
    autoCloseAgentTabsAfterHours: z
      .number()
      .int()
      .positive()
      .catch(DEFAULT_DESKTOP_SETTINGS.browser.autoCloseAgentTabsAfterHours),
    maxAgentTabsPerWorkspace: z
      .number()
      .int()
      .positive()
      .catch(DEFAULT_DESKTOP_SETTINGS.browser.maxAgentTabsPerWorkspace),
    realClicks: z.boolean().catch(DEFAULT_DESKTOP_SETTINGS.browser.realClicks),
  })
  .catch(() => ({ ...DEFAULT_DESKTOP_SETTINGS.browser }));

const DesktopSettingsSchema = z
  .looseObject({
    releaseChannel: ReleaseChannelSchema.catch(DEFAULT_DESKTOP_SETTINGS.releaseChannel),
    notifications: NotificationsSchema,
    daemon: DaemonSchema,
    browser: BrowserSchema,
  })
  .catch(() => buildDefaultSettings());

const MigrationsSchema = z
  .looseObject({
    legacyRendererSettingsImported: z.boolean().catch(false),
    daemonStopOnQuitDefaultApplied: z.boolean().catch(false),
    agentTabAutoCloseOnApplied: z.boolean().catch(false),
  })
  .catch(() => ({
    legacyRendererSettingsImported: false,
    daemonStopOnQuitDefaultApplied: false,
    agentTabAutoCloseOnApplied: false,
  }));

const PersistedDocumentSchema = z
  .looseObject({
    version: z.literal(1).catch(1),
    settings: DesktopSettingsSchema,
    migrations: MigrationsSchema,
  })
  .catch(() => buildDefaultDocument());

type StoredDesktopSettings = z.output<typeof DesktopSettingsSchema>;
type PersistedDesktopSettingsDocument = z.output<typeof PersistedDocumentSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function coerceReleaseChannel(value: unknown): AppReleaseChannel | null {
  const result = ReleaseChannelSchema.safeParse(value);
  return result.success ? result.data : null;
}

function coerceBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function coerceNonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}

function buildDefaultSettings(): StoredDesktopSettings {
  return {
    releaseChannel: DEFAULT_DESKTOP_SETTINGS.releaseChannel,
    notifications: { ...DEFAULT_DESKTOP_SETTINGS.notifications },
    daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon },
    browser: { ...DEFAULT_DESKTOP_SETTINGS.browser },
  };
}

function buildDefaultDocument(): PersistedDesktopSettingsDocument {
  return {
    version: 1,
    settings: buildDefaultSettings(),
    migrations: {
      legacyRendererSettingsImported: false,
      daemonStopOnQuitDefaultApplied: true,
      agentTabAutoCloseOnApplied: true,
    },
  };
}

function toDesktopSettings(stored: StoredDesktopSettings): DesktopSettings {
  return {
    releaseChannel: stored.releaseChannel,
    notifications: { playSound: stored.notifications.playSound },
    daemon: {
      manageBuiltInDaemon: stored.daemon.manageBuiltInDaemon,
      keepRunningAfterQuit: stored.daemon.keepRunningAfterQuit,
    },
    browser: {
      suspendIdleTabs: stored.browser.suspendIdleTabs,
      discardIdleTabsAfterMinutes: stored.browser.discardIdleTabsAfterMinutes,
      autoCloseAgentTabs: stored.browser.autoCloseAgentTabs,
      autoCloseAgentTabsAfterHours: stored.browser.autoCloseAgentTabsAfterHours,
      maxAgentTabsPerWorkspace: stored.browser.maxAgentTabsPerWorkspace,
      realClicks: stored.browser.realClicks,
    },
  };
}

function coerceBrowserPatch(input: Record<string, unknown>): Partial<DesktopSettings["browser"]> {
  const browserPatch: Partial<DesktopSettings["browser"]> = {};
  const suspendIdleTabs = coerceBoolean(input.suspendIdleTabs);
  if (suspendIdleTabs !== null) {
    browserPatch.suspendIdleTabs = suspendIdleTabs;
  }
  const discardIdleTabsAfterMinutes = coerceNonNegativeInteger(input.discardIdleTabsAfterMinutes);
  if (discardIdleTabsAfterMinutes !== null) {
    browserPatch.discardIdleTabsAfterMinutes = discardIdleTabsAfterMinutes;
  }
  const autoCloseAgentTabs = input.autoCloseAgentTabs;
  if (
    autoCloseAgentTabs === "off" ||
    autoCloseAgentTabs === "rehearse" ||
    autoCloseAgentTabs === "on"
  ) {
    browserPatch.autoCloseAgentTabs = autoCloseAgentTabs;
  }
  const autoCloseAgentTabsAfterHours = coerceNonNegativeInteger(input.autoCloseAgentTabsAfterHours);
  if (autoCloseAgentTabsAfterHours !== null && autoCloseAgentTabsAfterHours > 0) {
    browserPatch.autoCloseAgentTabsAfterHours = autoCloseAgentTabsAfterHours;
  }
  const maxAgentTabsPerWorkspace = coerceNonNegativeInteger(input.maxAgentTabsPerWorkspace);
  if (maxAgentTabsPerWorkspace !== null && maxAgentTabsPerWorkspace > 0) {
    browserPatch.maxAgentTabsPerWorkspace = maxAgentTabsPerWorkspace;
  }
  const realClicks = coerceBoolean(input.realClicks);
  if (realClicks !== null) {
    browserPatch.realClicks = realClicks;
  }
  return browserPatch;
}

function coerceDesktopSettingsPatch(input: unknown): DesktopSettingsPatch {
  if (!isRecord(input)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(input.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  if (isRecord(input.notifications)) {
    const playSound = coerceBoolean(input.notifications.playSound);
    if (playSound !== null) {
      patch.notifications = { playSound };
    }
  }

  if (isRecord(input.daemon)) {
    const daemonPatch: Partial<DesktopSettings["daemon"]> = {};
    const manageBuiltInDaemon = coerceBoolean(input.daemon.manageBuiltInDaemon);
    if (manageBuiltInDaemon !== null) {
      daemonPatch.manageBuiltInDaemon = manageBuiltInDaemon;
    }
    const keepRunningAfterQuit = coerceBoolean(input.daemon.keepRunningAfterQuit);
    if (keepRunningAfterQuit !== null) {
      daemonPatch.keepRunningAfterQuit = keepRunningAfterQuit;
    }
    if (Object.keys(daemonPatch).length > 0) {
      patch.daemon = daemonPatch;
    }
  }

  if (isRecord(input.browser)) {
    const browserPatch = coerceBrowserPatch(input.browser);
    if (Object.keys(browserPatch).length > 0) {
      patch.browser = browserPatch;
    }
  }

  return patch;
}

function pickDesktopSettingsFromLegacyRendererSettings(
  legacySettings: unknown,
): DesktopSettingsPatch {
  if (!isRecord(legacySettings)) {
    return {};
  }

  const patch: DesktopSettingsPatch = {};
  const releaseChannel = coerceReleaseChannel(legacySettings.releaseChannel);
  if (releaseChannel) {
    patch.releaseChannel = releaseChannel;
  }

  const manageBuiltInDaemon = coerceBoolean(legacySettings.manageBuiltInDaemon);
  if (manageBuiltInDaemon !== null) {
    patch.daemon = { manageBuiltInDaemon };
  }

  return patch;
}

function mergeDesktopSettings(
  current: StoredDesktopSettings,
  patch: DesktopSettingsPatch,
): StoredDesktopSettings {
  return {
    ...current,
    releaseChannel: patch.releaseChannel ?? current.releaseChannel,
    notifications: { ...current.notifications, ...patch.notifications },
    daemon: { ...current.daemon, ...patch.daemon },
    browser: { ...current.browser, ...patch.browser },
  };
}

function hasLegacyRendererOwnedPatch(patch: DesktopSettingsPatch): boolean {
  return patch.releaseChannel !== undefined || patch.daemon?.manageBuiltInDaemon !== undefined;
}

interface CoercedDocument {
  document: PersistedDesktopSettingsDocument;
  /** A migration changed a stored value that must reach the file now, not at the next patch. */
  persist: boolean;
}

function coerceDocument(input: unknown): CoercedDocument {
  let document = PersistedDocumentSchema.parse(input);
  let persist = false;
  if (!document.migrations.daemonStopOnQuitDefaultApplied) {
    document = {
      ...document,
      settings: {
        ...document.settings,
        daemon: {
          ...document.settings.daemon,
          keepRunningAfterQuit: DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
        },
      },
      migrations: { ...document.migrations, daemonStopOnQuitDefaultApplied: true },
    };
  }
  // Delta 160: `rehearse` was the default; turning it on was approved on 2026-11-20, but the app
  // wrote its cached `rehearse` back over the edited file the same day. Move a stored `rehearse`
  // to `on` once and write it at once, so the file shows the mode that runs. `off` stays `off`,
  // and a `rehearse` set after this migration ran stays.
  if (!document.migrations.agentTabAutoCloseOnApplied) {
    const wasRehearsing = document.settings.browser.autoCloseAgentTabs === "rehearse";
    document = {
      ...document,
      settings: wasRehearsing
        ? {
            ...document.settings,
            browser: { ...document.settings.browser, autoCloseAgentTabs: "on" },
          }
        : document.settings,
      migrations: { ...document.migrations, agentTabAutoCloseOnApplied: true },
    };
    persist = wasRehearsing;
  }
  return { document, persist };
}

export function createDesktopSettingsStore({
  userDataPath,
}: {
  userDataPath: string;
}): DesktopSettingsStore {
  const filePath = path.join(userDataPath, DESKTOP_SETTINGS_FILENAME);
  let cachedDocument: PersistedDesktopSettingsDocument | null = null;
  let persistQueue: Promise<void> = Promise.resolve();

  async function persistDocument(document: PersistedDesktopSettingsDocument): Promise<void> {
    const write = async () => {
      await mkdir(userDataPath, { recursive: true });
      const tempFilePath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
      await writeFile(tempFilePath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
      await rename(tempFilePath, filePath);
      cachedDocument = document;
    };
    const queued = persistQueue.then(write, write);
    persistQueue = queued.catch(() => undefined);
    await queued;
  }

  async function loadDocument(): Promise<PersistedDesktopSettingsDocument> {
    if (cachedDocument) {
      return cachedDocument;
    }

    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch (error) {
      if (!isNodeError(error) || error.code !== "ENOENT") {
        throw error;
      }
      const document = buildDefaultDocument();
      await persistDocument(document);
      return document;
    }
    const { document, persist } = coerceDocument(JSON.parse(raw));
    cachedDocument = document;
    if (persist) {
      await persistDocument(document);
    }
    return document;
  }

  async function initializeLegacyRendererMigration(): Promise<PersistedDesktopSettingsDocument> {
    try {
      return await loadDocument();
    } catch {
      const document = buildDefaultDocument();
      await persistDocument(document);
      return document;
    }
  }

  return {
    async get(): Promise<DesktopSettings> {
      const document = await loadDocument();
      return toDesktopSettings(document.settings);
    },

    async patch(patch: unknown): Promise<DesktopSettings> {
      const current = await loadDocument();
      const coercedPatch = coerceDesktopSettingsPatch(patch);
      const next = mergeDesktopSettings(current.settings, coercedPatch);
      await persistDocument({
        ...current,
        settings: next,
        migrations: {
          ...current.migrations,
          legacyRendererSettingsImported:
            current.migrations.legacyRendererSettingsImported ||
            hasLegacyRendererOwnedPatch(coercedPatch),
        },
      });
      return toDesktopSettings(next);
    },

    async migrateLegacyRendererSettings(legacySettings: unknown): Promise<DesktopSettings> {
      const current = await initializeLegacyRendererMigration();
      if (current.migrations.legacyRendererSettingsImported) {
        return toDesktopSettings(current.settings);
      }

      const next = mergeDesktopSettings(
        current.settings,
        pickDesktopSettingsFromLegacyRendererSettings(legacySettings),
      );
      await persistDocument({
        ...current,
        settings: next,
        migrations: {
          ...current.migrations,
          legacyRendererSettingsImported: true,
        },
      });
      return toDesktopSettings(next);
    },
  };
}
