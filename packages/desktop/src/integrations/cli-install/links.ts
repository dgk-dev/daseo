import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * Command names the installer puts on PATH. `daseo` is the CLI's name; `paseo` is its
 * pre-rename name, kept because stored schedule prompts and scripts still call it.
 * Both resolve to the same bundled shim.
 */
export const CLI_COMMAND_NAMES = ["daseo", "paseo"] as const;
export type CliCommandName = (typeof CLI_COMMAND_NAMES)[number];
export const PRIMARY_CLI_COMMAND_NAME: CliCommandName = "daseo";

export function cliCommandFilename(name: CliCommandName, platform: NodeJS.Platform): string {
  return platform === "win32" ? `${name}.cmd` : name;
}

export interface CliLinkOptions {
  platform: NodeJS.Platform;
  /** Directory on PATH that receives the links, e.g. `~/.local/bin`. */
  binDir: string;
  /** What a link points at: the bundled shim, or the AppImage on Linux. */
  sourcePath: string;
}

async function pathOrSymlinkExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

function targetPathFor(options: CliLinkOptions, name: CliCommandName): string {
  return path.join(options.binDir, cliCommandFilename(name, options.platform));
}

async function writeCliLink(options: CliLinkOptions, name: CliCommandName): Promise<void> {
  const targetPath = targetPathFor(options, name);
  if (await pathOrSymlinkExists(targetPath)) {
    await fs.unlink(targetPath);
  }
  if (options.platform === "win32") {
    // A thin .cmd trampoline that delegates to the bundled shim. Only the app
    // install path is baked in — internal details (asar layout, entrypoint
    // scripts) live in the bundled shim and update with the app.
    const cmdContent = [
      "@echo off",
      `set "BUNDLED_CLI=${options.sourcePath}"`,
      `if not exist "%BUNDLED_CLI%" (`,
      `  echo Daseo CLI not found at %BUNDLED_CLI% — is Daseo installed? 1>&2`,
      `  exit /b 1`,
      `)`,
      `call "%BUNDLED_CLI%" %*`,
      `exit /b %errorlevel%`,
    ].join("\r\n");
    await fs.writeFile(targetPath, cmdContent, "utf-8");
    return;
  }
  await fs.symlink(options.sourcePath, targetPath);
}

/** Creates or replaces every command link. */
export async function installCliLinks(options: CliLinkOptions): Promise<void> {
  await fs.mkdir(options.binDir, { recursive: true });
  for (const name of CLI_COMMAND_NAMES) {
    await writeCliLink(options, name);
  }
}

/**
 * Adds the command links that are missing when the CLI was installed under at least
 * one name, so an install made before the rename gains `daseo` on the next start.
 * Existing entries are left alone. Returns the names it created.
 */
export async function ensureCliAliasLinks(options: CliLinkOptions): Promise<CliCommandName[]> {
  const present = await Promise.all(
    CLI_COMMAND_NAMES.map((name) => pathOrSymlinkExists(targetPathFor(options, name))),
  );
  if (!present.some(Boolean)) return [];
  const created: CliCommandName[] = [];
  for (const [index, name] of CLI_COMMAND_NAMES.entries()) {
    if (present[index]) continue;
    await writeCliLink(options, name);
    created.push(name);
  }
  return created;
}

export async function isCliInstalled(
  options: Pick<CliLinkOptions, "platform" | "binDir">,
): Promise<boolean> {
  return pathOrSymlinkExists(
    path.join(options.binDir, cliCommandFilename(PRIMARY_CLI_COMMAND_NAME, options.platform)),
  );
}
