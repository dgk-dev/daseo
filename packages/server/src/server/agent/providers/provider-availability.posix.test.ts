// POSIX-only: POSIX PATH executable probing fixtures
/* eslint-disable max-nested-callbacks */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { isPlatform } from "../../../test-utils/platform.js";
import { CodexAppServerAgentClient } from "./codex-app-server-agent.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import { PiRpcAgentClient } from "./pi/agent.js";

const originalEnv = {
  PATH: process.env.PATH,
  PATHEXT: process.env.PATHEXT,
};

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function isolatePathTo(dir: string): void {
  process.env.PATH = dir;
  if (process.platform === "win32") {
    process.env.PATHEXT = ".CMD";
  }
}

function writeProviderShim(dir: string, command: string): string {
  const filePath = process.platform === "win32" ? join(dir, `${command}.cmd`) : join(dir, command);
  const content =
    process.platform === "win32"
      ? `@echo off\r\necho ${command} 1.0\r\n`
      : `#!/bin/sh\necho ${command} 1.0\n`;
  writeFileSync(filePath, content);
  if (process.platform !== "win32") {
    chmodSync(filePath, 0o755);
  }
  return filePath;
}

afterEach(() => {
  process.env.PATH = originalEnv.PATH;
  process.env.PATHEXT = originalEnv.PATHEXT;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe.skipIf(isPlatform("win32"))("provider-availability POSIX-only", () => {
  test("Codex reports available when the default command resolves from PATH", async () => {
    const binDir = makeTempDir("provider-availability-codex-");
    isolatePathTo(binDir);
    writeProviderShim(binDir, "codex");
    const client = new CodexAppServerAgentClient(createTestLogger());

    await expect(client.isAvailable()).resolves.toBe(true);
  });

  test("OpenCode reports available when the default command resolves from PATH", async () => {
    const binDir = makeTempDir("provider-availability-opencode-");
    isolatePathTo(binDir);
    writeProviderShim(binDir, "opencode");
    const client = new OpenCodeAgentClient(createTestLogger());

    await expect(client.isAvailable()).resolves.toBe(true);
  });

  test("Pi is asked again for its version only after a minute, and every time while missing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const dir = makeTempDir("provider-availability-pi-");
    const command = join(dir, "pi");
    const runs = join(dir, "runs");
    const countRuns = () => (existsSync(runs) ? readFileSync(runs, "utf8").length : 0);
    const install = () => {
      writeFileSync(command, `#!/bin/sh\nprintf x >> "${runs}"\n`);
      chmodSync(command, 0o755);
    };
    const client = new PiRpcAgentClient({
      logger: createTestLogger(),
      runtimeSettings: { command: { mode: "replace", argv: [command] } },
    });

    await expect(client.isAvailable()).resolves.toBe(false);
    install();
    await expect(client.isAvailable()).resolves.toBe(true);
    await expect(client.isAvailable()).resolves.toBe(true);
    expect(countRuns()).toBe(1);

    vi.setSystemTime(Date.now() + 60_000);
    await expect(client.isAvailable()).resolves.toBe(true);
    expect(countRuns()).toBe(2);

    rmSync(command);
    vi.setSystemTime(Date.now() + 60_000);
    await expect(client.isAvailable()).resolves.toBe(false);
  });
});
