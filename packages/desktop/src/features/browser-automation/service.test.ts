import { runInNewContext } from "node:vm";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  BrowserAutomationCommand,
  BrowserAutomationConsoleLogEntry,
  BrowserAutomationExecuteRequest,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { CdpQueueTimeoutError } from "./cdp-session-queue.js";
import { FullPageCaptureUnsupportedError } from "./full-page-capture.js";
import { PageNotRespondingError } from "./renderer-health.js";
import { DocumentReplacedError } from "./replaced-document.js";
import { PageDialogController } from "./page-dialogs.js";
import { setPaseoBrowserPasskeys, type PaseoBrowserPasskeys } from "./passkeys.js";
import { TabNetworkCapture } from "./network-capture.js";
import { BrowserSnapshotEngine } from "./snapshot-engine.js";
import type { BrowserRegistry, TabContents, TabFullPageCapture, TabImage } from "./service.js";
import { clipElementRectToViewport, executeAutomationCommand } from "./service.js";
import type { IsolatedKeyboardInputEvent } from "./trusted-input.js";

const BROWSER_A = "11111111-1111-4111-8111-111111111111";
const BROWSER_B = "22222222-2222-4222-8222-222222222222";
const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";

class FakeImage implements TabImage {
  public constructor(
    private readonly bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
    private readonly size = { width: 640, height: 480 },
  ) {}

  public toPNG(): Uint8Array {
    return this.bytes;
  }

  public getSize(): { width: number; height: number } {
    return this.size;
  }
}

function ignoreAnswer(): void {}

class FakeTab implements TabContents {
  public setDeviceEmulation?: TabContents["setDeviceEmulation"];
  public frameProductionDepth = 0;
  public withFrameProduction<T>(capture: () => Promise<T>): Promise<T> {
    this.frameProductionDepth += 1;
    return capture().finally(() => {
      this.frameProductionDepth -= 1;
    });
  }
  public readonly loadedUrls: string[] = [];
  public readonly scripts: string[] = [];
  public readonly actions: string[] = [];
  public readonly capturedViewports: Array<{ stayHidden?: boolean }> = [];
  public readonly debugCommands: Array<{ command: string; params?: Record<string, unknown> }> = [];
  public readonly inputEvents: IsolatedKeyboardInputEvent[] = [];
  public readonly insertedTexts: string[] = [];
  private readonly captureStartWaiters: Array<() => void> = [];
  private readonly deferredCaptures: Array<(image: TabImage) => void> = [];
  private finishFullPageAbort: (() => void) | null = null;

  public destroyed = false;
  public focused = true;
  public streamFocus: { editable: boolean; multiline?: boolean; inputType?: string } | null = null;
  public bodyText = "";
  public snapshotNodes: Array<{
    role: string;
    name: string;
    tagName: string;
    ref?: string;
    attributes?: string[];
    children?: unknown[];
    frame?: { path: number[]; depth: number };
  }> = [];
  public actionScriptResult: unknown = true;
  public inputProbeEffect: unknown = null;
  public evaluateScriptResult: unknown = { ok: true, resultJson: "null" };
  public evaluateScriptThrows = false;
  public evaluateScriptErrorMessage = "page failed";
  public rejectEditableActionability = false;
  public actionabilityResult: unknown = {
    ok: true,
    target: {
      point: { x: 40, y: 30 },
      framePoint: { x: 40, y: 30 },
      rect: { x: 20, y: 10, width: 40, height: 40 },
    },
  };
  public networkEntries: unknown[] = [];
  public consoleMessages: BrowserAutomationConsoleLogEntry[] = [];
  /** Delta 93: the tab's real dialog owner. */
  public agentDriven = false;
  public readonly pageDialogs = new PageDialogController({
    wasAgentDriven: () => this.agentDriven,
  });
  /**
   * A dialog the page opens when a script containing `needle` runs; the script waits for the
   * answer, as a page blocked in alert() or confirm() does.
   */
  public dialogOnScript: {
    needle: string;
    type: "alert" | "confirm" | "prompt";
    message: string;
    defaultValue?: string;
  } | null = null;
  public captureNeverPaints = false;
  public captureThrows = false;
  public captureErrorMessage = "capture failed";
  public viewportCaptureFailuresBeforeSuccess = 0;
  public deferCaptures = false;
  public fullPageScreenshotThrows = false;
  public fullPageScreenshotErrorMessage = "UnknownVizError";
  public fullPageCaptureFailuresBeforeSuccess = 0;
  public fullPageCaptureWaitsForAbort = false;
  public fullPageAbortCleanupDeferred = false;
  public fullPageCaptureAborted = false;
  public fullPageCaptureError: Error | null = null;
  public layoutMetrics = {
    cssLayoutViewport: { clientWidth: 390, clientHeight: 844 },
    cssContentSize: { width: 390, height: 1200 },
  };
  public fullPageScreenshotData = "ZnVsbFBhZ2VQbmc=";
  public documentNodeId = 1;
  public queriedNodeId = 2;
  public canNavigateBack = true;
  public canNavigateForward = false;
  public keypressTargetEditable = false;
  /** What has the focus when it takes no text. */
  public focusWithoutText: string | { dateType: string } | null = null;

  public constructor(
    public readonly id: number,
    private readonly initialUrl: string,
    private readonly title: string,
  ) {}

  public getURL(): string {
    return this.loadedUrls.at(-1) ?? this.initialUrl;
  }

  public getTitle(): string {
    return this.title;
  }

  public canGoBack(): boolean {
    return this.canNavigateBack;
  }

  public canGoForward(): boolean {
    return this.canNavigateForward;
  }

  public isLoading(): boolean {
    return this.loading;
  }

  private commitNavigation(): void {
    if (this.navigationCommit) {
      this.navigationListener?.(this.navigationCommit.url, this.navigationCommit.response);
    }
  }

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public async insertText(text: string): Promise<void> {
    this.insertedTexts.push(text);
  }

  /** Delta 104: what the page settle probe reports; the default page has been quiet 1 s. */
  public settleState: unknown = { quietMs: 1_000, readyState: "complete" };

  public async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code);
    if (code.includes("innerWidth, innerHeight, visualViewport")) return this.viewportSize;
    if (code.includes("__DASEO_FOCUS_WITHOUT_TEXT__")) return this.focusWithoutText;
    if (code.includes("'opens-list'")) return this.focusedSelect ? "opens-list" : "";
    if (this.editorOutcome && code.includes("const took = ()")) return this.editorOutcome;
    // The settle probe is Daseo's own observer script; the page never opens a dialog from it.
    if (code.includes("paseo.browser-automation.settle")) return this.settleState;
    await this.raiseScriptDialog(code);
    if (code.includes("paseo.browser-automation.input-probe")) return this.answerInputProbe(code);
    return code.includes("__DASEO_STREAM_FOCUS__")
      ? (this.streamFocus ?? undefined)
      : this.executeScriptedJavaScript(code);
  }

  /** Opens `dialogOnScript` when its script runs and waits for the answer, as a blocked page does. */
  private async raiseScriptDialog(code: string): Promise<void> {
    const dialog = this.dialogOnScript;
    if (!dialog || !code.includes(dialog.needle)) return;
    this.dialogOnScript = null;
    await new Promise<void>((resolve) => {
      this.pageDialogs.handleOpening(dialog, () => resolve());
    });
  }

  // Delta 100: the input probe arms when a test gives it an effect to report.
  private answerInputProbe(code: string): unknown {
    if (code.includes("ensureInsertionLog();")) return this.inputProbeEffect !== null;
    if (code.includes("probe.wait(")) return this.inputProbeEffect ?? { kind: "lost" };
    return true;
  }

  private async executeScriptedJavaScript(code: string): Promise<unknown> {
    if (code.includes("document.body.innerText")) {
      const needle = /const needle = ("(?:[^"\\]|\\.)*");/.exec(code)?.[1];
      return needle ? this.bodyText.includes(JSON.parse(needle) as string) : this.bodyText;
    }
    if (code.includes("__PASEO_ARIA_SNAPSHOT__")) {
      return JSON.stringify(snapshotResult(this.snapshotNodes));
    }
    if (code.includes("Timed out waiting") || code.includes("performance.now()")) {
      if (this.rejectEditableActionability && code.includes("const requiresEditable = true")) {
        return { ok: false, reason: "timeout", detail: "not editable" };
      }
      return this.actionabilityResult;
    }
    if (code.includes("performance.getEntriesByType")) {
      return JSON.stringify(this.networkEntries);
    }
    if (code.includes("window.innerWidth") && code.includes("window.innerHeight")) {
      return { x: 640, y: 400 };
    }
    if (code.includes("__PASEO_FOCUS_ISOLATED_CLICK__")) {
      this.actions.push("focus-isolated-click");
      return { ok: true };
    }
    if (code.includes("__PASEO_FOCUS_ISOLATED_DRAG__")) {
      this.actions.push("focus-isolated-drag");
      return { ok: true };
    }
    if (code.includes("element.focus({ preventScroll: true })")) {
      return { editable: this.keypressTargetEditable };
    }
    if (code.includes("element.isContentEditable && !('value' in element)")) {
      return this.refIsContentEditable;
    }
    if (code.includes("range.selectNodeContents(element)")) {
      this.actions.push("select-contents");
      return true;
    }
    if (code.includes("__PASEO_BROWSER_EVALUATE__")) {
      if (this.evaluateHangs) {
        return new Promise(() => undefined);
      }
      if (this.evaluateScriptThrows) {
        throw new Error(this.evaluateScriptErrorMessage);
      }
      return this.evaluateScriptResult;
    }
    return this.actionScriptResult;
  }

  public navigationListener:
    | ((url: string, response?: { httpStatus: number; httpStatusText: string }) => void)
    | null = null;
  /** The main-frame commit each navigation call reports, as Electron's did-navigate would. */
  public navigationCommit: {
    url: string;
    response?: { httpStatus: number; httpStatusText: string };
  } | null = null;
  public loading = false;
  public evaluateHangs = false;
  public refIsContentEditable = false;

  public onMainFrameNavigated(
    listener: (url: string, response?: { httpStatus: number; httpStatusText: string }) => void,
  ): () => void {
    this.navigationListener = listener;
    return () => {
      this.navigationListener = null;
    };
  }

  public loadUrlError: Error | null = null;

  public async loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
    this.commitNavigation();
    if (this.loadUrlError) {
      throw this.loadUrlError;
    }
  }

  public goBack(): void {
    this.actions.push("back");
    this.commitNavigation();
  }

  public goForward(): void {
    this.actions.push("forward");
    this.commitNavigation();
  }

  public reload(): void {
    this.actions.push("reload");
    this.commitNavigation();
  }

  public async capturePage(options?: { stayHidden?: boolean }): Promise<TabImage> {
    this.capturedViewports.push(options ?? {});
    this.actions.push("capture");
    this.resolveCaptureStartWaiters();
    if (this.viewportCaptureFailuresBeforeSuccess > 0) {
      this.viewportCaptureFailuresBeforeSuccess -= 1;
      throw new Error(this.captureErrorMessage);
    }
    if (this.captureThrows) {
      throw new Error(this.captureErrorMessage);
    }
    if (this.captureNeverPaints) {
      return new Promise<never>(() => {});
    }
    if (this.deferCaptures) {
      return new Promise<TabImage>((resolve) => {
        this.deferredCaptures.push(resolve);
      });
    }
    return new FakeImage();
  }

  public async captureFullPage(options?: { signal?: AbortSignal }): Promise<TabFullPageCapture> {
    this.actions.push("capture-full-page");
    if (this.fullPageCaptureWaitsForAbort) {
      return new Promise<TabFullPageCapture>((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => {
            this.fullPageCaptureAborted = true;
            const finish = () => reject(options.signal?.reason);
            if (this.fullPageAbortCleanupDeferred) {
              this.finishFullPageAbort = finish;
            } else {
              finish();
            }
          },
          { once: true },
        );
      });
    }
    if (this.fullPageCaptureError) {
      throw this.fullPageCaptureError;
    }
    if (this.fullPageCaptureFailuresBeforeSuccess > 0) {
      this.fullPageCaptureFailuresBeforeSuccess -= 1;
      throw new Error(this.fullPageScreenshotErrorMessage);
    }
    if (this.fullPageScreenshotThrows) {
      throw new Error(this.fullPageScreenshotErrorMessage);
    }
    const image = new FakeImage(Buffer.from(this.fullPageScreenshotData, "base64"), {
      width: 390,
      height: 1200,
    });
    return {
      image,
      encodePng: async () => image.toPNG(),
      ...(this.pageCut ? { pageCut: this.pageCut } : {}),
    };
  }

  public editorOutcome: { took: boolean; holds: string } | null = null;
  public focusedSelect = false;
  public pageCut: TabFullPageCapture["pageCut"];
  /** What the page says of its viewport: width, height, page scale, device pixel ratio. */
  public viewportSize: number[] | undefined;

  public invalidate(): void {
    this.actions.push("invalidate");
  }

  public getConsoleMessages(): BrowserAutomationConsoleLogEntry[] {
    return this.consoleMessages;
  }

  public async sendDebugCommand(
    command: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> {
    this.actions.push(`debug:${command}`);
    this.debugCommands.push({ command, ...(params ? { params } : {}) });
    if (command === "Page.getLayoutMetrics") {
      return this.layoutMetrics;
    }
    if (command === "Page.captureScreenshot") {
      if (this.fullPageCaptureFailuresBeforeSuccess > 0) {
        this.fullPageCaptureFailuresBeforeSuccess -= 1;
        throw new Error(this.fullPageScreenshotErrorMessage);
      }
      if (this.fullPageScreenshotThrows) {
        throw new Error(this.fullPageScreenshotErrorMessage);
      }
      return { data: this.fullPageScreenshotData };
    }
    if (command === "Runtime.evaluate") {
      return { result: { objectId: "object-1" } };
    }
    if (command === "DOM.describeNode") {
      return { node: { backendNodeId: this.queriedNodeId, nodeName: "INPUT" } };
    }
    return {};
  }

  public sendInputEvent(event: IsolatedKeyboardInputEvent): void {
    this.inputEvents.push(event);
  }

  public waitForCaptureStart(count: number): Promise<void> {
    if (this.capturedViewports.length >= count) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.captureStartWaiters.push(() => {
        if (this.capturedViewports.length >= count) {
          resolve();
        }
      });
    });
  }

  public finishFullPageAbortCleanup(): void {
    const finish = this.finishFullPageAbort;
    if (!finish) {
      throw new Error("No full-page abort cleanup is waiting");
    }
    this.finishFullPageAbort = null;
    finish();
  }

  public finishNextCapture(): void {
    const resolve = this.deferredCaptures.shift();
    if (!resolve) {
      throw new Error("No deferred capture is waiting");
    }
    resolve(new FakeImage());
  }

  private resolveCaptureStartWaiters(): void {
    for (const waiter of this.captureStartWaiters.splice(0)) {
      waiter();
    }
  }
}

class FakeRegistry implements BrowserRegistry {
  private readonly tabs = new Map<string, { workspaceId: string; tab: FakeTab }>();
  private readonly targetMetadata = new Map<
    string,
    { kind: "tab" | "popup"; rootBrowserId?: string; openerBrowserId?: string }
  >();
  private readonly activeBrowserIdsByWorkspace = new Map<string, string>();

  public register(
    browserId: string,
    workspaceId: string,
    tab: FakeTab,
    metadata?: { kind: "tab" | "popup"; rootBrowserId?: string; openerBrowserId?: string },
  ): void {
    this.tabs.set(browserId, { workspaceId, tab });
    if (metadata) this.targetMetadata.set(browserId, metadata);
  }

  public setActiveBrowser(workspaceId: string, browserId: string): void {
    this.activeBrowserIdsByWorkspace.set(workspaceId, browserId);
  }

  public listRegisteredBrowserIds(): string[] {
    return Array.from(this.tabs.keys());
  }

  public listRegisteredBrowserIdsForWorkspace(workspaceId: string): string[] {
    return Array.from(this.tabs.entries())
      .filter((entry) => entry[1].workspaceId === workspaceId)
      .map((entry) => entry[0]);
  }

  public getTabContents(browserId: string): TabContents | null {
    return this.tabs.get(browserId)?.tab ?? null;
  }

  public getBrowserWorkspaceId(browserId: string): string | null {
    return this.tabs.get(browserId)?.workspaceId ?? null;
  }

  public getBrowserTargetMetadata(browserId: string) {
    return this.targetMetadata.get(browserId) ?? { kind: "tab" as const };
  }

  public getWorkspaceActiveBrowserId(workspaceId: string): string | null {
    return this.activeBrowserIdsByWorkspace.get(workspaceId) ?? null;
  }

  public hostWindowFocused = true;

  public isHostWindowFocused(): boolean {
    return this.hostWindowFocused;
  }

  public isBrowserInputFocused(browserId: string): boolean {
    const entry = this.tabs.get(browserId);
    if (!entry || !entry.tab.focused) {
      return false;
    }
    return this.activeBrowserIdsByWorkspace.get(entry.workspaceId) === browserId;
  }
}

class BrowserAutomationHarness {
  public readonly registry = new FakeRegistry();
  public readonly snapshotEngine = new BrowserSnapshotEngine();
  public readonly tab = new FakeTab(1, "https://a.test/form", "Fixture");

  public constructor() {
    this.registry.register(BROWSER_A, WORKSPACE_A, this.tab);
    this.registry.setActiveBrowser(WORKSPACE_A, BROWSER_A);
  }

  public async execute(command: BrowserAutomationCommand, input: AutomationRequestFields = {}) {
    return executeAutomationCommand(automationRequest(command, input), this.registry, {
      snapshotEngine: this.snapshotEngine,
    });
  }

  public async snapshot() {
    return this.execute({
      command: "snapshot",
      args: { browserId: BROWSER_A },
    });
  }
}

interface AutomationRequestFields {
  requestId?: string;
  workspaceId?: string;
  cwd?: string;
  agentId?: string;
}

function automationRequest(
  command: BrowserAutomationCommand,
  input: AutomationRequestFields = {},
): BrowserAutomationExecuteRequest {
  const workspaceFields: { workspaceId?: string } = {};
  if (input.workspaceId === undefined) {
    workspaceFields.workspaceId = WORKSPACE_A;
  } else if (input.workspaceId) {
    workspaceFields.workspaceId = input.workspaceId;
  }
  return {
    type: "browser.automation.execute.request",
    requestId: input.requestId ?? `req-${command.command}`,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...(input.agentId ? { agentId: input.agentId } : {}),
    ...workspaceFields,
    command,
  };
}

function formElements() {
  return [
    {
      role: "textbox",
      tagName: "input",
      name: "Name",
      ref: "@e1",
    },
    {
      role: "checkbox",
      tagName: "input",
      name: "Agree",
      ref: "@e2",
      attributes: ["checked=false"],
    },
    {
      role: "combobox",
      tagName: "select",
      name: "Country",
      ref: "@e3",
    },
    {
      role: "button",
      tagName: "button",
      name: "Source",
      ref: "@e4",
    },
    {
      role: "button",
      tagName: "button",
      name: "Target",
      ref: "@e5",
    },
  ];
}

function snapshotResult(nodes: FakeTab["snapshotNodes"]) {
  const refs = nodes.flatMap((node) =>
    node.ref
      ? [
          {
            ref: node.ref,
            fingerprint: {
              role: node.role,
              name: node.name,
              tagName: node.tagName,
              type: "",
              ariaLabel: "",
            },
          },
        ]
      : [],
  );
  return {
    marker: "__PASEO_ARIA_SNAPSHOT__",
    root: {
      kind: "role",
      role: "document",
      name: "Fixture",
      tagName: "document",
      attributes: [],
      children: nodes.map((node) => ({
        kind: "role",
        role: node.role,
        name: node.name,
        tagName: node.tagName,
        attributes: node.attributes ?? [],
        ...(node.ref
          ? { ref: node.ref, fingerprint: refs.find((ref) => ref.ref === node.ref)?.fingerprint }
          : {}),
        children: node.children ?? [],
        ...(node.frame ? { frame: node.frame } : {}),
      })),
    },
    refs,
    truncated: false,
    stats: {
      nodeCount: nodes.length + 1,
      refCount: refs.length,
      textLength: 0,
      iframeCount: 0,
      maxDepth: 1,
    },
  };
}

function containsScript(tab: FakeTab, ...parts: string[]): boolean {
  return tab.scripts.some((script) => parts.every((part) => script.includes(part)));
}

function requireSnapshotRefs(result: Awaited<ReturnType<BrowserAutomationHarness["snapshot"]>>) {
  expect(result).toEqual({
    requestId: "req-snapshot",
    ok: true,
    result: {
      command: "snapshot",
      browserId: BROWSER_A,
      workspaceId: WORKSPACE_A,
      url: "https://a.test/form",
      title: "Fixture",
      format: "aria-yaml",
      snapshot: [
        '- document "Fixture"',
        '  - textbox "Name" [ref=@e1]',
        '  - checkbox "Agree" [checked=false ref=@e2]',
        '  - combobox "Country" [ref=@e3]',
        '  - button "Source" [ref=@e4]',
        '  - button "Target" [ref=@e5]',
      ].join("\n"),
      truncated: false,
      stats: { nodeCount: 6, refCount: 5, textLength: 187, iframeCount: 0, maxDepth: 1 },
    },
  });
}

/** What the page and Chromium do to a navigation an input started. */
interface NavigatingTab {
  setLoading(loading: boolean): void;
  start(url: string): void;
  commit(url: string): void;
  fail(code: number, name: string): void;
}

describe("executeAutomationCommand", () => {
  test("list tabs without a workspace reports every live registered tab", () => {
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_A, new FakeTab(1, "https://a.test", "A"));
    registry.register(BROWSER_B, WORKSPACE_B, new FakeTab(2, "https://b.test", "B"));

    const result = executeAutomationCommand(
      automationRequest(
        { command: "list_tabs", args: {} },
        { requestId: "req-list", workspaceId: "" },
      ),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-list",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_A,
            workspaceId: WORKSPACE_A,
            url: "https://a.test",
            title: "A",
            isActive: false,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
          {
            browserId: BROWSER_B,
            workspaceId: WORKSPACE_B,
            url: "https://b.test",
            title: "B",
            isActive: false,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
        ],
      },
    });
  });

  test("list tabs reports how long a loading tab has been loading and the URL it is loading", () => {
    class LoadingTab extends FakeTab {
      public override isLoading(): boolean {
        return true;
      }

      public getLoadingInfo() {
        return { loadingForMs: 183_000, url: "https://slow.test/admin" };
      }
    }
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_A, new LoadingTab(1, "", ""));

    const result = executeAutomationCommand(
      automationRequest(
        { command: "list_tabs", args: {} },
        { requestId: "req-loading", workspaceId: "" },
      ),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-loading",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          expect.objectContaining({
            browserId: BROWSER_A,
            url: "https://slow.test/admin",
            isLoading: true,
            loadingForMs: 183_000,
          }),
        ],
      },
    });
  });

  test("list tabs reports popup ownership and logical activity", () => {
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_A, new FakeTab(1, "https://app.test", "App"));
    registry.register(BROWSER_B, WORKSPACE_A, new FakeTab(2, "https://login.test", "Sign in"), {
      kind: "popup",
      rootBrowserId: BROWSER_A,
      openerBrowserId: BROWSER_A,
    });
    registry.setActiveBrowser(WORKSPACE_A, BROWSER_B);

    const result = executeAutomationCommand(
      automationRequest({ command: "list_tabs", args: {} }, { requestId: "req-popups" }),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-popups",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          expect.objectContaining({ browserId: BROWSER_A, isActive: false }),
          expect.objectContaining({
            browserId: BROWSER_B,
            workspaceId: WORKSPACE_A,
            kind: "popup",
            rootBrowserId: BROWSER_A,
            openerBrowserId: BROWSER_A,
            url: "https://login.test",
            title: "Sign in",
            isActive: true,
          }),
        ],
      },
    });
  });

  test("list tabs filters destroyed tabs out of the visible tab list", () => {
    const liveTab = new FakeTab(1, "https://a.test", "A");
    const destroyedTab = new FakeTab(2, "https://dead.test", "Dead");
    destroyedTab.destroyed = true;
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_A, liveTab);
    registry.register(BROWSER_B, WORKSPACE_A, destroyedTab);
    registry.setActiveBrowser(WORKSPACE_A, BROWSER_A);

    const result = executeAutomationCommand(
      automationRequest({ command: "list_tabs", args: {} }, { requestId: "req-live" }),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-live",
      ok: true,
      result: {
        command: "list_tabs",
        tabs: [
          {
            browserId: BROWSER_A,
            workspaceId: WORKSPACE_A,
            url: "https://a.test",
            title: "A",
            isActive: true,
            isLoading: false,
            canGoBack: true,
            canGoForward: false,
          },
        ],
      },
    });
  });

  test("list tabs returns an empty list when the workspace has no registered tabs", () => {
    const result = executeAutomationCommand(
      automationRequest({ command: "list_tabs", args: {} }, { requestId: "req-empty" }),
      new FakeRegistry(),
    );

    expect(result).toEqual({
      requestId: "req-empty",
      ok: true,
      result: { command: "list_tabs", tabs: [] },
    });
  });

  test("tab commands return tab not found for an id in another workspace", async () => {
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_B, new FakeTab(1, "https://a.test", "A"));

    const result = await executeAutomationCommand(
      automationRequest(
        { command: "snapshot", args: { browserId: BROWSER_A } },
        { requestId: "req-snapshot" },
      ),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-snapshot",
      ok: false,
      error: {
        code: "browser_tab_not_found",
        message: `No browser tab found for ID: ${BROWSER_A}`,
        retryable: false,
      },
    });
  });

  test("tab commands return tab closed for a destroyed explicit tab", async () => {
    const tab = new FakeTab(1, "https://a.test", "A");
    tab.destroyed = true;
    const registry = new FakeRegistry();
    registry.register(BROWSER_A, WORKSPACE_A, tab);

    const result = await executeAutomationCommand(
      automationRequest(
        { command: "snapshot", args: { browserId: BROWSER_A } },
        { requestId: "req-snapshot" },
      ),
      registry,
    );

    expect(result).toEqual({
      requestId: "req-snapshot",
      ok: false,
      error: {
        code: "browser_tab_closed",
        message: `Browser tab ${BROWSER_A} has been closed`,
        retryable: false,
      },
    });
  });

  test("a click and an Enter on a ref report what they caused (delta 100)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [{ role: "button", tagName: "button", name: "Add", ref: "@e1" }];
    browser.tab.inputProbeEffect = {
      kind: "overlay",
      role: "dialog",
      name: "Create Passkey",
      appearing: true,
    };
    await browser.snapshot();

    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e1" },
    });
    browser.tab.inputProbeEffect = { kind: "none" };
    const key = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, ref: "@e1", key: "Enter" },
    });

    expect(click).toMatchObject({
      ok: true,
      result: {
        command: "click",
        ref: "@e1",
        effect:
          'a dialog "Create Passkey" appeared and is still fading in (find and snapshot mark it appearing=true)',
      },
    });
    expect(key).toMatchObject({
      ok: true,
      result: {
        command: "keypress",
        key: "Enter",
        ref: "@e1",
        effect: "no change seen within 500 ms",
      },
    });
  });

  test("snapshot and click use refs from the same explicit tab", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [
      {
        role: "button",
        tagName: "button",
        name: "Submit",
        ref: "@e1",
      },
    ];

    const snapshot = await browser.snapshot();
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e1" },
    });

    expect(snapshot).toEqual({
      requestId: "req-snapshot",
      ok: true,
      result: {
        command: "snapshot",
        browserId: BROWSER_A,
        workspaceId: WORKSPACE_A,
        url: "https://a.test/form",
        title: "Fixture",
        format: "aria-yaml",
        snapshot: '- document "Fixture"\n  - button "Submit" [ref=@e1]',
        truncated: false,
        stats: { nodeCount: 2, refCount: 1, textLength: 50, iframeCount: 0, maxDepth: 1 },
      },
    });
    expect(click).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Input.dispatchMouseEvent",
        params: { type: "mouseMoved", x: 40, y: 30, button: "none", modifiers: 0 },
      },
      {
        command: "Input.dispatchMouseEvent",
        params: {
          type: "mousePressed",
          x: 40,
          y: 30,
          button: "left",
          buttons: 1,
          clickCount: 1,
          modifiers: 0,
        },
      },
      {
        command: "Input.dispatchMouseEvent",
        params: {
          type: "mouseReleased",
          x: 40,
          y: 30,
          button: "left",
          buttons: 0,
          clickCount: 1,
          modifiers: 0,
        },
      },
    ]);
  });

  test("background click ignores stale guest focus and preserves physical input", async () => {
    const browser = new BrowserAutomationHarness();
    browser.registry.setActiveBrowser(WORKSPACE_A, BROWSER_B);
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e4" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_A, ref: "@e4", x: 40, y: 30 },
    });
    expect(browser.tab.actions).toContain("focus-isolated-click");
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test.each([
    { ends: "commits", sameDocument: false },
    { ends: "stops loading without a commit", sameDocument: false },
    { ends: "stays in the document", sameDocument: true },
  ])(
    "a click that starts a navigation answers once it $ends (delta 175)",
    async ({ ends, sameDocument }) => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      browser.tab.inputProbeEffect = { kind: "none" };
      const start = { notify: (_url: string, _sameDocument: boolean) => {} };
      Object.assign(browser.tab, {
        onMainFrameNavigationStarted: (listener: typeof start.notify) => {
          start.notify = listener;
          return () => {};
        },
      });
      await browser.snapshot();
      const sendDebugCommand = browser.tab.sendDebugCommand.bind(browser.tab);
      browser.tab.sendDebugCommand = async (command, params) => {
        const result = await sendDebugCommand(command, params);
        if (params?.type === "mouseReleased") {
          browser.tab.loading = !sameDocument;
          start.notify("https://a.test/next", sameDocument);
        }
        return result;
      };
      let answered = false;
      const click = browser
        .execute({
          command: "click",
          args: {
            browserId: BROWSER_A,
            ref: "@e4",
            button: "left",
            doubleClick: false,
            modifiers: [],
          },
        })
        .finally(() => {
          answered = true;
        });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(answered).toBe(sameDocument);
      if (ends === "commits") browser.tab.navigationListener?.("https://a.test/next");
      browser.tab.loading = false;
      expect(await click).toMatchObject({ ok: true, result: { command: "click" } });
    },
  );

  /** A click or Enter that starts a navigation the test then ends (delta 176). */
  async function inputNavigation(command: "click" | "keypress", end: (tab: NavigatingTab) => void) {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.inputProbeEffect = { kind: "none" };
    let started = (_url: string, _sameDocument: boolean) => {};
    let failed = (_url: string, _code: number, _name: string) => {};
    Object.assign(browser.tab, {
      // Subscribed right before the input goes out, which starts the navigation.
      onMainFrameNavigationStarted: (listener: typeof started) => {
        started = listener;
        queueMicrotask(() => {
          browser.tab.loading = true;
          listener("https://a.test/next", false);
        });
        return () => {};
      },
      onMainFrameLoadFailed: (listener: typeof failed) => {
        failed = listener;
        return () => {};
      },
    });
    await browser.snapshot();
    const answered = browser.execute(
      command === "click"
        ? {
            command,
            args: {
              browserId: BROWSER_A,
              ref: "@e4",
              button: "left",
              doubleClick: false,
              modifiers: [],
            },
          }
        : { command, args: { browserId: BROWSER_A, ref: "@e4", key: "Enter" } },
    );
    await vi.advanceTimersByTimeAsync(100);
    end({
      setLoading: (loading) => {
        browser.tab.loading = loading;
      },
      start: (url) => started(url, false),
      commit: (url) => browser.tab.navigationListener?.(url),
      fail: (code, name) => failed("https://a.test/next", code, name),
    });
    await vi.advanceTimersByTimeAsync(5_000);
    const action = await answered;
    if (!action.ok || !("effect" in action.result)) throw new Error("expected an effect");
    return action.result.effect;
  }

  describe("how a navigation an input started ended (delta 176)", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const STARTED = "navigation started to https://a.test/next";
    test.each([
      {
        name: "commits",
        end: (tab: NavigatingTab) => tab.commit("https://a.test/next"),
        says: STARTED,
      },
      {
        name: "is still waiting for the server after 5 s",
        end: () => {},
        says: `${STARTED}, but the new page has not arrived after 5 s; the tab still shows the previous page. To wait for it, call browser_wait with load "load" and timeoutMs 30000`,
      },
      {
        name: "ends without a page",
        end: (tab: NavigatingTab) => {
          tab.fail(-3, "ERR_ABORTED");
          tab.setLoading(false);
        },
        says: `${STARTED} and ended without a new page (a download or an empty answer); the tab still shows the previous page`,
      },
      {
        name: "is replaced by another navigation, with the tab not loading in between",
        end: (tab: NavigatingTab) => {
          tab.fail(-3, "ERR_ABORTED");
          tab.setLoading(false);
          setTimeout(() => {
            tab.setLoading(true);
            tab.start("https://a.test/other");
          }, 25);
          setTimeout(() => tab.commit("https://a.test/other"), 500);
        },
        says: STARTED,
      },
      {
        name: "fails",
        end: (tab: NavigatingTab) => {
          tab.fail(-102, "ERR_CONNECTION_REFUSED");
          tab.setLoading(false);
        },
        says: `${STARTED} and failed: ERR_CONNECTION_REFUSED; the tab shows the browser's error page`,
      },
    ])("$name", async ({ end, says }) => {
      expect(await inputNavigation("click", end)).toBe(says);
      expect(await inputNavigation("keypress", end)).toBe(says);
    });
  });

  test("click options choose the trusted mouse button, double-click count, and modifiers", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [
      {
        role: "button",
        tagName: "button",
        name: "Open menu",
        ref: "@e1",
      },
    ];

    await browser.snapshot();
    const click = await browser.execute({
      command: "click",
      args: {
        browserId: BROWSER_A,
        ref: "@e1",
        button: "right",
        doubleClick: true,
        modifiers: ["Control", "Shift"],
      },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
    });
    expect(browser.tab.debugCommands.map((entry) => entry.params)).toEqual([
      { type: "mouseMoved", x: 40, y: 30, button: "none", modifiers: 10 },
      {
        type: "mousePressed",
        x: 40,
        y: 30,
        button: "right",
        buttons: 2,
        clickCount: 1,
        modifiers: 10,
      },
      {
        type: "mouseReleased",
        x: 40,
        y: 30,
        button: "right",
        buttons: 0,
        clickCount: 1,
        modifiers: 10,
      },
      {
        type: "mousePressed",
        x: 40,
        y: 30,
        button: "right",
        buttons: 2,
        clickCount: 2,
        modifiers: 10,
      },
      {
        type: "mouseReleased",
        x: 40,
        y: 30,
        button: "right",
        buttons: 0,
        clickCount: 2,
        modifiers: 10,
      },
    ]);
  });

  test("commands include dialogs handled during the command", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    browser.tab.dialogOnScript = {
      needle: "performance.now()",
      type: "alert",
      message: "Saved",
    };
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e1" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
      dialogs: [
        {
          type: "alert",
          message: "Saved",
          action: "accepted",
          timestamp: expect.any(Number),
        },
      ],
    });
  });

  test.each([
    {
      name: "fill updates a ref from the latest snapshot",
      command: { command: "fill", args: { browserId: BROWSER_A, ref: "@e1", value: "Ada" } },
      result: { command: "fill", browserId: BROWSER_A, ref: "@e1" },
      scriptResult: { ok: true },
      scriptParts: ['"@e1"', "Ada"],
    },
    {
      name: "select sets the requested value on a ref",
      command: { command: "select", args: { browserId: BROWSER_A, ref: "@e3", value: "us" } },
      result: { command: "select", browserId: BROWSER_A, ref: "@e3", value: "us" },
      scriptResult: { ok: true, value: "us" },
      scriptParts: ['"@e3"', "us"],
    },
  ] as const)("$name", async ({ command, result, scriptResult, scriptParts }) => {
    const browser = new BrowserAutomationHarness();
    browser.tab.actionScriptResult = scriptResult;
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute(command);

    expect(action).toEqual({
      requestId: `req-${command.command}`,
      ok: true,
      result,
    });
    expect(containsScript(browser.tab, ...scriptParts)).toBe(true);
  });

  test.each([
    {
      reason: "no_match",
      options: [
        { value: "KR", label: "South Korea", disabled: false },
        { value: "XX", label: "Nowhere", disabled: true },
      ],
      optionCount: 60,
      says: [
        "No option of @e3 has that value or label, so nothing was chosen.",
        '- "South Korea" value="KR"',
        '- "Nowhere" value="XX" (disabled)',
        "(58 more)",
      ],
    },
    {
      reason: "ambiguous_label",
      options: [
        { value: "1", label: "Seoul", disabled: false },
        { value: "2", label: "Seoul", disabled: false },
      ],
      optionCount: 2,
      says: ["2 options of @e3 have that label", 'value="1"', 'value="2"'],
    },
    { reason: "option_disabled", options: [], optionCount: 0, says: ["is disabled"] },
    { reason: "select_disabled", options: [], optionCount: 0, says: ["is disabled"] },
    { reason: "not_a_select", options: [], optionCount: 0, says: ["is not a select element"] },
  ])("a select that cannot choose fails: $reason (delta 175)", async ({ says, ...failure }) => {
    const browser = new BrowserAutomationHarness();
    browser.tab.actionScriptResult = { ok: false, ...failure };
    browser.tab.snapshotNodes = formElements();
    await browser.snapshot();

    const action = await browser.execute({
      command: "select",
      args: { browserId: BROWSER_A, ref: "@e3", value: "stored-secret" },
    });

    if (action.ok) throw new Error("expected a failure");
    expect(action.error.code).toBe("browser_denied");
    for (const part of says) expect(action.error.message).toContain(part);
    expect(action.error.message).not.toContain("stored-secret");
  });

  test("hover moves the trusted browser pointer to the actionable point", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "hover",
      args: { browserId: BROWSER_A, ref: "@e4" },
    });

    expect(action).toEqual({
      requestId: "req-hover",
      ok: true,
      result: { command: "hover", browserId: BROWSER_A, ref: "@e4", x: 40, y: 30 },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Input.dispatchMouseEvent",
        params: { type: "mouseMoved", x: 40, y: 30, button: "none" },
      },
    ]);
  });

  test("scroll sends trusted wheel input at the viewport center", async () => {
    const browser = new BrowserAutomationHarness();

    const action = await browser.execute({
      command: "scroll",
      args: { browserId: BROWSER_A, deltaX: 10, deltaY: 400 },
    });

    expect(action).toEqual({
      requestId: "req-scroll",
      ok: true,
      result: {
        command: "scroll",
        browserId: BROWSER_A,
        deltaX: 10,
        deltaY: 400,
        x: 640,
        y: 400,
      },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Input.dispatchMouseEvent",
        params: { type: "mouseWheel", x: 640, y: 400, deltaX: 10, deltaY: 400 },
      },
    ]);
  });

  test("scroll with a ref sends trusted wheel input at the actionable point", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "scroll",
      args: { browserId: BROWSER_A, ref: "@e4", deltaX: 0, deltaY: -120 },
    });

    expect(action).toEqual({
      requestId: "req-scroll",
      ok: true,
      result: {
        command: "scroll",
        browserId: BROWSER_A,
        ref: "@e4",
        deltaX: 0,
        deltaY: -120,
        x: 40,
        y: 30,
      },
    });
    expect(browser.tab.debugCommands.at(-1)).toEqual({
      command: "Input.dispatchMouseEvent",
      params: { type: "mouseWheel", x: 40, y: 30, deltaX: 0, deltaY: -120 },
    });
  });

  test("drag sends trusted pointer input between actionable points", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = {
      ok: true,
      target: {
        point: { x: 100, y: 50 },
        framePoint: { x: 100, y: 50 },
        rect: { x: 80, y: 30, width: 40, height: 40 },
      },
    };

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "drag",
      args: { browserId: BROWSER_A, sourceRef: "@e4", targetRef: "@e5" },
    });

    expect(action).toEqual({
      requestId: "req-drag",
      ok: true,
      result: {
        command: "drag",
        browserId: BROWSER_A,
        sourceRef: "@e4",
        targetRef: "@e5",
        sourceX: 100,
        sourceY: 50,
        targetX: 100,
        targetY: 50,
      },
    });
    expect(browser.tab.debugCommands.map((entry) => entry.command)).toEqual([
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
    ]);
    expect(browser.tab.debugCommands.at(1)?.params).toMatchObject({
      type: "mousePressed",
      x: 100,
      y: 50,
      button: "left",
      buttons: 1,
    });
    expect(browser.tab.debugCommands.at(-1)?.params).toMatchObject({
      type: "mouseReleased",
      x: 100,
      y: 50,
      button: "left",
      buttons: 0,
    });
  });

  test("background drag does not take physical input focus", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = {
      ok: true,
      target: {
        point: { x: 100, y: 50 },
        framePoint: { x: 100, y: 50 },
        rect: { x: 80, y: 30, width: 40, height: 40 },
      },
    };

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "drag",
      args: { browserId: BROWSER_A, sourceRef: "@e4", targetRef: "@e5" },
    });

    expect(action).toEqual({
      requestId: "req-drag",
      ok: true,
      result: {
        command: "drag",
        browserId: BROWSER_A,
        sourceRef: "@e4",
        targetRef: "@e5",
        sourceX: 100,
        sourceY: 50,
        targetX: 100,
        targetY: 50,
      },
    });
    expect(browser.tab.actions).toContain("focus-isolated-drag");
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("fill replaces rich-text editor contents with trusted input", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.refIsContentEditable = true;

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "Hello editor" },
    });

    expect(action).toEqual({
      requestId: "req-fill",
      ok: true,
      result: { command: "fill", browserId: BROWSER_A, ref: "@e1" },
    });
    expect(browser.tab.actions).toContain("select-contents");
    expect(browser.tab.insertedTexts).toEqual(["Hello editor"]);
    expect(containsScript(browser.tab, "const nextValue")).toBe(false);
  });

  // pi-local's credential tools read "read-only" and "at most N" in these texts.
  test.each([
    [{ ok: false, reason: "read_only", holds: "zz" }, "Field @e1 is read-only", 'holds "zz"'],
    [{ ok: false, reason: "too_long", limit: 5 }, "takes at most 5 characters", "nothing was"],
    [{ ok: false, reason: "rejected", holds: "100" }, "did not take the value", 'holds "100"'],
  ])("a fill that did not take says why (delta 190): %j", async (answer, why, now) => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    requireSnapshotRefs(await browser.snapshot());
    browser.tab.actionScriptResult = answer;
    const filled = await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "top secret" },
    });
    expect(filled).toMatchObject({ ok: false, error: { code: "browser_denied" } });
    const { message } = (filled as { error: { message: string } }).error;
    expect(message).toContain(why);
    expect(message).toContain(now);
    expect(message).not.toContain("top secret");
  });

  test("an editor that keeps its old text fails the fill (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.refIsContentEditable = true;
    browser.tab.editorOutcome = { took: false, holds: "old text" };
    requireSnapshotRefs(await browser.snapshot());
    const fill = (valueVisible: boolean) =>
      browser.execute({
        command: "fill",
        args: {
          browserId: BROWSER_A,
          ref: "@e1",
          value: "new",
          ...(valueVisible ? { valueVisible } : {}),
        },
      });
    await expect(fill(true)).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('It now holds "old text"') },
    });
    // What a credential tool must not learn from the text (delta 175).
    const hidden = (await fill(false)) as { ok: false; error: { message: string } };
    expect(hidden.error.message).not.toContain("old text");
  });

  test("an unknown key is refused with the names that exist, and a character without a key is typed (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    const press = (key: string) =>
      browser.execute({ command: "keypress", args: { browserId: BROWSER_A, key } });
    await expect(press("Foo")).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/Unknown key "Foo".*ArrowDown.*F1-F24/) },
    });
    expect(browser.tab.inputEvents).toEqual([]);
    await expect(press("ㅁ")).resolves.toMatchObject({ ok: true, result: { key: "ㅁ" } });
    expect(browser.tab.insertedTexts).toEqual(["ㅁ"]);
    await expect(press("F5")).resolves.toMatchObject({
      ok: true,
      result: { effect: expect.stringContaining("browser_reload") },
    });
  });

  test("a key that would open a select's list on the owner's screen is not pressed (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focusedSelect = true;
    for (const key of ["ArrowDown", "Space", "Enter"]) {
      await expect(
        browser.execute({ command: "keypress", args: { browserId: BROWSER_A, key } }),
      ).resolves.toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("browser_select") },
      });
    }
    expect(browser.tab.inputEvents).toEqual([]);
  });

  test("a click that opens a file chooser names browser_upload and its ref (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    requireSnapshotRefs(await browser.snapshot());
    let released = false;
    Object.assign(browser.tab, {
      holdFileChoosers: async () => ({
        opened: () => ({ backendNodeId: 4 }),
        whenOpened: async () => null,
        release: () => {
          released = true;
        },
      }),
    });
    await expect(
      browser.execute({
        command: "click",
        args: {
          browserId: BROWSER_A,
          ref: "@e1",
          button: "left",
          doubleClick: false,
          modifiers: [],
        },
      }),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Use browser_upload with ref @e1") },
    });
    expect(released).toBe(true);
  });

  test("a stuck page is loaded again after its process was ended, unless another page is in it (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    const reload = () => browser.execute({ command: "reload", args: { browserId: BROWSER_A } });
    Object.assign(browser.tab, { restartIfStuck: async () => ({ kind: "restarted" }) });
    await expect(reload()).resolves.toMatchObject({ ok: true, result: { restarted: true } });
    // Shared: nothing is ended, and a page that is only busy still takes the reload.
    let scriptEnds = true;
    Object.assign(browser.tab, {
      restartIfStuck: async () => ({ kind: "shared", with: "tab other" }),
      answers: async () => scriptEnds,
    });
    browser.tab.navigationCommit = { url: "https://a.test/heavy" };
    const reloaded = await reload();
    expect(reloaded).toMatchObject({ ok: true, result: { url: "https://a.test/heavy" } });
    expect(reloaded).not.toHaveProperty("result.restarted");
    scriptEnds = false;
    await expect(reload()).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/also runs tab other.*browser_close_tab/) },
    });
    expect(browser.tab.actions).toEqual(["reload", "reload", "reload"]);
  });

  test("a reload never answers complete for a page that does not answer (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.navigationCommit = { url: "https://a.test/loop" };
    Object.assign(browser.tab, { answers: async () => false });
    await expect(
      browser.execute({ command: "reload", args: { browserId: BROWSER_A } }),
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("the page does not answer") },
    });
  });

  test("fill clears a rich-text editor with trusted input too", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.refIsContentEditable = true;

    requireSnapshotRefs(await browser.snapshot());
    await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "" },
    });

    expect(browser.tab.actions).toContain("select-contents");
    expect(browser.tab.insertedTexts).toEqual([""]);
  });

  test("fill with an empty string clears a ref through the regular fill path", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "" },
    });

    expect(action).toEqual({
      requestId: "req-fill",
      ok: true,
      result: { command: "fill", browserId: BROWSER_A, ref: "@e1" },
    });
    expect(containsScript(browser.tab, '"@e1"', 'const nextValue = "";')).toBe(true);
  });

  test("refs become stale after navigation changes the tab URL", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://a.test/next" },
    });
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e1" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: false,
      error: {
        code: "browser_stale_ref",
        message: "Browser element reference @e1 is stale. Take a new snapshot and try again.",
        retryable: false,
      },
    });
  });

  test("refs become stale when the same URL no longer contains the element", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    browser.tab.actionScriptResult = false;
    const fill = await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "Ada" },
    });

    expect(fill).toEqual({
      requestId: "req-fill",
      ok: false,
      error: {
        code: "browser_stale_ref",
        message: "Browser element reference @e1 is stale. Take a new snapshot and try again.",
        retryable: false,
      },
    });
  });

  test("click returns a retryable browser timeout when the ref never becomes actionable", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = { ok: false, reason: "timeout", detail: "disabled" };

    requireSnapshotRefs(await browser.snapshot());
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e2" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: false,
      error: {
        code: "browser_timeout",
        message:
          "Timed out waiting for browser element @e2 to become actionable (last check: disabled).",
        retryable: true,
      },
    });
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("click names the element covering the ref and how to recover", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = {
      ok: false,
      reason: "timeout",
      detail: 'covered by <div#overlay.cookie-banner "Cookie banner">',
    };

    requireSnapshotRefs(await browser.snapshot());
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e2" },
    });

    expect(click).toMatchObject({
      ok: false,
      error: {
        code: "browser_timeout",
        message:
          'Timed out waiting for browser element @e2 to become actionable (last check: covered by <div#overlay.cookie-banner "Cookie banner">). Dismiss or interact with the covering element first, then take a new snapshot.',
      },
    });
  });

  test("command failures include dialogs handled before the failure", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = { ok: false, reason: "timeout", detail: "disabled" };

    requireSnapshotRefs(await browser.snapshot());
    browser.tab.dialogOnScript = { needle: "performance.now()", type: "alert", message: "Hold on" };
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e2" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: false,
      error: {
        code: "browser_timeout",
        message:
          "Timed out waiting for browser element @e2 to become actionable (last check: disabled).",
        retryable: true,
      },
      dialogs: [
        {
          type: "alert",
          message: "Hold on",
          action: "accepted",
          timestamp: expect.any(Number),
        },
      ],
    });
  });

  describe("snapshot after an action, and settle (delta 104)", () => {
    test("a click with snapshot returns its effect and the settled page's snapshot", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e1", snapshot: true },
      });

      expect(click).toMatchObject({
        ok: true,
        result: { command: "click", browserId: BROWSER_A, ref: "@e1" },
        pageAfter: {
          command: "settle",
          browserId: BROWSER_A,
          settled: true,
          networkWatched: false,
          snapshot: {
            command: "snapshot",
            url: "https://a.test/form",
            snapshot: expect.stringContaining('textbox "Name" [ref=@e1]'),
          },
        },
      });
      expect(click).not.toHaveProperty("openDialog");
    });

    test("a click that opens a confirm returns at once with openDialog and no page", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());
      browser.tab.dialogOnScript = {
        needle: "performance.now()",
        type: "confirm",
        message: "저장하시겠습니까?",
      };
      const startedAt = Date.now();

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e1", snapshot: true },
      });

      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(click).toEqual({
        requestId: "req-click",
        ok: true,
        result: { command: "click", browserId: BROWSER_A, ref: "@e1" },
        openDialog: {
          browserId: BROWSER_A,
          type: "confirm",
          message: "저장하시겠습니까?",
          openedAt: expect.any(Number),
          expiresAt: expect.any(Number),
        },
      });
    });

    test("a click that opens a confirm does not wait for the blocked page to stop watching (delta 182)", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());
      const released: string[] = [];
      let watchers = 0;
      // As TabNetworkCapture behind a page blocked by its dialog: Network.disable never answers.
      Object.assign(browser.tab, {
        getNetworkCapture: () => ({
          trackInflightRequests: async () => {
            watchers += 1;
            return {
              inflight: () => 0,
              requests: () => ({
                waiting: 0,
                longOpen: 0,
                sent: 0,
                earlierBackground: 0,
              }),
              lost: () => false,
              release: () => {
                released.push(browser.tab.pageDialogs.current() ? "while open" : "after");
                return new Promise<void>(() => undefined);
              },
            };
          },
        }),
      });
      browser.tab.dialogOnScript = { needle: "performance.now()", type: "confirm", message: "Go?" };
      const startedAt = Date.now();

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e1", snapshot: true },
      });

      expect(Date.now() - startedAt).toBeLessThan(500);
      expect(click).toMatchObject({ ok: true, openDialog: { type: "confirm", message: "Go?" } });
      expect(browser.tab.pageDialogs.current()).toMatchObject({ holder: "agent" });
      // The watch outlives the click, so the answer's requests are seen from the start.
      expect(released).toEqual([]);

      const answered = await browser.execute({
        command: "handle_dialog",
        args: { browserId: BROWSER_A, accept: true, snapshot: true },
      });
      expect(answered).toMatchObject({ ok: true, pageAfter: { settled: true } });
      expect(answered.ok ? answered.pageAfter : null).not.toHaveProperty("networkWatched");
      expect(watchers).toBe(2);
      expect(released).toEqual(["after", "after"]);
    });

    test("a click that showed no effect is watched longer for its first sign (delta 182)", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());
      const settledIn = async (effect: unknown) => {
        browser.tab.inputProbeEffect = effect;
        const click = await browser.execute({
          command: "click",
          args: { browserId: BROWSER_A, ref: "@e1", snapshot: true },
        });
        return click.ok ? (click.pageAfter?.elapsedMs ?? 0) : 0;
      };

      expect(await settledIn({ kind: "text" })).toBeLessThan(800);
      expect(await settledIn({ kind: "none" })).toBeGreaterThanOrEqual(1_450);
    });

    test("a failed action returns its failure and no page", async () => {
      const browser = new BrowserAutomationHarness();

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e9", snapshot: true },
      });

      expect(click).toEqual({
        requestId: "req-click",
        ok: false,
        error: {
          code: "browser_stale_ref",
          message: "Browser element reference @e9 is stale. Take a new snapshot and try again.",
          retryable: false,
        },
      });
    });

    test("navigate with snapshot reads the new document after it settles", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();

      const result = await browser.execute({
        command: "navigate",
        args: { browserId: BROWSER_A, url: "https://example.com/next", snapshot: true },
      });

      expect(result).toMatchObject({
        ok: true,
        result: { command: "navigate", url: "https://example.com/next" },
        pageAfter: {
          settled: true,
          snapshot: { url: "https://example.com/next", stats: { refCount: 5 } },
        },
      });
    });

    test("settle answers settled, or not settled at its deadline with what kept it busy", async () => {
      const browser = new BrowserAutomationHarness();

      expect(
        await browser.execute({ command: "settle", args: { browserId: BROWSER_A } }),
      ).toMatchObject({
        ok: true,
        result: { command: "settle", browserId: BROWSER_A, settled: true },
      });

      browser.tab.settleState = { quietMs: 0, readyState: "complete" };
      const busy = await browser.execute({
        command: "settle",
        args: { browserId: BROWSER_A, timeoutMs: 300 },
      });
      expect(busy).toMatchObject({
        ok: true,
        result: { command: "settle", settled: false, domChangedMsAgo: 0 },
      });
      expect(busy.ok ? busy.result : null).not.toHaveProperty("snapshot");
    });

    test("a page that never settles still answers the action with its snapshot at the bound", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      browser.tab.settleState = { quietMs: 0, readyState: "complete" };

      const result = await browser.execute({
        command: "reload",
        args: { browserId: BROWSER_A, snapshot: true },
      });

      expect(result).toMatchObject({
        ok: true,
        result: { command: "reload" },
        pageAfter: {
          settled: false,
          elapsedMs: expect.any(Number),
          snapshot: { command: "snapshot" },
        },
      });
    }, 10_000);
  });

  describe("page dialogs (delta 93)", () => {
    test("a confirm a click opens is held: the click returns at once with openDialog", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());
      browser.tab.dialogOnScript = {
        needle: "performance.now()",
        type: "confirm",
        message: "저장하시겠습니까?",
      };

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e1" },
      });

      expect(click).toEqual({
        requestId: "req-click",
        ok: true,
        result: { command: "click", browserId: BROWSER_A, ref: "@e1" },
        openDialog: {
          browserId: BROWSER_A,
          type: "confirm",
          message: "저장하시겠습니까?",
          openedAt: expect.any(Number),
          expiresAt: expect.any(Number),
        },
      });
      expect(browser.tab.pageDialogs.current()).toMatchObject({ holder: "agent" });
    });

    test("while it is held, a tool that needs the page is refused at once; navigate dismisses it", async () => {
      const browser = new BrowserAutomationHarness();
      // An agent used the tab a moment ago, so the dialog waits for it.
      browser.tab.agentDriven = true;
      browser.tab.pageDialogs.handleOpening({ type: "confirm", message: "Leave?" }, ignoreAnswer);

      const started = Date.now();
      const snapshot = await browser.snapshot();
      expect(Date.now() - started).toBeLessThan(500);
      expect(snapshot).toMatchObject({
        ok: false,
        error: {
          code: "browser_denied",
          message: expect.stringContaining("browser_handle_dialog"),
          retryable: true,
        },
        openDialog: { type: "confirm", message: "Leave?" },
      });

      const navigated = await browser.execute({
        command: "navigate",
        args: { browserId: BROWSER_A, url: "https://a.test/next" },
      });
      expect(navigated).toMatchObject({
        ok: true,
        dialogs: [{ type: "confirm", action: "dismissed", reason: "page_left" }],
      });
      expect(browser.tab.loadedUrls).toContain("https://a.test/next");
      expect(browser.tab.pageDialogs.current()).toBeNull();
    });

    test("logs still answer while a confirm is held, and report it", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.agentDriven = true;
      browser.tab.consoleMessages = [{ level: "info", message: "hello", timestamp: 1 }];
      browser.tab.pageDialogs.handleOpening({ type: "confirm", message: "Keep?" }, ignoreAnswer);

      const logs = await browser.execute({
        command: "logs",
        args: { browserId: BROWSER_A, maxEntries: 50 },
      });

      expect(logs).toMatchObject({
        ok: true,
        result: { command: "logs" },
        openDialog: { type: "confirm", message: "Keep?" },
      });
    });

    test("an evaluate stopped by a held confirm has no value and says so", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.dialogOnScript = { needle: "", type: "confirm", message: "Sure?" };

      const evaluated = await browser.execute({
        command: "evaluate",
        args: { browserId: BROWSER_A, function: "() => confirm('Sure?')" },
      });

      expect(evaluated).toMatchObject({
        ok: false,
        error: { code: "browser_denied", message: expect.stringContaining("has no result") },
        openDialog: { type: "confirm", message: "Sure?" },
      });
    });

    test("browser_handle_dialog answers the held dialog and reports a follow-up alert", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.agentDriven = true;
      const answers: Array<[boolean, string]> = [];
      const pageRunsOn = (accept: boolean, text: string) => {
        answers.push([accept, text]);
        // The page runs on and shows an alert.
        browser.tab.pageDialogs.handleOpening({ type: "alert", message: "Thanks" }, ignoreAnswer);
      };
      browser.tab.pageDialogs.handleOpening(
        { type: "prompt", message: "name?", defaultValue: "Ada" },
        pageRunsOn,
      );

      const answered = await browser.execute({
        command: "handle_dialog",
        args: { browserId: BROWSER_A, accept: true, promptText: "x" },
      });

      expect(answers).toEqual([[true, "x"]]);
      expect(answered).toEqual({
        requestId: "req-handle_dialog",
        ok: true,
        result: {
          command: "handle_dialog",
          browserId: BROWSER_A,
          answered: {
            type: "prompt",
            message: "name?",
            defaultValue: "Ada",
            action: "accepted",
            promptText: "x",
            timestamp: expect.any(Number),
          },
        },
        dialogs: [
          { type: "alert", message: "Thanks", action: "accepted", timestamp: expect.any(Number) },
        ],
      });

      const nothingOpen = await browser.execute({
        command: "handle_dialog",
        args: { browserId: BROWSER_A, accept: true },
      });
      expect(nothingOpen).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining("No dialog is open") },
      });
    });

    test("a pre-armed click answers the confirm it opens in the same call", async () => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      requireSnapshotRefs(await browser.snapshot());
      browser.tab.dialogOnScript = {
        needle: "performance.now()",
        type: "confirm",
        message: "Save?",
      };

      const click = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e1", dialog: "accept" },
      });

      expect(click).toEqual({
        requestId: "req-click",
        ok: true,
        result: { command: "click", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
        dialogs: [
          { type: "confirm", message: "Save?", action: "accepted", timestamp: expect.any(Number) },
        ],
      });
      expect(browser.tab.pageDialogs.current()).toBeNull();
    });
  });

  test("wait resolves when the explicit tab contains the requested text", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.bodyText = "Ready";

    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, text: "Ready", timeoutMs: 100 },
    });

    expect(result).toEqual({
      requestId: "req-wait",
      ok: true,
      result: { command: "wait", browserId: BROWSER_A, matched: "text" },
    });
  });

  // Delta 129: the daemon passes browser_wait's `function` and `condition` aliases on as
  // script; this runs the real page script, so both an expression and a function source
  // (and the async function a body becomes) are evaluated, not only renamed.
  test("wait script accepts an expression, a function source, or an async function body", async () => {
    for (const [script, readyState, matched] of [
      ["document.readyState === 'complete'", "complete", true],
      ["() => document.readyState === 'complete'", "complete", true],
      ["async () => {\nreturn document.readyState === 'complete'\n}", "complete", true],
      ["() => document.readyState === 'complete'", "loading", false],
      ["document.readyState === 'complete'", "loading", false],
    ] as const) {
      const browser = new BrowserAutomationHarness();
      const tabScript = browser.tab.executeJavaScript.bind(browser.tab);
      browser.tab.executeJavaScript = async (code: string) =>
        code.includes("__PASEO_BROWSER_WAIT_SCRIPT__")
          ? runInNewContext(code, { document: { readyState } })
          : tabScript(code);

      const result = await browser.execute({
        command: "wait",
        args: { browserId: BROWSER_A, script, timeoutMs: 1 },
      });

      expect(result, `${script} with readyState ${readyState}`).toMatchObject(
        matched
          ? { ok: true, result: { command: "wait", browserId: BROWSER_A, matched: "script" } }
          : { ok: false, error: { code: "browser_timeout" } },
      );
    }
  });

  test("wait returns a retryable timeout when text never appears", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.bodyText = "Still loading";

    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, text: "Ready", timeoutMs: 1 },
    });

    expect(result).toEqual({
      requestId: "req-wait",
      ok: false,
      error: {
        code: "browser_timeout",
        message: "Timed out waiting for browser text: Ready",
        retryable: true,
      },
    });
  });

  test("type writes trusted text into a ref", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "type",
      args: { browserId: BROWSER_A, ref: "@e1", text: "Ada" },
    });

    expect(action).toEqual({
      requestId: "req-type",
      ok: true,
      result: { command: "type", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
    });
    expect(browser.tab.insertedTexts).toEqual(["Ada"]);
    expect(browser.tab.debugCommands.map((entry) => entry.command)).toEqual([
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
    ]);
  });

  test("text without a ref never goes into a field that lost the focus (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.focusWithoutText = 'button "box"';
    const type = (text: string) =>
      browser.execute({ command: "type", args: { browserId: BROWSER_A, text } });

    expect(await type("zz")).toMatchObject({
      ok: true,
      result: { keysTo: 'the focused button "box"' },
    });
    expect(browser.tab.inputEvents).toHaveLength(6);
    const refusal = {
      ok: false,
      error: { message: expect.stringMatching(/^Nothing was typed: the focused button "box"/) },
    };
    expect(await type("z한")).toMatchObject(refusal);
    expect(
      await browser.execute({ command: "keypress", args: { browserId: BROWSER_A, key: "ㅁ" } }),
    ).toMatchObject(refusal);
    browser.tab.focusWithoutText = { dateType: "date" };
    expect(await type("2026-12-31")).toMatchObject({
      error: {
        message: expect.stringMatching(/date field.*browser_fill \(value like 2026-12-31\)/),
      },
    });
    expect(browser.tab.inputEvents).toHaveLength(6);
    expect(browser.tab.insertedTexts).toEqual([]);
  });

  test("background type keeps text targeted to the browser without physical mouse input", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "type",
      args: { browserId: BROWSER_A, ref: "@e1", text: "background text" },
    });

    expect(action).toEqual({
      requestId: "req-type",
      ok: true,
      result: { command: "type", browserId: BROWSER_A, ref: "@e1", x: 40, y: 30 },
    });
    expect(browser.tab.insertedTexts).toEqual(["background text"]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("background keypress focuses its browser target without physical mouse input", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.keypressTargetEditable = true;
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, ref: "@e1", key: "Enter" },
    });

    expect(action).toEqual({
      requestId: "req-keypress",
      ok: true,
      result: { command: "keypress", browserId: BROWSER_A, key: "Enter", ref: "@e1", x: 40, y: 30 },
    });
    expect(browser.tab.inputEvents).toEqual([
      { type: "keyDown", keyCode: "Enter", skipIfUnhandled: true },
      { type: "char", keyCode: "Enter", skipIfUnhandled: true },
      { type: "keyUp", keyCode: "Enter", skipIfUnhandled: true },
    ]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("background remote tap, text, and key input stay scoped to the browser", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;

    const tap = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "tap", x: 12, y: 24 } },
    });
    const text = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "text", text: "remote text" } },
    });
    const key = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "key", key: "Enter" } },
    });

    for (const [requestId, result] of [
      ["req-stream_input", tap],
      ["req-stream_input", text],
      ["req-stream_input", key],
    ]) {
      expect(result).toEqual({
        requestId,
        ok: true,
        result: { command: "stream_input", browserId: BROWSER_A },
      });
    }
    expect(browser.tab.actions).toContain("focus-isolated-click");
    expect(browser.tab.insertedTexts).toEqual(["remote text"]);
    expect(browser.tab.inputEvents).toEqual([
      { type: "keyDown", keyCode: "Enter", skipIfUnhandled: true },
      { type: "char", keyCode: "Enter", skipIfUnhandled: true },
      { type: "keyUp", keyCode: "Enter", skipIfUnhandled: true },
    ]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("remote tap reports the page's focused field so the phone can raise its keyboard", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.streamFocus = { editable: true, multiline: false, inputType: "search" };

    const tap = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "tap", x: 12, y: 24 } },
    });
    browser.tab.streamFocus = { editable: false };
    const text = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "text", text: "ㅎ" } },
    });

    expect(tap).toEqual({
      requestId: "req-stream_input",
      ok: true,
      result: {
        command: "stream_input",
        browserId: BROWSER_A,
        focus: { editable: true, multiline: false, inputType: "search" },
      },
    });
    expect(text).toEqual({
      requestId: "req-stream_input",
      ok: true,
      result: { command: "stream_input", browserId: BROWSER_A, focus: { editable: false } },
    });
  });

  test("remote tap is trusted Chromium input while the owner is away from the Mac", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.registry.hostWindowFocused = false;

    const tap = await browser.execute({
      command: "stream_input",
      args: { browserId: BROWSER_A, input: { kind: "tap", x: 12, y: 24 } },
    });

    expect(tap).toEqual({
      requestId: "req-stream_input",
      ok: true,
      result: { command: "stream_input", browserId: BROWSER_A },
    });
    expect(browser.tab.actions).not.toContain("focus-isolated-click");
    expect(browser.tab.debugCommands.map((entry) => entry.command)).toEqual([
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
    ]);
  });

  test("keypress dispatches a trusted key to the focused element when ref is omitted", async () => {
    const browser = new BrowserAutomationHarness();

    const action = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, key: "Enter" },
    });

    expect(action).toEqual({
      requestId: "req-keypress",
      ok: true,
      result: { command: "keypress", browserId: BROWSER_A, key: "Enter" },
    });
    expect(browser.tab.inputEvents).toEqual([
      {
        type: "keyDown",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
      {
        type: "char",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
      {
        type: "keyUp",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
    ]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("Enter without a ref reports what it did to the focused element (delta 182)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.inputProbeEffect = { kind: "content", near: true };

    const enter = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, key: "Enter" },
    });
    const arrow = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, key: "ArrowDown" },
    });

    expect(enter).toMatchObject({ result: { effect: "content changed near the element" } });
    expect(arrow.ok ? arrow.result : null).not.toHaveProperty("effect");
    expect(browser.tab.inputEvents.filter((event) => event.type === "char")).toHaveLength(1);
  });

  test("keypress focuses a non-editable ref without clicking before the trusted key", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.rejectEditableActionability = true;

    requireSnapshotRefs(await browser.snapshot());
    const action = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, ref: "@e4", key: "Enter" },
    });

    expect(action).toEqual({
      requestId: "req-keypress",
      ok: true,
      result: { command: "keypress", browserId: BROWSER_A, key: "Enter", ref: "@e4", x: 40, y: 30 },
    });
    expect(containsScript(browser.tab, "element.focus({ preventScroll: true })")).toBe(true);
    expect(browser.tab.inputEvents).toEqual([
      {
        type: "keyDown",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
      {
        type: "char",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
      {
        type: "keyUp",
        keyCode: "Enter",
        skipIfUnhandled: true,
      },
    ]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("keypress reports unsupported when focusing an editable ref requires unavailable CDP", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.keypressTargetEditable = true;

    requireSnapshotRefs(await browser.snapshot());
    Object.defineProperty(browser.tab, "sendDebugCommand", { value: undefined });

    await expect(
      browser.execute({
        command: "keypress",
        args: { browserId: BROWSER_A, ref: "@e1", key: "Enter" },
      }),
    ).resolves.toEqual({
      requestId: "req-keypress",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_keypress requires trusted browser input",
        retryable: false,
      },
    });
    expect(browser.tab.inputEvents).toEqual([]);
  });

  test("navigate loads the requested HTTP URL in the explicit tab", async () => {
    const browser = new BrowserAutomationHarness();

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://example.com/next" },
    });

    expect(result).toEqual({
      requestId: "req-navigate",
      ok: true,
      result: { command: "navigate", browserId: BROWSER_A, url: "https://example.com/next" },
    });
    expect(browser.tab.loadedUrls).toEqual(["https://example.com/next"]);
  });

  test("navigate reports the committed URL and its HTTP status", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.navigationCommit = {
      url: "https://example.com/gone/",
      response: { httpStatus: 404, httpStatusText: "Not Found" },
    };

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://example.com/gone" },
    });

    expect(result).toEqual({
      requestId: "req-navigate",
      ok: true,
      result: {
        command: "navigate",
        browserId: BROWSER_A,
        url: "https://example.com/gone/",
        httpStatus: 404,
        httpStatusText: "Not Found",
      },
    });
    expect(browser.tab.navigationListener).toBeNull();
  });

  test("back waits for the history commit and reports its status", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.loading = true;

      const pending = browser.execute({ command: "back", args: { browserId: BROWSER_A } });
      await vi.advanceTimersByTimeAsync(100);
      browser.tab.navigationListener?.("https://a.test/list", {
        httpStatus: 200,
        httpStatusText: "",
      });
      await vi.advanceTimersByTimeAsync(30);

      await expect(pending).resolves.toEqual({
        requestId: "req-back",
        ok: true,
        result: {
          command: "back",
          browserId: BROWSER_A,
          url: "https://a.test/list",
          httpStatus: 200,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    { name: "commits", commits: true, answer: { ok: true, result: { matched: "load" } } },
    {
      name: "ends without a page",
      commits: false,
      answer: {
        ok: false,
        error: {
          message:
            "The navigation to https://a.test/next ended without a new page (a download or an empty answer); the tab still shows the previous page.",
        },
      },
    },
  ])(
    "wait load follows a navigation that is still pending: it $name (delta 176)",
    async ({ commits, answer }) => {
      vi.useFakeTimers();
      try {
        const browser = new BrowserAutomationHarness();
        browser.tab.loading = true;
        Object.assign(browser.tab, {
          getLoadingInfo: () => ({
            loadingForMs: 5_000,
            url: "https://a.test/next",
            pendingUrl: "https://a.test/next",
          }),
        });
        const pending = browser.execute({
          command: "wait",
          args: { browserId: BROWSER_A, load: "load", timeoutMs: 20_000 },
        });
        await vi.advanceTimersByTimeAsync(2_000);
        if (commits) browser.tab.navigationListener?.("https://a.test/next");
        await vi.advanceTimersByTimeAsync(100);
        browser.tab.loading = false;
        await vi.advanceTimersByTimeAsync(100);
        await expect(pending).resolves.toMatchObject(answer);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  test("reload that never commits returns without a status once loading stops", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.loading = true;

      const pending = browser.execute({ command: "reload", args: { browserId: BROWSER_A } });
      await vi.advanceTimersByTimeAsync(100);
      browser.tab.loading = false;
      await vi.advanceTimersByTimeAsync(30);

      await expect(pending).resolves.toEqual({
        requestId: "req-reload",
        ok: true,
        result: { command: "reload", browserId: BROWSER_A },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("navigate denies non-http URLs before loading the explicit tab", async () => {
    const browser = new BrowserAutomationHarness();

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "file:///tmp/secret.txt" },
    });

    expect(result).toEqual({
      requestId: "req-navigate",
      ok: false,
      error: {
        code: "browser_denied",
        message: "Browser navigation only supports http and https URLs.",
        retryable: false,
      },
    });
    expect(browser.tab.loadedUrls).toEqual([]);
  });

  test("navigation actions dispatch to the explicit tab", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.canNavigateForward = true;

    const back = await executeAutomationCommand(
      automationRequest(
        { command: "back", args: { browserId: BROWSER_A } },
        { requestId: "req-back" },
      ),
      browser.registry,
    );
    const forward = await executeAutomationCommand(
      automationRequest(
        { command: "forward", args: { browserId: BROWSER_A } },
        { requestId: "req-forward" },
      ),
      browser.registry,
    );
    const reload = await executeAutomationCommand(
      automationRequest(
        { command: "reload", args: { browserId: BROWSER_A } },
        { requestId: "req-reload" },
      ),
      browser.registry,
    );

    expect(back).toEqual({
      requestId: "req-back",
      ok: true,
      result: { command: "back", browserId: BROWSER_A },
    });
    expect(forward).toEqual({
      requestId: "req-forward",
      ok: true,
      result: { command: "forward", browserId: BROWSER_A },
    });
    expect(reload).toEqual({
      requestId: "req-reload",
      ok: true,
      result: { command: "reload", browserId: BROWSER_A },
    });
    expect(browser.tab.actions).toEqual(["back", "forward", "reload"]);
  });

  test("back and forward fail when the tab has no matching history entry", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.canNavigateBack = false;
    browser.tab.canNavigateForward = false;

    const back = await browser.execute({
      command: "back",
      args: { browserId: BROWSER_A },
    });
    const forward = await browser.execute({
      command: "forward",
      args: { browserId: BROWSER_A },
    });

    expect(back).toEqual({
      requestId: "req-back",
      ok: false,
      error: {
        code: "browser_denied",
        message: "There is nothing to go back to.",
        retryable: false,
      },
    });
    expect(forward).toEqual({
      requestId: "req-forward",
      ok: false,
      error: {
        code: "browser_denied",
        message: "There is nothing to go forward to.",
        retryable: false,
      },
    });
    expect(browser.tab.actions).toEqual([]);
  });

  test("resize applies the requested device emulation and reports it", async () => {
    const browser = new BrowserAutomationHarness();
    const requests: unknown[] = [];
    browser.tab.setDeviceEmulation = async (request) => {
      requests.push(request);
      return { mobile: true, userAgent: "Android UA", deviceScaleFactor: 3 };
    };

    const result = await browser.execute({
      command: "resize",
      args: { browserId: BROWSER_A, width: 390, height: 844, mobile: true },
    });

    expect(requests).toEqual([{ mobile: true }]);
    expect(result).toEqual({
      requestId: "req-resize",
      ok: true,
      result: {
        command: "resize",
        browserId: BROWSER_A,
        width: 390,
        height: 844,
        emulation: { mobile: true, userAgent: "Android UA", deviceScaleFactor: 3 },
      },
    });
  });

  test.each([
    {
      command: { command: "close_tab", args: { browserId: BROWSER_A } },
      message: "browser_close_tab is handled by the app runtime.",
    },
  ] satisfies Array<{ command: BrowserAutomationCommand; message: string }>)(
    "$command.command is app-runtime owned",
    async ({ command, message }) => {
      const browser = new BrowserAutomationHarness();

      await expect(browser.execute(command)).resolves.toEqual({
        requestId: `req-${command.command}`,
        ok: false,
        error: {
          code: "browser_unsupported",
          message,
          retryable: false,
        },
      });
    },
  );

  test("logs returns bounded console messages and network entries from the explicit tab", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.consoleMessages = [
      { level: "debug", message: "boot", timestamp: 1 },
      { level: "info", message: "ready", source: "console", line: 3, timestamp: 2 },
    ];
    browser.tab.networkEntries = [
      { url: "https://a.test/ignored", startTime: 1, duration: 2 },
      {
        url: "https://a.test/app.js",
        method: "GET",
        status: 200,
        type: "script",
        startTime: 3,
        duration: 4,
        transferSize: 123,
      },
    ];

    const result = await browser.execute({
      command: "logs",
      args: { browserId: BROWSER_A, maxEntries: 1 },
    });

    expect(result).toEqual({
      requestId: "req-logs",
      ok: true,
      result: {
        command: "logs",
        browserId: BROWSER_A,
        console: [{ level: "info", message: "ready", source: "console", line: 3, timestamp: 2 }],
        network: [
          {
            url: "https://a.test/app.js",
            method: "GET",
            status: 200,
            type: "script",
            startTime: 3,
            duration: 4,
            transferSize: 123,
          },
        ],
      },
    });
  });

  test("logs level keeps that severity and above", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.consoleMessages = [
      { level: "debug", message: "d", timestamp: 1 },
      { level: "info", message: "i", timestamp: 2 },
      { level: "warning", message: "w", timestamp: 3 },
      { level: "error", message: "e", timestamp: 4, previousPage: true },
    ];

    const result = await browser.execute({
      command: "logs",
      args: { browserId: BROWSER_A, maxEntries: 50, level: "warning" },
    });

    expect(result.ok && result.result.command === "logs" ? result.result.console : []).toEqual([
      { level: "warning", message: "w", timestamp: 3 },
      { level: "error", message: "e", timestamp: 4, previousPage: true },
    ]);
  });

  test("navigate reports success when a later navigation superseded a committed load", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.navigationCommit = {
      url: "https://example.com/files/F1/",
      response: { httpStatus: 200, httpStatusText: "OK" },
    };
    browser.tab.loadUrlError = new Error(
      "ERR_ABORTED (-3) loading 'https://example.com/files/F1/'",
    );

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://example.com/files/F1/" },
    });

    expect(result).toEqual({
      requestId: "req-navigate",
      ok: true,
      result: {
        command: "navigate",
        browserId: BROWSER_A,
        url: "https://example.com/files/F1/",
        httpStatus: 200,
        httpStatusText: "OK",
      },
    });
  });

  test("navigate keeps a non-abort load error a failure even after a commit", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.navigationCommit = { url: "https://example.com/a" };
    browser.tab.loadUrlError = new Error(
      "ERR_CONNECTION_RESET (-101) loading 'https://example.com/a'",
    );

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://example.com/a" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("ERR_CONNECTION_RESET") },
    });
  });

  test("navigate explains an aborted load with no commit and reports where the tab ended up", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.loadUrlError = new Error(
      "ERR_ABORTED (-3) loading 'https://example.com/login?token=abc'",
    );

    const result = await browser.execute({
      command: "navigate",
      args: { browserId: BROWSER_A, url: "https://example.com/login?token=abc" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: expect.stringContaining("superseded by a redirect"),
      },
    });
  });

  test("evaluate reports a navigation that destroyed the page function", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.evaluateHangs = true;

      const pending = browser.execute({
        command: "evaluate",
        args: { browserId: BROWSER_A, function: "async () => { location.reload(); await 0; }" },
      });
      await vi.advanceTimersByTimeAsync(10);
      browser.tab.navigationListener?.("http://localhost:3000/next");
      await vi.advanceTimersByTimeAsync(300);

      await expect(pending).resolves.toMatchObject({
        ok: false,
        error: {
          code: "browser_unknown_error",
          message: expect.stringContaining("navigated to http://localhost:3000/next"),
        },
      });
      expect(browser.tab.navigationListener).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("evaluate reports a slow page function before the broker gives up", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.evaluateHangs = true;

      const pending = browser.execute({
        command: "evaluate",
        args: { browserId: BROWSER_A, function: "() => new Promise(() => {})" },
      });
      await vi.advanceTimersByTimeAsync(14_000);

      await expect(pending).resolves.toMatchObject({
        ok: false,
        error: {
          code: "browser_timeout",
          message: expect.stringContaining("did not return within 14s"),
          retryable: true,
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  test("evaluate returns primitive JSON from the page context", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.evaluateScriptResult = { ok: true, resultJson: "42" };

    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 42" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_A,
        resultJson: "42",
        truncated: false,
      },
    });
    expect(containsScript(browser.tab, "__PASEO_BROWSER_EVALUATE__", "() => 42")).toBe(true);
  });

  test("evaluate inlines the function instead of eval, so CSP and Trusted Types pages run it", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.evaluateScriptResult = { ok: true, resultJson: '"t"' };

    await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => document.title // trailing comment" },
    });

    const script = browser.tab.scripts.find((code) => code.includes("__PASEO_BROWSER_EVALUATE__"));
    expect(script).toContain("const userFunction = (() => document.title // trailing comment\n");
    expect(script).not.toContain("eval)(");
    // The inlined script must itself parse, comment and all.
    expect(() => new Function(`return ${script}`)).not.toThrow();
  });

  test("evaluate reports a syntax error without injecting anything", async () => {
    const browser = new BrowserAutomationHarness();

    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => { return 1" },
    });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.error.message).toMatch(
      /^browser_evaluate function has a syntax error: /,
    );
    expect(containsScript(browser.tab, "__PASEO_BROWSER_EVALUATE__", "return 1")).toBe(false);
  });

  test("evaluate returns object JSON from the page context", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.evaluateScriptResult = {
      ok: true,
      resultJson: '{"title":"Fixture","ready":true}',
    };

    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => ({ title: document.title, ready: true })" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_A,
        resultJson: '{"title":"Fixture","ready":true}',
        truncated: false,
      },
    });
  });

  test("evaluate passes the resolved ref element as the first argument", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.evaluateScriptResult = { ok: true, resultJson: '"Name"' };

    requireSnapshotRefs(await browser.snapshot());
    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, ref: "@e1", function: "(element) => element.name" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_A,
        resultJson: '"Name"',
        truncated: false,
      },
    });
    expect(
      containsScript(browser.tab, '"@e1"', "Symbol.for('paseo.browser-automation')]?.resolve"),
    ).toBe(true);
  });

  test("evaluate returns stale ref when the target ref cannot be resolved", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();

    requireSnapshotRefs(await browser.snapshot());
    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, ref: "@e9", function: "(element) => element.name" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: false,
      error: {
        code: "browser_stale_ref",
        message: "Browser element reference @e9 is stale. Take a new snapshot and try again.",
        retryable: false,
      },
    });
  });

  test("evaluate converts thrown page code into a bounded unknown error", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.evaluateScriptResult = { error: `${"x".repeat(2_100)}boom` };

    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => { throw new Error('boom'); }" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: false,
      error: {
        code: "browser_unknown_error",
        message: "x".repeat(2_000),
        retryable: false,
      },
    });
  });

  test("evaluate returns oversized results with explicit truncation", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.evaluateScriptResult = { ok: true, resultJson: "x".repeat(80_010) };

    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 'large'" },
    });

    expect(result).toEqual({
      requestId: "req-evaluate",
      ok: true,
      result: {
        command: "evaluate",
        browserId: BROWSER_A,
        resultJson: JSON.stringify("x".repeat(79_000)),
        truncated: true,
      },
    });
    if (!result.ok) {
      throw new Error("Expected evaluate to succeed");
    }
    expect(JSON.parse(result.result.resultJson)).toBe("x".repeat(79_000));
  });

  test("evaluate caps oversized results inside the page script", async () => {
    const browser = new BrowserAutomationHarness();

    await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 'large'" },
    });

    expect(
      containsScript(browser.tab, "__PASEO_BROWSER_EVALUATE__", "resultJson.length <= 80000"),
    ).toBe(true);
    expect(containsScript(browser.tab, "resultJson.slice(0, 79000)")).toBe(true);
  });

  test("screenshot captures the painted viewport", async () => {
    const browser = new BrowserAutomationHarness();

    const result = await browser.execute({
      command: "screenshot",
      args: { browserId: BROWSER_A },
    });

    expect(result).toEqual({
      requestId: "req-screenshot",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_A,
        mimeType: "image/png",
        dataBase64: "iVBORwECAw==",
        width: 640,
        height: 480,
      },
    });
    expect(browser.tab.capturedViewports).toEqual([{ stayHidden: false }]);
    expect(browser.tab.actions).toEqual(["invalidate", "capture"]);
  });

  test("screenshot waits for paint and captures while the tab produces frames", async () => {
    const browser = new BrowserAutomationHarness();
    const depthAtCapture: number[] = [];
    const capturePage = browser.tab.capturePage.bind(browser.tab);
    browser.tab.capturePage = async (options) => {
      depthAtCapture.push(browser.tab.frameProductionDepth);
      return capturePage(options);
    };

    await browser.execute({ command: "screenshot", args: { browserId: BROWSER_A } });

    expect(depthAtCapture).toEqual([1]);
    expect(browser.tab.frameProductionDepth).toBe(0);
    expect(browser.tab.scripts.some((script) => script.includes("requestAnimationFrame"))).toBe(
      true,
    );
  });

  test("a picture that misses part of the tab fails instead of being returned cut (delta 190)", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.viewportSize = [640, 900, 1, 1];
      const shot = browser.execute({ command: "screenshot", args: { browserId: BROWSER_A } });
      await vi.advanceTimersByTimeAsync(2_100);
      await expect(shot).resolves.toMatchObject({
        ok: false,
        error: {
          code: "screenshot_no_frame",
          message: expect.stringContaining("only 640x480 of the tab's 640x900 pixels were drawn"),
          retryable: true,
        },
      });
      // A phone page shown small, and a page on a high-density display, are whole.
      for (const viewport of [
        [1280, 960, 0.5, 1],
        [320, 240, 1, 2],
      ]) {
        browser.tab.viewportSize = viewport;
        await expect(
          browser.execute({ command: "screenshot", args: { browserId: BROWSER_A } }),
        ).resolves.toMatchObject({ ok: true });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a full page longer than its picture says where the picture ends (delta 190)", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.pageCut = { pageHeight: 30_000, shownHeight: 26_214, reason: "too_tall" };
    await expect(
      browser.execute({ command: "screenshot", args: { browserId: BROWSER_A, fullPage: true } }),
    ).resolves.toMatchObject({ ok: true, result: { pageCut: browser.tab.pageCut } });
  });

  test("screenshot returns no-frame when the viewport never paints", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.captureNeverPaints = true;

      const resultPromise = browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A },
      });
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(resultPromise).resolves.toEqual({
        requestId: "req-screenshot",
        ok: false,
        error: {
          code: "screenshot_no_frame",
          message: "The tab has not painted yet. Retry the screenshot.",
          retryable: true,
        },
      });
      expect(browser.tab.actions).toEqual(["invalidate", "capture"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("screenshot surfaces ordinary viewport capture errors", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.captureThrows = true;

    await expect(
      browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A },
      }),
    ).rejects.toThrow("capture failed");

    expect(browser.tab.actions).toEqual(["invalidate", "capture"]);
  });

  test("screenshot retries UnknownVizError until the first viewport frame appears", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.captureErrorMessage = "UnknownVizError";
      browser.tab.viewportCaptureFailuresBeforeSuccess = 2;

      const resultPromise = browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A },
      });
      await vi.advanceTimersByTimeAsync(400);

      await expect(resultPromise).resolves.toEqual({
        requestId: "req-screenshot",
        ok: true,
        result: {
          command: "screenshot",
          browserId: BROWSER_A,
          mimeType: "image/png",
          dataBase64: "iVBORwECAw==",
          width: 640,
          height: 480,
        },
      });
      expect(browser.tab.capturedViewports).toHaveLength(3);
      expect(browser.tab.actions).toEqual([
        "invalidate",
        "capture",
        "invalidate",
        "capture",
        "invalidate",
        "capture",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("screenshot returns no-frame after UnknownVizError spends the retry budget", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.captureThrows = true;
      browser.tab.captureErrorMessage = "UnknownVizError";

      const resultPromise = browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A },
      });
      await vi.advanceTimersByTimeAsync(5_000);

      await expect(resultPromise).resolves.toEqual({
        requestId: "req-screenshot",
        ok: false,
        error: {
          code: "screenshot_no_frame",
          message: "The tab has not painted yet. Retry the screenshot.",
          retryable: true,
        },
      });
      expect(browser.tab.capturedViewports.length).toBeGreaterThan(1);
      expect(browser.tab.actions.filter((action) => action === "invalidate")).toHaveLength(
        browser.tab.capturedViewports.length,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  test("overlapping screenshots of one tab run one after another", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.deferCaptures = true;

    const first = browser.execute({
      command: "screenshot",
      args: { browserId: BROWSER_A },
    });
    await browser.tab.waitForCaptureStart(1);

    const second = browser.execute(
      {
        command: "screenshot",
        args: { browserId: BROWSER_A },
      },
      { requestId: "req-screenshot-2" },
    );
    await Promise.resolve();

    expect(browser.tab.actions).toEqual(["invalidate", "capture"]);

    browser.tab.finishNextCapture();
    await browser.tab.waitForCaptureStart(2);

    expect(browser.tab.actions).toEqual(["invalidate", "capture", "invalidate", "capture"]);

    browser.tab.finishNextCapture();
    await expect(first).resolves.toMatchObject({ requestId: "req-screenshot", ok: true });
    await expect(second).resolves.toMatchObject({ requestId: "req-screenshot-2", ok: true });
    expect(browser.tab.actions).toEqual(["invalidate", "capture", "invalidate", "capture"]);
  });

  test("a tab whose capture hangs does not hold another tab's screenshot (delta 182)", async () => {
    const registry = new FakeRegistry();
    const firstTab = new FakeTab(1, "https://a.test", "A");
    const secondTab = new FakeTab(2, "https://b.test", "B");
    firstTab.deferCaptures = true;
    secondTab.deferCaptures = true;
    registry.register(BROWSER_A, WORKSPACE_A, firstTab);
    registry.register(BROWSER_B, WORKSPACE_A, secondTab);

    const first = executeAutomationCommand(
      automationRequest({
        command: "screenshot",
        args: { browserId: BROWSER_A },
      }),
      registry,
    );
    await firstTab.waitForCaptureStart(1);

    const second = executeAutomationCommand(
      automationRequest(
        {
          command: "screenshot",
          args: { browserId: BROWSER_B },
        },
        { requestId: "req-screenshot-2" },
      ),
      registry,
    );
    await secondTab.waitForCaptureStart(1);
    secondTab.finishNextCapture();
    await expect(second).resolves.toMatchObject({ requestId: "req-screenshot-2", ok: true });

    firstTab.finishNextCapture();
    await expect(first).resolves.toMatchObject({ requestId: "req-screenshot", ok: true });
  });

  test("screenshot with fullPage returns the captured page image", async () => {
    const browser = new BrowserAutomationHarness();

    const result = await browser.execute({
      command: "screenshot",
      args: { browserId: BROWSER_A, fullPage: true },
    });

    expect(result).toEqual({
      requestId: "req-screenshot",
      ok: true,
      result: {
        command: "screenshot",
        browserId: BROWSER_A,
        mimeType: "image/png",
        dataBase64: "ZnVsbFBhZ2VQbmc=",
        width: 390,
        height: 1200,
      },
    });
    expect(browser.tab.actions).toEqual(["invalidate", "capture-full-page"]);
  });

  test("screenshot with fullPage returns unsupported when capture returns no image", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.fullPageScreenshotData = "";

    const result = await browser.execute({
      command: "screenshot",
      args: { browserId: BROWSER_A, fullPage: true },
    });

    expect(result).toEqual({
      requestId: "req-screenshot",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_screenshot returned no data",
        retryable: false,
      },
    });
    expect(browser.tab.actions).toEqual(["invalidate", "capture-full-page"]);
  });

  test("screenshot with fullPage retries UnknownVizError until the first frame appears", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.fullPageCaptureFailuresBeforeSuccess = 1;

      const resultPromise = browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A, fullPage: true },
      });
      await vi.advanceTimersByTimeAsync(200);

      await expect(resultPromise).resolves.toEqual({
        requestId: "req-screenshot",
        ok: true,
        result: {
          command: "screenshot",
          browserId: BROWSER_A,
          mimeType: "image/png",
          dataBase64: "ZnVsbFBhZ2VQbmc=",
          width: 390,
          height: 1200,
        },
      });
      expect(browser.tab.actions).toEqual([
        "invalidate",
        "capture-full-page",
        "invalidate",
        "capture-full-page",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("screenshot with fullPage surfaces ordinary capture errors", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.fullPageScreenshotThrows = true;
    browser.tab.fullPageScreenshotErrorMessage = "Debugger detached";

    await expect(
      browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A, fullPage: true },
      }),
    ).rejects.toThrow("Debugger detached");
    expect(browser.tab.actions).toEqual(["invalidate", "capture-full-page"]);
  });

  test("screenshot with fullPage returns an explicit unsupported-page failure", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.fullPageCaptureError = new FullPageCaptureUnsupportedError(
      "The page did not remain at a stable scroll position for full-page capture.",
    );

    await expect(
      browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A, fullPage: true },
      }),
    ).resolves.toEqual({
      requestId: "req-screenshot",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "The page did not remain at a stable scroll position for full-page capture.",
        retryable: false,
      },
    });
  });

  test("screenshot with fullPage aborts work after its capture budget", async () => {
    vi.useFakeTimers();
    try {
      const browser = new BrowserAutomationHarness();
      browser.tab.fullPageCaptureWaitsForAbort = true;
      browser.tab.fullPageAbortCleanupDeferred = true;

      const pending = browser.execute({
        command: "screenshot",
        args: { browserId: BROWSER_A, fullPage: true },
      });
      let settled = false;
      void pending.then(() => {
        settled = true;
        return undefined;
      });
      await vi.advanceTimersByTimeAsync(30_000);

      expect(browser.tab.fullPageCaptureAborted).toBe(true);
      expect(settled).toBe(false);
      browser.tab.finishFullPageAbortCleanup();
      await expect(pending).resolves.toEqual({
        requestId: "req-screenshot",
        ok: false,
        error: {
          code: "browser_timeout",
          message: "Full-page screenshot exceeded the 30-second capture budget.",
          retryable: true,
        },
      });
      expect(browser.tab.fullPageCaptureAborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  async function uploadHarness(): Promise<{
    browser: BrowserAutomationHarness;
    root: string;
    upload: (filePath: string) => Promise<unknown>;
    remove: () => Promise<void>;
  }> {
    const directory = await mkdtemp(join(tmpdir(), "daseo-upload-"));
    const root = join(directory, "project");
    await mkdir(join(root, "uploads"), { recursive: true });
    await writeFile(join(root, "uploads", "a.txt"), "a");
    await writeFile(join(directory, "secret.txt"), "secret");
    await symlink(join(directory, "secret.txt"), join(root, "link.txt"));
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [{ role: "textbox", tagName: "input", name: "Upload", ref: "@e1" }];
    await browser.snapshot();
    return {
      browser,
      root,
      upload: async (filePath) =>
        browser.execute(
          { command: "upload", args: { browserId: BROWSER_A, ref: "@e1", filePaths: [filePath] } },
          { cwd: root },
        ),
      remove: () => rm(directory, { recursive: true, force: true }),
    };
  }

  test("upload refuses a link that leads out of the workspace, and names a missing file (delta 190)", async () => {
    const { browser, upload, remove } = await uploadHarness();
    try {
      await expect(upload("link.txt")).resolves.toMatchObject({
        ok: false,
        error: { message: "browser_upload only accepts files inside the agent workspace." },
      });
      await expect(upload("uploads/none.txt")).resolves.toMatchObject({
        ok: false,
        error: { message: "browser_upload found no file at uploads/none.txt." },
      });
      expect(browser.tab.debugCommands.map(({ command }) => command)).not.toContain(
        "DOM.setFileInputFiles",
      );
    } finally {
      await remove();
    }
  });

  test("upload resolves workspace files before setting them on the file input", async () => {
    const { browser, root: workspaceRoot, upload, remove } = await uploadHarness();
    const result = await upload("uploads/a.txt");
    await remove();

    expect(result).toEqual({
      requestId: "req-upload",
      ok: true,
      result: {
        command: "upload",
        browserId: BROWSER_A,
        ref: "@e1",
        filePaths: [resolvePath(workspaceRoot, "uploads/a.txt")],
      },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Runtime.evaluate",
        params: {
          expression: expect.stringContaining('"@e1"'),
          objectGroup: "paseo-browser-automation",
          returnByValue: false,
        },
      },
      { command: "DOM.describeNode", params: { objectId: "object-1" } },
      {
        command: "DOM.setFileInputFiles",
        params: { backendNodeId: 2, files: [resolvePath(workspaceRoot, "uploads/a.txt")] },
      },
    ]);
  });

  test("upload denies paths outside the agent workspace", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [
      {
        role: "textbox",
        tagName: "input",
        name: "Upload",
        ref: "@e1",
      },
    ];
    const workspaceRoot = resolvePath("/workspace/project");

    await browser.snapshot();
    const result = await browser.execute(
      {
        command: "upload",
        args: { browserId: BROWSER_A, ref: "@e1", filePaths: ["../secret.txt"] },
      },
      { cwd: workspaceRoot },
    );

    expect(result).toEqual({
      requestId: "req-upload",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_upload only accepts files inside the agent workspace.",
        retryable: false,
      },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Runtime.evaluate",
        params: {
          expression: expect.stringContaining('"@e1"'),
          objectGroup: "paseo-browser-automation",
          returnByValue: false,
        },
      },
      { command: "DOM.describeNode", params: { objectId: "object-1" } },
    ]);
  });

  test("upload reports missing cwd before setting files on the file input", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = [
      {
        role: "textbox",
        tagName: "input",
        name: "Upload",
        ref: "@e1",
      },
    ];

    await browser.snapshot();
    const result = await browser.execute({
      command: "upload",
      args: { browserId: BROWSER_A, ref: "@e1", filePaths: ["uploads/a.txt"] },
    });

    expect(result).toEqual({
      requestId: "req-upload",
      ok: false,
      error: {
        code: "browser_unsupported",
        message: "browser_upload requires request cwd",
        retryable: false,
      },
    });
    expect(browser.tab.debugCommands).toEqual([
      {
        command: "Runtime.evaluate",
        params: {
          expression: expect.stringContaining('"@e1"'),
          objectGroup: "paseo-browser-automation",
          returnByValue: false,
        },
      },
      { command: "DOM.describeNode", params: { objectId: "object-1" } },
    ]);
  });
});

describe("refs inside same-origin iframes", () => {
  // The actionability script reports the element's center in the tab
  // viewport (point) and inside its own frame (framePoint).
  const inFrame = {
    ok: true,
    target: {
      point: { x: 340, y: 230 },
      framePoint: { x: 40, y: 30 },
      rect: { x: 20, y: 10, width: 40, height: 40 },
    },
  };

  test("background click dispatches at the frame point and reports the tab point", async () => {
    const browser = new BrowserAutomationHarness();
    browser.registry.setActiveBrowser(WORKSPACE_A, BROWSER_B);
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = inFrame;

    requireSnapshotRefs(await browser.snapshot());
    const click = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e4" },
    });

    expect(click).toEqual({
      requestId: "req-click",
      ok: true,
      result: { command: "click", browserId: BROWSER_A, ref: "@e4", x: 340, y: 230 },
    });
    const clickScript = browser.tab.scripts.find((script) =>
      script.includes("__PASEO_FOCUS_ISOLATED_CLICK__"),
    );
    expect(clickScript).toContain('"clientX":40,"clientY":30');
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("trusted click lands on the tab-viewport point", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    browser.tab.actionabilityResult = inFrame;

    requireSnapshotRefs(await browser.snapshot());
    await browser.execute({ command: "click", args: { browserId: BROWSER_A, ref: "@e4" } });

    expect(
      browser.tab.debugCommands.find((entry) => entry.params?.type === "mousePressed"),
    ).toMatchObject({ params: { x: 340, y: 230 } });
  });
});

describe("network capture", () => {
  class FakeCapture {
    public capturing = false;
    public startedBy: string | null = null;
    public readonly calls: unknown[] = [];

    public async start(agentId?: string): Promise<number | null> {
      this.calls.push("start");
      const cleared = this.capturing ? 7 : null;
      this.capturing = true;
      this.startedBy = agentId ?? null;
      return cleared;
    }

    public async stop(): Promise<void> {
      this.calls.push("stop");
      this.capturing = false;
    }

    public async list(options: unknown) {
      this.calls.push(options);
      return {
        entries: [
          {
            seq: 3,
            method: "POST",
            url: "https://a.test/api/cart",
            resourceType: "fetch",
            status: 200,
            startedAt: 1,
            requestHeaders: {},
          },
        ],
        cursor: 3,
        hasMore: false,
        pendingCount: 0,
        droppedCount: 0,
      };
    }
  }

  test("a start keeps another agent's capture and says what its own threw away (delta 190)", async () => {
    const { browser, capture } = harnessWithCapture();
    const start = (agentId: string) => browser.execute(network({ action: "start" }), { agentId });
    await start("agent-a");
    await expect(start("agent-b")).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("Agent agent-a is capturing the network") },
    });
    expect(capture.calls).toEqual(["start"]);
    await expect(start("agent-a")).resolves.toMatchObject({
      ok: true,
      result: { clearedCount: 7 },
    });
  });

  function harnessWithCapture() {
    const browser = new BrowserAutomationHarness();
    const capture = new FakeCapture();
    Object.assign(browser.tab, { getNetworkCapture: () => capture });
    return { browser, capture };
  }

  const network = (args: Record<string, unknown>) =>
    ({
      command: "network",
      args: {
        browserId: BROWSER_A,
        maxEntries: 50,
        includeBodies: false,
        includeRequestBodies: false,
        ...args,
      },
    }) as BrowserAutomationCommand;

  test("list before start says how to start instead of returning nothing", async () => {
    const { browser, capture } = harnessWithCapture();

    const result = await browser.execute(network({ action: "list" }));

    expect(result).toMatchObject({
      ok: false,
      error: { code: "browser_unsupported", message: expect.stringContaining('action "start"') },
    });
    expect(capture.calls).toEqual([]);
  });

  test("start, list with filters, and stop reach the tab's capture", async () => {
    const { browser, capture } = harnessWithCapture();

    expect(await browser.execute(network({ action: "start" }))).toEqual({
      requestId: "req-network",
      ok: true,
      result: { command: "network", browserId: BROWSER_A, action: "start", capturing: true },
    });
    const listed = await browser.execute(
      network({
        action: "list",
        urlIncludes: "/api/",
        method: "post",
        since: 2,
        includeBodies: true,
      }),
    );
    expect(listed).toMatchObject({
      ok: true,
      result: { action: "list", capturing: true, cursor: 3, entries: [{ seq: 3 }] },
    });
    expect(capture.calls[1]).toEqual({
      urlIncludes: "/api/",
      method: "post",
      since: 2,
      maxEntries: 50,
      includeBodies: true,
      includeRequestBodies: false,
    });
    expect(await browser.execute(network({ action: "stop" }))).toMatchObject({
      ok: true,
      result: { action: "stop", capturing: false },
    });
  });

  test("a tab without CDP reports capture as unavailable", async () => {
    const browser = new BrowserAutomationHarness();

    expect(await browser.execute(network({ action: "start" }))).toMatchObject({
      ok: false,
      error: { code: "browser_unsupported" },
    });
  });

  test("list passes includeResponseHeaders through only when asked", async () => {
    const { browser, capture } = harnessWithCapture();
    await browser.execute(network({ action: "start" }));
    await browser.execute(network({ action: "list" }));
    await browser.execute(network({ action: "list", includeResponseHeaders: true }));

    expect(capture.calls[1]).not.toHaveProperty("includeResponseHeaders");
    expect(capture.calls[2]).toMatchObject({ includeResponseHeaders: true });
  });
});

describe("network export (delta 99)", () => {
  const exportCommand = (args: Record<string, unknown>) =>
    ({
      command: "network_export",
      args: {
        browserId: BROWSER_A,
        bodies: "api",
        includeWebSocket: true,
        overwrite: false,
        ...args,
      },
    }) as BrowserAutomationCommand;

  async function harnessWithRealCapture(directory: string) {
    const browser = new BrowserAutomationHarness();
    const capture = new TabNetworkCapture({
      sendCommand: async (method) =>
        method === "Network.getResponseBody" ? { body: "{}", base64Encoded: false } : {},
    });
    Object.assign(browser.tab, { getNetworkCapture: () => capture });
    Object.assign(browser.registry, {
      networkExportEnvironment: () => ({ appVersion: "9.9.9", defaultDirectory: directory }),
    });
    return { browser, capture };
  }

  test("export before start says to start first", async () => {
    const directory = await mkdtemp(join(tmpdir(), "daseo-svc-har-"));
    try {
      const { browser } = await harnessWithRealCapture(directory);
      expect(await browser.execute(exportCommand({}))).toMatchObject({
        ok: false,
        error: { code: "browser_unsupported", message: expect.stringContaining('action "start"') },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test("export writes the file on the desktop host and returns the summary", async () => {
    const directory = await mkdtemp(join(tmpdir(), "daseo-svc-har-"));
    try {
      const { browser, capture } = await harnessWithRealCapture(directory);
      await capture.start();
      capture.handleDebuggerMessage("Network.requestWillBeSent", {
        requestId: "r",
        request: { url: "https://api.shop.test/x", method: "GET", headers: {} },
        type: "XHR",
        timestamp: 1,
        wallTime: 1_700_000_000,
      });
      capture.handleDebuggerMessage("Network.loadingFinished", { requestId: "r", timestamp: 1.1 });
      const target = join(directory, "out", "flow.har");

      const result = await browser.execute(exportCommand({ path: target }));
      expect(result).toMatchObject({
        ok: true,
        result: {
          command: "network_export",
          browserId: BROWSER_A,
          path: target,
          entries: 1,
          bodies: { embedded: 1 },
        },
      });
      const har = JSON.parse(await readFile(target, "utf8")) as {
        log: { creator: { version: string } };
      };
      expect(har.log.creator.version).toBe("9.9.9");
      expect((await stat(target)).mode & 0o777).toBe(0o600);

      expect(await browser.execute(exportCommand({ path: target }))).toMatchObject({
        ok: false,
        error: { code: "browser_denied", message: expect.stringContaining("already exists") },
      });
      expect(await browser.execute(exportCommand({ path: "relative.har" }))).toMatchObject({
        ok: false,
        error: { code: "browser_denied", message: expect.stringContaining("absolute") },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("clipElementRectToViewport", () => {
  const viewport = { viewportWidth: 1000, viewportHeight: 800 };

  test("rounds outward to whole pixels inside the viewport", () => {
    expect(
      clipElementRectToViewport({ left: 10.4, top: 20.6, width: 100.2, height: 50, ...viewport }),
    ).toEqual({ x: 10, y: 20, width: 101, height: 51 });
  });

  test("clips an element taller than the viewport", () => {
    expect(
      clipElementRectToViewport({ left: 0, top: -300, width: 1200, height: 2000, ...viewport }),
    ).toEqual({ x: 0, y: 0, width: 1000, height: 800 });
  });

  test("returns null for a zero-sized or off-screen element", () => {
    expect(
      clipElementRectToViewport({ left: 5, top: 5, width: 0, height: 10, ...viewport }),
    ).toBeNull();
    expect(
      clipElementRectToViewport({ left: 1200, top: 5, width: 50, height: 10, ...viewport }),
    ).toBeNull();
  });
});

describe("delta 92: loading pages, stuck sessions, busy pages, downloads", () => {
  test("a result from a page that is still loading carries loading", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.loading = true;
    browser.tab.evaluateScriptResult = { ok: true, resultJson: "1" };
    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 1" },
    });
    expect(result).toMatchObject({ ok: true, result: { command: "evaluate", loading: true } });

    browser.tab.loading = false;
    const settled = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 1" },
    });
    expect(settled.ok && "loading" in settled.result).toBe(false);
  });

  test("a DevTools slot that timed out is a retryable timeout naming what it ran", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.setDeviceEmulation = async () => {
      throw new CdpQueueTimeoutError("device emulation", 10_000);
    };
    const result = await browser.execute({
      command: "resize",
      args: { browserId: BROWSER_A, width: 390, height: 844, mobile: true },
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "browser_timeout",
        message: expect.stringContaining("did not answer device emulation within 10000ms"),
        retryable: true,
      },
    });
  });

  test("a busy page is reported as not responding", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.executeJavaScript = async () => {
      throw new PageNotRespondingError("this tab");
    };
    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => 1" },
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "browser_timeout",
        message: expect.stringContaining("is not responding"),
        retryable: true,
      },
    });
  });

  test("browser_wait download returns the saved file, or says why not", async () => {
    const browser = new BrowserAutomationHarness();
    const download = {
      fileName: "a.csv",
      path: "/Users/me/Downloads/Daseo/a.csv",
      state: "completed" as const,
      receivedBytes: 3,
    };
    let next: typeof download | null | { state: "interrupted" } = download;
    const waits: number[] = [];
    browser.tab.waitForDownload = async (timeoutMs) => {
      waits.push(timeoutMs);
      return next as never;
    };
    const wait = { command: "wait" as const, args: { browserId: BROWSER_A, download: true } };

    await expect(browser.execute(wait)).resolves.toMatchObject({
      ok: true,
      result: { command: "wait", matched: "download", download },
    });
    expect(waits[0]).toBeGreaterThan(4_000);

    next = null;
    await expect(browser.execute(wait)).resolves.toMatchObject({
      ok: false,
      error: { code: "browser_timeout", retryable: true },
    });

    next = { ...download, state: "interrupted" };
    await expect(browser.execute(wait)).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("ended interrupted") },
    });
  });
});

describe("passkey_use (delta 102)", () => {
  afterEach(() => {
    setPaseoBrowserPasskeys(null);
  });

  const request = {
    id: "passkey-request-1",
    contentsId: 1,
    rpId: "github.com",
    reason: "choose_account" as const,
    since: Date.parse("2026-11-13T05:00:00.000Z"),
    accounts: [
      { credentialId: "AAAA", userName: "ax-dfcorp" },
      { credentialId: "BBBB", userName: "dgk@dfcorp.co.kr" },
    ],
  };

  function installHub(use: PaseoBrowserPasskeys["use"]) {
    const calls: Array<[number, string | undefined]> = [];
    setPaseoBrowserPasskeys({
      use: (contentsId: number, account?: string) => {
        calls.push([contentsId, account]);
        return use(contentsId, account);
      },
    } as unknown as PaseoBrowserPasskeys);
    return calls;
  }

  test("answers the tab's waiting request with the named account, names masked", async () => {
    const browser = new BrowserAutomationHarness();
    const calls = installHub(() => ({ kind: "used", request, account: request.accounts[1] }));
    const response = await browser.execute({
      command: "passkey_use",
      args: { browserId: BROWSER_A, account: "dgk@dfcorp.co.kr" },
    });
    expect(calls).toEqual([[1, "dgk@dfcorp.co.kr"]]);
    expect(response).toEqual({
      requestId: "req-passkey_use",
      ok: true,
      result: {
        command: "passkey_use",
        browserId: BROWSER_A,
        outcome: "used",
        used: { rpId: "github.com", credentialId: "BBBB", account: "dg•••@dfcorp.co.kr" },
      },
    });
  });

  test("several accounts and none named: lists them and signs in nobody", async () => {
    const browser = new BrowserAutomationHarness();
    installHub(() => ({ kind: "choose", request, unmatchedAccount: "someone" }));
    const response = await browser.execute({
      command: "passkey_use",
      args: { browserId: BROWSER_A, account: "someone" },
    });
    expect(response).toMatchObject({
      ok: true,
      result: {
        outcome: "choose",
        unmatchedAccount: "someone",
        request: {
          rpId: "github.com",
          reason: "choose_account",
          since: "2026-11-13T05:00:00.000Z",
          accounts: [
            { credentialId: "AAAA", account: "ax•••p" },
            { credentialId: "BBBB", account: "dg•••@dfcorp.co.kr" },
          ],
        },
      },
    });
  });

  test("no waiting request, an unknown tab, and passkeys off are told apart", async () => {
    const browser = new BrowserAutomationHarness();
    expect(
      await browser.execute({ command: "passkey_use", args: { browserId: BROWSER_A } }),
    ).toMatchObject({ ok: false, error: { code: "browser_unsupported" } });
    installHub(() => ({ kind: "none" }));
    expect(
      await browser.execute({ command: "passkey_use", args: { browserId: BROWSER_A } }),
    ).toMatchObject({ ok: true, result: { outcome: "none" } });
    expect(
      await browser.execute({ command: "passkey_use", args: { browserId: BROWSER_B } }),
    ).toMatchObject({ ok: false, error: { code: "browser_tab_not_found" } });
  });
});

// Daseo delta 110: a ref inside an out-of-process iframe gets its text and keys through the
// frame's own DevTools target; the tab's insertText while such a frame has focus crashed the
// renderer.
describe("refs inside an out-of-process iframe", () => {
  const cardFingerprint = {
    role: "textbox",
    name: "Card number",
    tagName: "input",
    type: "",
    ariaLabel: "",
  };

  function framedHarness() {
    const browser = new BrowserAutomationHarness();
    browser.tab.focused = false;
    browser.tab.snapshotNodes = [
      {
        role: "iframe",
        name: "Secure card form",
        tagName: "iframe",
        attributes: ["cross-origin=true"],
        frame: { path: [0], depth: 1 },
      },
    ];
    const frameScripts: string[] = [];
    let frameFocused = false;
    const frame = {
      id: 9,
      parentId: null,
      outOfProcess: true,
      url: "https://js.pay.test/inner",
      async executeJavaScript(code: string) {
        frameScripts.push(code);
        if (code.includes("return windowPath(window)")) return [0];
        if (code.includes("__PASEO_ARIA_SNAPSHOT__")) {
          return JSON.stringify({
            marker: "__PASEO_ARIA_SNAPSHOT__",
            root: {
              kind: "role",
              role: "document",
              name: "Card",
              tagName: "document",
              attributes: [],
              children: [
                {
                  kind: "role",
                  role: "textbox",
                  name: "Card number",
                  tagName: "input",
                  attributes: [],
                  ref: "@e3",
                  fingerprint: cardFingerprint,
                  children: [],
                },
              ],
            },
            refs: [{ ref: "@e3", fingerprint: cardFingerprint }],
            truncated: false,
            stats: { nodeCount: 2, refCount: 1, textLength: 0 },
            remaining: { nodes: 1490, refs: 499, text: 79_000 },
          });
        }
        if (code.includes("const requiresEditable")) {
          return {
            ok: true,
            target: {
              point: { x: 12, y: 8 },
              framePoint: { x: 12, y: 8 },
              rect: { x: 2, y: 2, width: 20, height: 12 },
              windowIndex: 0,
            },
          };
        }
        if (code.includes("element.focus({ preventScroll: true })")) {
          frameFocused = true;
          return { editable: true };
        }
        return true;
      },
    };
    const frameInputs: Array<{ frameId: number; input: unknown }> = [];
    const tabScript = browser.tab.executeJavaScript.bind(browser.tab);
    Object.assign(browser.tab, {
      listFrames: () => [frame],
      sendFrameInput: async (frameId: number, input: unknown) => {
        frameInputs.push({ frameId, input });
      },
      executeJavaScript: async (code: string, userGesture?: boolean) => {
        // The main frame carries the frame's point out through its iframe element.
        if (code.includes("const child = window.frames[0]")) {
          return { ok: true, point: { x: 112, y: 208 } };
        }
        // Keyboard focus sits in the iframe once its field was focused.
        if (code.includes("return win ? windowPath(win) : null;")) return frameFocused ? [0] : null;
        return tabScript(code, userGesture);
      },
    });
    return { browser, frameScripts, frameInputs };
  }

  test("type sends the text through the frame's target at the carried point", async () => {
    const { browser, frameInputs } = framedHarness();
    const snapshot = await browser.snapshot();
    expect(JSON.stringify(snapshot)).toContain('textbox \\"Card number\\" [ref=@f1e3]');

    const action = await browser.execute({
      command: "type",
      args: { browserId: BROWSER_A, ref: "@f1e3", text: "4242424242424242" },
    });

    expect(action).toEqual({
      requestId: "req-type",
      ok: true,
      result: { command: "type", browserId: BROWSER_A, ref: "@f1e3", x: 112, y: 208 },
    });
    expect(frameInputs).toEqual([
      { frameId: 9, input: { kind: "text", text: "4242424242424242" } },
    ]);
    expect(browser.tab.insertedTexts).toEqual([]);
  });

  test("keypress without a ref follows focus into the frame", async () => {
    const { browser, frameInputs } = framedHarness();
    await browser.snapshot();
    await browser.execute({
      command: "type",
      args: { browserId: BROWSER_A, ref: "@f1e3", text: "4" },
    });

    const action = await browser.execute({
      command: "keypress",
      args: { browserId: BROWSER_A, key: "Tab" },
    });

    expect(action.ok).toBe(true);
    expect(frameInputs.at(-1)).toEqual({ frameId: 9, input: { kind: "key", key: "Tab" } });
    expect(browser.tab.inputEvents).toEqual([]);
  });

  test("drag and upload refuse a frame ref", async () => {
    const { browser } = framedHarness();
    await browser.snapshot();

    const upload = await browser.execute({
      command: "upload",
      args: { browserId: BROWSER_A, ref: "@f1e3", filePaths: ["a.txt"] },
    });

    expect(upload).toMatchObject({ ok: false, error: { code: "browser_unsupported" } });
  });
});

describe("a page that goes to another document under a command (delta 191)", () => {
  const TEXT_LOOK = "const needle =";
  const SELECTOR_LOOK = "Invalid CSS selector";
  const SCRIPT_LOOK = "__PASEO_BROWSER_WAIT_SCRIPT__";

  /**
   * The first script with `needle` is lost with its document, as page scripts report it; the later
   * ones get `then`, or the tab's own answer. Returns every such script sent.
   */
  function loseFirst(
    browser: BrowserAutomationHarness,
    needle: string,
    then?: (code: string) => unknown,
  ): string[] {
    const sent: string[] = [];
    const answer = browser.tab.executeJavaScript.bind(browser.tab);
    browser.tab.executeJavaScript = async (code: string) => {
      if (!code.includes(needle)) return answer(code);
      sent.push(code);
      if (sent.length === 1) throw new DocumentReplacedError("https://a.test/next");
      return then ? then(code) : answer(code);
    };
    return sent;
  }

  test.each([
    ["text", { text: "Ready" }, TEXT_LOOK, undefined],
    ["selector", { selector: "#ready" }, SELECTOR_LOOK, () => ({ found: true })],
    ["script", { script: "window.ready" }, SCRIPT_LOOK, () => ({ truthy: true })],
  ])("a wait for %s asks the new document", async (matched, condition, needle, then) => {
    const browser = new BrowserAutomationHarness();
    browser.tab.bodyText = "Ready";
    const looks = loseFirst(browser, needle, then);
    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, timeoutMs: 2_000, ...condition },
    });
    expect(result).toMatchObject({ ok: true, result: { command: "wait", matched } });
    expect(looks).toHaveLength(2);
  });

  test("a text wait on a page that never answers ends at its own deadline", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.executeJavaScript = () => new Promise(() => undefined);
    const started = Date.now();
    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, text: "Ready", timeoutMs: 400 },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "browser_timeout" } });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("a snapshot and a find ask the new document once", async () => {
    for (const command of [
      { command: "snapshot" as const, args: { browserId: BROWSER_A } },
      {
        command: "find" as const,
        args: { browserId: BROWSER_A, role: "button", exact: false, limit: 5 },
      },
    ]) {
      const browser = new BrowserAutomationHarness();
      const needle =
        command.command === "snapshot" ? "__PASEO_ARIA_SNAPSHOT__" : "__PASEO_ARIA_FIND__";
      const asked = loseFirst(
        browser,
        needle,
        command.command === "find"
          ? () => JSON.stringify({ marker: needle, matches: [], total: 0, frames: [] })
          : undefined,
      );
      expect(await browser.execute(command), command.command).toMatchObject({ ok: true });
      expect(asked, command.command).toHaveLength(2);
    }
  });

  test("a fill is never repeated: it may have taken effect", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    await browser.snapshot();
    const fills = loseFirst(browser, "Ada Lovelace");
    const result = await browser.execute({
      command: "fill",
      args: { browserId: BROWSER_A, ref: "@e1", value: "Ada Lovelace" },
    });
    expect(fills).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "browser_timeout",
        message:
          "browser_fill has no answer: the page went to another document while it ran. It may still have taken effect. Look at the page before you retry.",
      },
    });
  });

  test.each([
    ["the probe was armed", "ensureInsertionLog();", 1],
    ["the element was looked for", "const requiresEditable =", 1],
    ["the click was made", "__PASEO_FOCUS_ISOLATED_CLICK__", 1],
  ])(
    "a click whose page went while %s presses nothing in the new page",
    async (_when, needle, sent) => {
      const browser = new BrowserAutomationHarness();
      browser.tab.snapshotNodes = formElements();
      await browser.snapshot();
      browser.tab.focused = false;
      const scripts = loseFirst(browser, needle);
      const result = await browser.execute({
        command: "click",
        args: { browserId: BROWSER_A, ref: "@e4" },
      });
      expect(result).toMatchObject({ ok: false, error: { code: "browser_timeout" } });
      expect(scripts).toHaveLength(sent);
      expect(browser.tab.actions).toEqual([]);
      expect(browser.tab.debugCommands).toEqual([]);
    },
  );

  test("a click is not sent to a page that came while its watch went up", async () => {
    const browser = new BrowserAutomationHarness();
    browser.tab.snapshotNodes = formElements();
    await browser.snapshot();
    const answer = browser.tab.executeJavaScript.bind(browser.tab);
    browser.tab.executeJavaScript = async (code: string) => {
      if (!code.includes("ensureInsertionLog();")) return answer(code);
      // Runs in the new document, where the element does not exist.
      browser.tab.navigationListener?.("https://a.test/next");
      return false;
    };
    const result = await browser.execute({
      command: "click",
      args: { browserId: BROWSER_A, ref: "@e4" },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "browser_timeout" } });
    expect(browser.tab.actions).toEqual([]);
    expect(browser.tab.debugCommands).toEqual([]);
  });

  test("evaluate keeps its answer and runs once", async () => {
    const browser = new BrowserAutomationHarness();
    const runs = loseFirst(browser, "__PASEO_BROWSER_EVALUATE__");
    const result = await browser.execute({
      command: "evaluate",
      args: { browserId: BROWSER_A, function: "() => pay()" },
    });
    expect(runs).toHaveLength(1);
    expect(result).toMatchObject({
      ok: false,
      error: {
        message:
          "The page navigated to https://a.test/next before the function returned, so its return value is lost. The navigation itself happened; take a new snapshot.",
      },
    });
  });
});

describe("a text wait looks in the frames beside the page (delta 191)", () => {
  const frame = (id: number, answer: () => Promise<unknown>) => ({
    id,
    parentId: null,
    outOfProcess: true,
    url: `https://frame-${id}.test/`,
    executeJavaScript: vi.fn(answer),
  });
  const never = () => new Promise<never>(() => undefined);
  const waitForText = async (
    frames: Array<ReturnType<typeof frame>>,
    timeoutMs: number,
    page?: () => Promise<unknown>,
  ) => {
    const browser = new BrowserAutomationHarness();
    Object.assign(browser.tab, { listFrames: () => frames });
    if (page) browser.tab.executeJavaScript = page;
    const started = Date.now();
    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, text: "Card number", timeoutMs },
    });
    return { result, ms: Date.now() - started };
  };

  test("a frame that never answers holds neither another frame's hit nor the deadline", async () => {
    const hit = await waitForText([frame(5, never), frame(6, async () => true)], 5_000);
    expect(hit.result).toMatchObject({ ok: true, result: { matched: "text" } });
    expect(hit.ms).toBeLessThan(500);

    const miss = await waitForText([frame(5, never), frame(6, async () => false)], 400);
    expect(miss.result).toMatchObject({ ok: false, error: { code: "browser_timeout" } });
    expect(miss.ms).toBeLessThan(900);
  });

  test("a page that is slow to answer does not hold a frame's hit", async () => {
    const hit = await waitForText([frame(6, async () => true)], 5_000, never);
    expect(hit.result).toMatchObject({ ok: true, result: { matched: "text" } });
    expect(hit.ms).toBeLessThan(500);
  });

  test("a slow frame has one question at a time", async () => {
    const slow = frame(5, never);
    await waitForText([slow], 900);
    expect(slow.executeJavaScript).toHaveBeenCalledTimes(1);
  });
});

describe("a wait's condition that throws (delta 191)", () => {
  /** The page as it is at each look. */
  async function waitOn(
    script: string,
    looks: Array<{ readyState: string; body: { innerText: string } | null }>,
    timeoutMs = 2_000,
  ) {
    const browser = new BrowserAutomationHarness();
    const answer = browser.tab.executeJavaScript.bind(browser.tab);
    let asked = 0;
    browser.tab.executeJavaScript = async (code: string) => {
      if (!code.includes("__PASEO_BROWSER_WAIT_SCRIPT__")) return answer(code);
      const document = looks[Math.min(asked, looks.length - 1)];
      asked += 1;
      return runInNewContext(code, { document });
    };
    const result = await browser.execute({
      command: "wait",
      args: { browserId: BROWSER_A, script, timeoutMs },
    });
    return { result, asked };
  }
  const SCRIPT = "document.body.innerText.includes('Ready')";

  test("on a loaded page fails at once, as before", async () => {
    const page = { readyState: "complete", body: { innerText: "Ready" } };
    const { result, asked } = await waitOn("document.body.innerTxt.includes('Ready')", [page]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "browser_unknown_error", message: expect.stringContaining("script threw") },
    });
    expect(asked).toBe(1);
    // Parsed and only waiting for its pictures is loaded enough.
    const parsed = await waitOn("document.body.innerTxt.includes('Ready')", [
      { ...page, readyState: "interactive" },
    ]);
    expect(parsed.asked).toBe(1);
  });

  test("is 'not yet' while the document has no body or is still being parsed", async () => {
    const { result, asked } = await waitOn(SCRIPT, [
      { readyState: "loading", body: null },
      { readyState: "interactive", body: null },
      { readyState: "complete", body: { innerText: "Ready" } },
    ]);
    expect(result).toMatchObject({ ok: true, result: { matched: "script" } });
    expect(asked).toBe(3);
  });

  test("a mistake in it is named once the page has loaded, or when the time is over", async () => {
    const page = { innerText: "Ready" };
    const loaded = await waitOn("nope.innerText", [
      { readyState: "loading", body: page },
      { readyState: "complete", body: page },
    ]);
    expect(loaded.result).toMatchObject({
      ok: false,
      error: { message: "browser_wait script threw: nope is not defined" },
    });
    const stuck = await waitOn("nope.innerText", [{ readyState: "loading", body: page }], 60);
    expect(stuck.result).toMatchObject({
      ok: false,
      error: { code: "browser_timeout", message: expect.stringContaining("nope is not defined") },
    });
  });
});
