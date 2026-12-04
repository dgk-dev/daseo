import { app } from "electron";
import log from "electron-log/main";
import {
  type CliLinkOptions,
  ensureCliAliasLinks,
  installCliLinks,
  isCliInstalled,
} from "./links.js";
import { resolveCliInstallSourcePath } from "./path.js";
import { getBundledCliShimPath, getLocalBinDir } from "./paths.js";
import { ensurePathInShellRc } from "./shell-rc.js";

interface InstallStatus {
  installed: boolean;
}

function resolveCliLinkOptions(): CliLinkOptions {
  return {
    platform: process.platform,
    binDir: getLocalBinDir(),
    sourcePath: resolveCliInstallSourcePath({
      platform: process.platform,
      isPackaged: app.isPackaged,
      executablePath: app.getPath("exe"),
      shimPath: getBundledCliShimPath(),
      appImagePath: process.env.APPIMAGE,
    }),
  };
}

export async function installCli(): Promise<InstallStatus> {
  await installCliLinks(resolveCliLinkOptions());

  const { shellUpdated } = await ensurePathInShellRc();
  if (shellUpdated) {
    log.info("[integrations] Updated shell rc with ~/.local/bin PATH");
  }

  return getCliInstallStatus();
}

export async function getCliInstallStatus(): Promise<InstallStatus> {
  return {
    installed: await isCliInstalled({ platform: process.platform, binDir: getLocalBinDir() }),
  };
}

/**
 * Startup step: an install made before the CLI was renamed has only `paseo` on PATH;
 * add `daseo` next to it. Packaged builds only, because a dev build's shim path points
 * into the Electron dev bundle, where no shim exists.
 */
export async function ensureInstalledCliAliases(): Promise<void> {
  if (!app.isPackaged) return;
  const created = await ensureCliAliasLinks(resolveCliLinkOptions());
  if (created.length > 0) {
    log.info("[integrations] Added CLI command links", { created });
  }
}
