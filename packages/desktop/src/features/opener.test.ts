import { execFile } from "node:child_process";
import { ipcMain, shell } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  expandLocalPath,
  getSystemOpenKind,
  isAllowedExternalUrl,
  isCoupangUrl,
  openLocalPath,
  openWebUrl,
  registerOpenerHandlers,
} from "./opener";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

vi.mock("electron", () => ({
  ipcMain: { handle: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
}));

function getRegisteredOpenUrlHandler(): (_event: unknown, url: unknown) => Promise<void> {
  registerOpenerHandlers();
  const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => {
    return channel === "paseo:opener:openUrl";
  })?.[1];
  if (typeof handler !== "function") {
    throw new Error("open URL handler was not registered");
  }
  return handler as (_event: unknown, url: unknown) => Promise<void>;
}

describe("desktop opener", () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockReset();
    vi.mocked(shell.openExternal).mockReset();
  });

  it("allows only http and https external URLs", () => {
    expect(isAllowedExternalUrl("https://example.com/path")).toBe(true);
    expect(isAllowedExternalUrl("http://localhost:8081")).toBe(true);
    expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedExternalUrl("paseo://settings")).toBe(false);
    expect(isAllowedExternalUrl("/relative/path")).toBe(false);
    expect(isAllowedExternalUrl(null)).toBe(false);
  });

  it("allows exactly the Slack app link shape and no other slack: link (delta 135)", () => {
    const appLink = "slack://channel?team=T02004LSA0L&id=D0AQ557U7U2&message=1795129200.272279";
    expect(isAllowedExternalUrl(appLink)).toBe(true);
    expect(isAllowedExternalUrl(`${appLink}&thread_ts=1795129100.000100`)).toBe(true);
    expect(isAllowedExternalUrl("slack://open?team=T02004LSA0L")).toBe(false);
    expect(isAllowedExternalUrl("slack://channel?team=T02004LSA0L&id=D0AQ557U7U2")).toBe(false);
    expect(isAllowedExternalUrl(`${appLink}&x=1`)).toBe(false);
    expect(isAllowedExternalUrl(`${appLink}#x`)).toBe(false);
    expect(isAllowedExternalUrl(`${appLink}&message=1795129200.272280`)).toBe(false);
  });

  it("opens a Slack app link through Electron shell and rejects when no app takes it", async () => {
    const handler = getRegisteredOpenUrlHandler();
    const appLink = "slack://channel?team=T02004LSA0L&id=D0AQ557U7U2&message=1795129200.272279";

    await handler({}, appLink);
    expect(shell.openExternal).toHaveBeenCalledWith(appLink);

    vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error("no handler"));
    await expect(handler({}, appLink)).rejects.toThrow("no handler");
  });

  it("opens allowed URLs through Electron shell", async () => {
    const handler = getRegisteredOpenUrlHandler();

    await handler({}, "https://example.com");

    expect(shell.openExternal).toHaveBeenCalledWith("https://example.com");
  });

  it("rejects blocked URLs before invoking Electron shell", async () => {
    const handler = getRegisteredOpenUrlHandler();

    await expect(handler({}, "file:///etc/passwd")).rejects.toThrow("Unsupported external URL");

    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("expands home paths and refuses relative ones", () => {
    expect(expandLocalPath("~/paseo-builds/")).toBe(path.join(homedir(), "paseo-builds/"));
    expect(expandLocalPath("/tmp/a/../b.html")).toBe("/tmp/b.html");
    expect(expandLocalPath("docs/report.html")).toBeNull();
  });

  it("opens folders, pages, and documents but never bundles, scripts, or source", () => {
    expect(getSystemOpenKind({ filePath: "/x/out", isDirectory: true, isBundle: false })).toBe(
      "folder",
    );
    expect(
      getSystemOpenKind({ filePath: "/x/Evil.app", isDirectory: true, isBundle: true }),
    ).toBeNull();
    expect(
      getSystemOpenKind({ filePath: "/x/report.HTML", isDirectory: false, isBundle: false }),
    ).toBe("file");
    expect(getSystemOpenKind({ filePath: "/x/a.pdf", isDirectory: false, isBundle: false })).toBe(
      "file",
    );
    for (const name of ["run.sh", "a.command", "main.ts", "notes.md", "app.log", "Makefile"]) {
      expect(
        getSystemOpenKind({ filePath: `/x/${name}`, isDirectory: false, isBundle: false }),
      ).toBeNull();
    }
  });

  it("opens an existing folder, reveals everything else in Finder, and hands back only a missing path", async () => {
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
    const root = await mkdtemp(path.join(tmpdir(), "daseo-opener-"));
    await mkdir(path.join(root, "Fake.app", "Contents"), { recursive: true });
    await writeFile(path.join(root, "Fake.app", "Contents", "Info.plist"), "");
    await writeFile(path.join(root, "run.command"), "");
    await writeFile(path.join(root, "main.ts"), "");

    expect(await openLocalPath(root)).toBe("opened");
    expect(shell.openPath).toHaveBeenCalledWith(root);
    expect(await openLocalPath(path.join(root, "Fake.app"))).toBe("revealed");
    expect(await openLocalPath(path.join(root, "run.command"))).toBe("revealed");
    expect(await openLocalPath(path.join(root, "main.ts"))).toBe("revealed");
    expect(shell.showItemInFolder).toHaveBeenCalledTimes(3);
    expect(shell.showItemInFolder).toHaveBeenLastCalledWith(path.join(root, "main.ts"));
    expect(await openLocalPath(path.join(root, "missing.pdf"))).toBe("not-handled");
    expect(await openLocalPath(42)).toBe("not-handled");
    expect(shell.openPath).toHaveBeenCalledTimes(1);
  });

  it("knows Coupang's own hosts and nothing that only looks like them (delta 158)", () => {
    for (const url of [
      "https://www.coupang.com/vp/products/1",
      "https://link.coupang.com/a/x",
      "https://coupa.ng/x",
    ]) {
      expect(isCoupangUrl(url)).toBe(true);
    }
    for (const url of [
      "https://www.coupang.com.evil.test/",
      "https://mycoupang.com/",
      "slack://channel?x=coupang.com",
      "coupang",
    ]) {
      expect(isCoupangUrl(url)).toBe(false);
    }
  });

  it("opens a Coupang link in the signed-in Chrome profile on the Mac, and like any other link when that fails", async () => {
    const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
    const url = "https://www.coupang.com/vp/products/1?itemId=2&q=%EC%95%84";
    const answer = (error: Error | null) =>
      vi
        .mocked(execFile)
        .mockImplementationOnce(((
          _file: string,
          _args: string[],
          done: (error: Error | null) => void,
        ) => done(error)) as unknown as typeof execFile);

    answer(null);
    await openWebUrl(url);
    expect(execFile).toHaveBeenCalledWith(
      "/usr/bin/open",
      ["-na", "Google Chrome", "--args", "--profile-directory=Default", url],
      expect.any(Function),
    );
    expect(shell.openExternal).not.toHaveBeenCalled();

    answer(new Error("no Chrome"));
    await openWebUrl(url);
    expect(shell.openExternal).toHaveBeenCalledWith(url);

    vi.mocked(execFile).mockClear();
    await openWebUrl("https://example.com/");
    expect(execFile).not.toHaveBeenCalled();
    platform.mockRestore();
  });

  it("reveals a document with a line reference instead of opening it", async () => {
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
    const root = await mkdtemp(path.join(tmpdir(), "daseo-opener-"));
    await writeFile(path.join(root, "report.pdf"), "");

    expect(await openLocalPath(path.join(root, "report.pdf"), { reveal: true })).toBe("revealed");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(root, "report.pdf"));
    expect(shell.openPath).not.toHaveBeenCalled();

    // A folder has no line to land on; it still opens in Finder.
    expect(await openLocalPath(root, { reveal: true })).toBe("opened");
    expect(shell.openPath).toHaveBeenCalledWith(root);
    expect(await openLocalPath(path.join(root, "missing.pdf"), { reveal: true })).toBe(
      "not-handled",
    );
  });

  it("passes the reveal option through the IPC handler", async () => {
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
    registerOpenerHandlers();
    const handler = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => {
      return channel === "paseo:opener:openLocalPath";
    })?.[1] as (event: unknown, value: unknown, options: unknown) => Promise<string>;
    const root = await mkdtemp(path.join(tmpdir(), "daseo-opener-"));
    await writeFile(path.join(root, "notes.html"), "");

    expect(await handler({}, path.join(root, "notes.html"), { reveal: true })).toBe("revealed");
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(await handler({}, path.join(root, "notes.html"), undefined)).toBe("opened");
  });

  it("reveals a document in Finder when its app refuses to open it", async () => {
    vi.mocked(shell.openPath).mockClear();
    vi.mocked(shell.showItemInFolder).mockClear();
    vi.mocked(shell.openPath).mockResolvedValueOnce("No application");
    const root = await mkdtemp(path.join(tmpdir(), "daseo-opener-"));
    await writeFile(path.join(root, "report.pdf"), "");

    expect(await openLocalPath(path.join(root, "report.pdf"))).toBe("revealed");
    expect(shell.showItemInFolder).toHaveBeenCalledWith(path.join(root, "report.pdf"));
  });
});
