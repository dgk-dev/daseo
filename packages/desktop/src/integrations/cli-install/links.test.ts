import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ensureCliAliasLinks, installCliLinks, isCliInstalled } from "./links";

describe("cli command links", () => {
  let root: string;
  let binDir: string;
  let sourcePath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "daseo-cli-links-"));
    binDir = path.join(root, ".local", "bin");
    sourcePath = path.join(root, "Daseo.app", "Contents", "Resources", "bin", "daseo");
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("installs `daseo` and the `paseo` alias, both pointing at the bundled shim", async () => {
    await installCliLinks({ platform: "darwin", binDir, sourcePath });

    expect(await fs.readlink(path.join(binDir, "daseo"))).toBe(sourcePath);
    expect(await fs.readlink(path.join(binDir, "paseo"))).toBe(sourcePath);
    expect(await isCliInstalled({ platform: "darwin", binDir })).toBe(true);
  });

  it("replaces an older link on reinstall", async () => {
    await fs.mkdir(binDir, { recursive: true });
    await fs.symlink(
      "/Applications/Paseo.app/Contents/Resources/bin/paseo",
      path.join(binDir, "paseo"),
    );

    await installCliLinks({ platform: "darwin", binDir, sourcePath });

    expect(await fs.readlink(path.join(binDir, "paseo"))).toBe(sourcePath);
  });

  it("writes a .cmd trampoline for each name on Windows", async () => {
    await installCliLinks({ platform: "win32", binDir, sourcePath: "C:\\Daseo\\bin\\daseo.cmd" });

    for (const name of ["daseo.cmd", "paseo.cmd"]) {
      const content = await fs.readFile(path.join(binDir, name), "utf-8");
      expect(content).toContain('set "BUNDLED_CLI=C:\\Daseo\\bin\\daseo.cmd"');
    }
    expect(await isCliInstalled({ platform: "win32", binDir })).toBe(true);
  });

  it("adds `daseo` next to an install made before the rename and keeps the old link", async () => {
    const oldTarget = "/Applications/Daseo.app/Contents/Resources/bin/paseo";
    await fs.mkdir(binDir, { recursive: true });
    await fs.symlink(oldTarget, path.join(binDir, "paseo"));
    expect(await isCliInstalled({ platform: "darwin", binDir })).toBe(false);

    const created = await ensureCliAliasLinks({ platform: "darwin", binDir, sourcePath });

    expect(created).toEqual(["daseo"]);
    expect(await fs.readlink(path.join(binDir, "daseo"))).toBe(sourcePath);
    expect(await fs.readlink(path.join(binDir, "paseo"))).toBe(oldTarget);
    expect(await isCliInstalled({ platform: "darwin", binDir })).toBe(true);
  });

  it("creates nothing when the CLI was never installed", async () => {
    const created = await ensureCliAliasLinks({ platform: "darwin", binDir, sourcePath });

    expect(created).toEqual([]);
    await expect(fs.readdir(binDir)).rejects.toThrow();
  });
});
