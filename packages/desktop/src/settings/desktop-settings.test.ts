import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_DESKTOP_SETTINGS,
  type DesktopSettings,
  createDesktopSettingsStore,
} from "./desktop-settings";

async function createTempUserDataDir(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "paseo-desktop-settings-"));
}

function settingsFilePath(userDataPath: string): string {
  return path.join(userDataPath, "desktop-settings.json");
}

describe("desktop-settings", () => {
  const directories = new Set<string>();

  afterEach(async () => {
    await Promise.all(
      [...directories].map(async (directory) => {
        await rm(directory, { recursive: true, force: true });
      }),
    );
    directories.clear();
  });

  it("persists default settings for new users", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: DesktopSettings;
    };

    expect(settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(persisted.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
  });

  it("handles concurrent first-launch reads without racing the settings write", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await Promise.all(Array.from({ length: 20 }, () => store.get()));
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: DesktopSettings;
    };
    const files = await readdir(userDataPath);

    expect(settings).toEqual(Array.from({ length: 20 }, () => DEFAULT_DESKTOP_SETTINGS));
    expect(persisted.settings).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(files).toEqual(["desktop-settings.json"]);
  });

  it("coerces invalid persisted values back to safe defaults", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "nightly",
          daemon: {
            manageBuiltInDaemon: "sometimes",
            keepRunningAfterQuit: false,
          },
        },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();

    expect(settings).toEqual({
      releaseChannel: "stable",
      notifications: { playSound: true },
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
    });
  });

  it("patches nested settings and leaves no temp files behind", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await store.get();
    const next = await store.patch({
      releaseChannel: "beta",
      daemon: { keepRunningAfterQuit: false },
    });
    const files = await readdir(userDataPath);

    expect(next).toEqual({
      releaseChannel: "beta",
      notifications: { playSound: true },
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
    });
    expect(files).toEqual(["desktop-settings.json"]);
  });

  it("defaults notification sounds on for existing settings documents", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: {
            manageBuiltInDaemon: true,
            keepRunningAfterQuit: false,
          },
        },
        migrations: {
          legacyRendererSettingsImported: true,
          daemonStopOnQuitDefaultApplied: true,
        },
      }),
    );

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.notifications.playSound).toBe(true);
  });

  it("keeps an explicit notification sound choice across restarts", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);

    await createDesktopSettingsStore({ userDataPath }).patch({
      notifications: { playSound: false },
    });

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.notifications.playSound).toBe(false);
  });

  it("does not let stale legacy renderer settings override an explicit desktop patch", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    const patched = await store.patch({
      daemon: {
        manageBuiltInDaemon: false,
      },
    });
    const migrated = await store.migrateLegacyRendererSettings({
      manageBuiltInDaemon: true,
      releaseChannel: "beta",
    });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      migrations: { legacyRendererSettingsImported: boolean };
      settings: DesktopSettings;
    };

    expect(patched.daemon.manageBuiltInDaemon).toBe(false);
    expect(migrated.daemon.manageBuiltInDaemon).toBe(false);
    expect(migrated.releaseChannel).toBe("stable");
    expect(persisted.migrations.legacyRendererSettingsImported).toBe(true);
    expect(persisted.settings.daemon.manageBuiltInDaemon).toBe(false);
  });

  it("does not rewrite existing settings while reading them", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const raw = JSON.stringify({
      version: 1,
      settings: {
        releaseChannel: "stable",
        daemon: {
          manageBuiltInDaemon: false,
          keepRunningAfterQuit: true,
        },
      },
      migrations: {
        legacyRendererSettingsImported: false,
      },
    });
    await writeFile(settingsFilePath(userDataPath), raw);
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();
    const persisted = await readFile(settingsFilePath(userDataPath), "utf8");

    expect(settings.daemon.manageBuiltInDaemon).toBe(false);
    expect(persisted).toBe(raw);
  });

  it("resets the pre-existing keep-running default so the daemon stops with the app", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
        },
        migrations: { legacyRendererSettingsImported: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const settings = await store.get();

    expect(settings.daemon.keepRunningAfterQuit).toBe(false);
  });

  it("keeps an explicit keep-running choice across restarts", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: {
          releaseChannel: "stable",
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: true },
        },
        migrations: { legacyRendererSettingsImported: true },
      }),
    );
    await createDesktopSettingsStore({ userDataPath }).patch({
      daemon: { keepRunningAfterQuit: true },
    });

    const settings = await createDesktopSettingsStore({ userDataPath }).get();

    expect(settings.daemon.keepRunningAfterQuit).toBe(true);
  });

  it("migrates desktop-owned values from legacy renderer settings once", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await store.patch({
      daemon: {
        keepRunningAfterQuit: false,
      },
    });

    const migrated = await store.migrateLegacyRendererSettings({
      releaseChannel: "beta",
      manageBuiltInDaemon: false,
      theme: "dark",
    });
    const ignoredSecondMigration = await store.migrateLegacyRendererSettings({
      releaseChannel: "stable",
      manageBuiltInDaemon: true,
    });

    expect(migrated).toEqual({
      releaseChannel: "beta",
      notifications: { playSound: true },
      daemon: {
        manageBuiltInDaemon: false,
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
    });
    expect(ignoredSecondMigration).toEqual(migrated);
  });

  it("keeps keys written by another build across a patch", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        futureDocumentKey: "kept",
        settings: {
          releaseChannel: "beta",
          tray: { enabled: true },
          daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false, futureFlag: 7 },
        },
        migrations: {
          legacyRendererSettingsImported: true,
          daemonStopOnQuitDefaultApplied: true,
          futureMigrationApplied: true,
        },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    const next = await store.patch({ notifications: { playSound: false } });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      futureDocumentKey: string;
      settings: { releaseChannel: string; tray: unknown; daemon: Record<string, unknown> };
      migrations: Record<string, boolean>;
    };

    expect(persisted.settings.tray).toEqual({ enabled: true });
    expect(persisted.settings.daemon.futureFlag).toBe(7);
    expect(persisted.migrations.futureMigrationApplied).toBe(true);
    expect(persisted.futureDocumentKey).toBe("kept");
    expect(persisted.settings.releaseChannel).toBe("beta");
    expect(next).toEqual({
      releaseChannel: "beta",
      notifications: { playSound: false },
      daemon: { manageBuiltInDaemon: true, keepRunningAfterQuit: false },
      browser: {
        suspendIdleTabs: true,
        discardIdleTabsAfterMinutes: 180,
        autoCloseAgentTabs: "on",
        autoCloseAgentTabsAfterHours: 24,
        maxAgentTabsPerWorkspace: 20,
        realClicks: true,
      },
    });
  });

  it("turns idle browser tab suspension off and back to its default on invalid input", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await expect(store.patch({ browser: { suspendIdleTabs: false } })).resolves.toMatchObject({
      browser: { suspendIdleTabs: false },
    });
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({ version: 1, settings: { browser: { suspendIdleTabs: "no" } } }),
    );
    await expect(createDesktopSettingsStore({ userDataPath }).get()).resolves.toMatchObject({
      browser: {
        suspendIdleTabs: true,
        discardIdleTabsAfterMinutes: 180,
        autoCloseAgentTabs: "on",
        autoCloseAgentTabsAfterHours: 24,
        maxAgentTabsPerWorkspace: 20,
        realClicks: true,
      },
    });
  });

  it("sets the idle discard time, accepts 0 as off, and falls back to 180 on invalid input", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await expect(store.get()).resolves.toMatchObject({
      browser: {
        suspendIdleTabs: true,
        discardIdleTabsAfterMinutes: 180,
        autoCloseAgentTabs: "on",
        autoCloseAgentTabsAfterHours: 24,
        maxAgentTabsPerWorkspace: 20,
        realClicks: true,
      },
    });
    await expect(
      store.patch({ browser: { discardIdleTabsAfterMinutes: 0 } }),
    ).resolves.toMatchObject({
      browser: { suspendIdleTabs: true, discardIdleTabsAfterMinutes: 0 },
    });
    // An invalid patch value is ignored, not stored.
    await expect(
      store.patch({ browser: { discardIdleTabsAfterMinutes: -5, suspendIdleTabs: false } }),
    ).resolves.toMatchObject({
      browser: { suspendIdleTabs: false, discardIdleTabsAfterMinutes: 0 },
    });
    for (const invalid of [1.5, -1, "60", null]) {
      await writeFile(
        settingsFilePath(userDataPath),
        JSON.stringify({
          version: 1,
          settings: { browser: { suspendIdleTabs: true, discardIdleTabsAfterMinutes: invalid } },
        }),
      );
      await expect(createDesktopSettingsStore({ userDataPath }).get()).resolves.toMatchObject({
        browser: { suspendIdleTabs: true, discardIdleTabsAfterMinutes: 180 },
      });
    }
  });

  it("ships agent tab auto-close on and accepts only known modes and whole hours", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await expect(store.get()).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "on", autoCloseAgentTabsAfterHours: 24 },
    });
    await expect(
      store.patch({ browser: { autoCloseAgentTabs: "rehearse", autoCloseAgentTabsAfterHours: 6 } }),
    ).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "rehearse", autoCloseAgentTabsAfterHours: 6 },
    });
    await expect(
      store.patch({ browser: { autoCloseAgentTabs: "on", autoCloseAgentTabsAfterHours: 12 } }),
    ).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "on", autoCloseAgentTabsAfterHours: 12 },
    });
    await expect(
      store.patch({ browser: { autoCloseAgentTabs: "always", autoCloseAgentTabsAfterHours: 0 } }),
    ).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "on", autoCloseAgentTabsAfterHours: 12 },
    });
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: { browser: { autoCloseAgentTabs: true, autoCloseAgentTabsAfterHours: 2.5 } },
      }),
    );
    await expect(createDesktopSettingsStore({ userDataPath }).get()).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "on", autoCloseAgentTabsAfterHours: 24 },
    });
  });

  it("moves a stored rehearse to on once, writes it back, and keeps off", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: { browser: { autoCloseAgentTabs: "rehearse", autoCloseAgentTabsAfterHours: 12 } },
        migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
      }),
    );

    const migrated = await createDesktopSettingsStore({ userDataPath }).get();
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: { browser: { autoCloseAgentTabs: string; autoCloseAgentTabsAfterHours: number } };
      migrations: Record<string, boolean>;
    };

    expect(migrated.browser.autoCloseAgentTabs).toBe("on");
    expect(persisted.settings.browser.autoCloseAgentTabs).toBe("on");
    expect(persisted.settings.browser.autoCloseAgentTabsAfterHours).toBe(12);
    expect(persisted.migrations.agentTabAutoCloseOnApplied).toBe(true);

    // A rehearse chosen after the migration ran stays.
    await createDesktopSettingsStore({ userDataPath }).patch({
      browser: { autoCloseAgentTabs: "rehearse" },
    });
    await expect(createDesktopSettingsStore({ userDataPath }).get()).resolves.toMatchObject({
      browser: { autoCloseAgentTabs: "rehearse" },
    });

    const offPath = await createTempUserDataDir();
    directories.add(offPath);
    const offRaw = JSON.stringify({
      version: 1,
      settings: { browser: { autoCloseAgentTabs: "off" } },
      migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
    });
    await writeFile(settingsFilePath(offPath), offRaw);
    await expect(
      createDesktopSettingsStore({ userDataPath: offPath }).get(),
    ).resolves.toMatchObject({ browser: { autoCloseAgentTabs: "off" } });
    expect(await readFile(settingsFilePath(offPath), "utf8")).toBe(offRaw);
  });

  it("caps agent tabs per workspace at 20 by default and accepts only whole numbers from 1", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    const store = createDesktopSettingsStore({ userDataPath });

    await expect(store.get()).resolves.toMatchObject({
      browser: { maxAgentTabsPerWorkspace: 20 },
    });
    await expect(store.patch({ browser: { maxAgentTabsPerWorkspace: 3 } })).resolves.toMatchObject({
      browser: { maxAgentTabsPerWorkspace: 3 },
    });
    await expect(store.patch({ browser: { maxAgentTabsPerWorkspace: 0 } })).resolves.toMatchObject({
      browser: { maxAgentTabsPerWorkspace: 3 },
    });
    await expect(
      store.patch({ browser: { maxAgentTabsPerWorkspace: 2.5 } }),
    ).resolves.toMatchObject({ browser: { maxAgentTabsPerWorkspace: 3 } });
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({ version: 1, settings: { browser: { maxAgentTabsPerWorkspace: -1 } } }),
    );
    await expect(createDesktopSettingsStore({ userDataPath }).get()).resolves.toMatchObject({
      browser: { maxAgentTabsPerWorkspace: 20 },
    });
  });

  it("keeps keys written by another build across the legacy renderer migration", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: { tray: { enabled: true } },
        migrations: { legacyRendererSettingsImported: false, daemonStopOnQuitDefaultApplied: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    await store.migrateLegacyRendererSettings({ releaseChannel: "beta" });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: { releaseChannel: string; tray: unknown };
    };

    expect(persisted.settings.tray).toEqual({ enabled: true });
    expect(persisted.settings.releaseChannel).toBe("beta");
  });

  it("replaces an unusable modelled value on the write path", async () => {
    const userDataPath = await createTempUserDataDir();
    directories.add(userDataPath);
    await writeFile(
      settingsFilePath(userDataPath),
      JSON.stringify({
        version: 1,
        settings: { releaseChannel: "nightly", tray: { enabled: true } },
        migrations: { legacyRendererSettingsImported: true, daemonStopOnQuitDefaultApplied: true },
      }),
    );
    const store = createDesktopSettingsStore({ userDataPath });

    await store.patch({ notifications: { playSound: false } });
    const persisted = JSON.parse(await readFile(settingsFilePath(userDataPath), "utf8")) as {
      settings: { releaseChannel: string; tray: unknown };
    };

    expect(persisted.settings.releaseChannel).toBe("stable");
    expect(persisted.settings.tray).toEqual({ enabled: true });
  });
});
