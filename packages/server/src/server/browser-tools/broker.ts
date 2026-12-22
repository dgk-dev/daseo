import { randomUUID } from "node:crypto";
import {
  BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS,
  BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS,
  BrowserAutomationExecuteRequestSchema,
  BrowserAutomationExecuteResponseSchema,
  type BrowserAutomationCommand,
  type BrowserAutomationCommandName,
  type BrowserAutomationExecuteRequest,
  type BrowserAutomationExecuteResponse,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { AgentTabCallQueue } from "./call-queue.js";
import { browserToolsFailure, type BrowserToolsResponsePayload } from "./errors.js";
import type { BrowserHostStallListener, SecurityPromptProbe } from "./host-stall.js";

export interface BrowserHostClient {
  id: string;
  hostKind: string;
  supportedCommands: readonly BrowserAutomationCommandName[];
  sendBrowserAutomationRequest(request: BrowserAutomationExecuteRequest): void | Promise<void>;
}

export interface BrowserToolsExecuteInput {
  command: BrowserAutomationCommand;
  agentId?: string;
  cwd?: string;
  workspaceId?: string;
  requestId?: string;
  timeoutMs?: number;
}

interface PendingBrowserToolsRequest {
  clientId: string;
  rememberAffinity: boolean;
  /** Delta 161: the tab the command targets, forgotten when the host says it is gone. */
  browserId: string | null;
  /** Delta 161: an unscoped list_tabs answers with every tab the host has. */
  fullTabList: boolean;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (payload: BrowserToolsResponsePayload) => void;
}

interface RegisteredBrowserHost {
  client: BrowserHostClient;
  registeredAt: number;
  supportedCommands: ReadonlySet<BrowserAutomationCommandName>;
}

export interface BrowserToolsBrokerOptions {
  defaultTimeoutMs?: number;
  createRequestId?: () => string;
  /** Delta 92: asked when a host did not answer; true adds the security-prompt hint. */
  securityPromptProbe?: SecurityPromptProbe;
  /** Delta 161: how long a disconnected host's tabs are remembered for its reconnect. */
  strandedTabTtlMs?: number;
  now?: () => number;
}

interface StrandedBrowserTab {
  clientId: string;
  strandedAt: number;
}

/**
 * Daseo delta 170: whether a browser host has ever registered and, when none is registered now,
 * since when. `browser_no_host` reports it, and the absence watch warns from it.
 */
type BrowserHostPresence =
  | { status: "never_connected"; since: number }
  | { status: "connected" }
  | { status: "gone"; since: number; hostKind: string };

export interface BrowserHostAbsenceWatch {
  logger: { warn(payload: Record<string, unknown>, message: string): void };
  /** True while the daemon has agents, which are the ones a missing host fails. */
  hasAgents: () => boolean;
  thresholdMs?: number;
  checkIntervalMs?: number;
}

const DEFAULT_HOST_ABSENCE_WARNING_MS = 60_000;
const DEFAULT_HOST_ABSENCE_CHECK_INTERVAL_MS = 15_000;

const DEFAULT_BROWSER_TOOLS_TIMEOUT_MS = 15_000;
// Daseo delta 161: a desktop app that reconnects (sleep, update, reload) does so within minutes;
// after this its tabs are treated as unknown, and their entries stop accumulating.
const DEFAULT_STRANDED_TAB_TTL_MS = 30 * 60_000;
// Host answers that mean the tab no longer exists there.
const TAB_GONE_ERROR_CODES: ReadonlySet<string> = new Set([
  "browser_tab_closed",
  "browser_tab_not_found",
]);
// How long before a tab-scoped request times out the broker asks the host
// whether that tab is still loading. Electron's executeJavaScript waits for a
// load to stop, so a tab that never finishes loading times out every
// tab-scoped tool; the agent should hear that instead of "did not respond".
const LOADING_PROBE_LEAD_MS = 1_000;
// Daseo delta 104: a command sent with `snapshot` also waits for the page to settle and reads it,
// each bounded on the host, plus a second each for arming the watch and for the answer to travel.
const PAGE_SNAPSHOT_TIMEOUT_BUDGET_MS =
  BROWSER_AUTOMATION_SNAPSHOT_SETTLE_TIMEOUT_MS +
  BROWSER_AUTOMATION_SNAPSHOT_AFTER_TIMEOUT_MS +
  2_000;
const SECURITY_PROMPT_HINT =
  "A macOS security prompt (SecurityAgent) is open on the Mac and is the likely cause: the Daseo app waits until it is answered there. Tell the user, then retry.";

// Timeouts the broker itself produced because the host sent no answer at all (not the
// still-loading variant, which is about the page).
const unansweredTimeouts = new WeakSet<BrowserToolsResponsePayload>();

type ListTabsResult = Extract<
  Extract<BrowserToolsResponsePayload, { ok: true }>["result"],
  { command: "list_tabs" }
>;
type BrowserTabInfo = ListTabsResult["tabs"][number];

function hasDialogPreArm(command: BrowserAutomationCommand): boolean {
  return (
    (command.command === "click" ||
      command.command === "keypress" ||
      command.command === "evaluate") &&
    command.args.dialog !== undefined
  );
}

/** Delta 104: an action, or a settle, that asks for the page's snapshot when it has settled. */
function requestsPageSnapshot(command: BrowserAutomationCommand): boolean {
  return (command.args as { snapshot?: unknown }).snapshot === true;
}

/**
 * Delta 175: leaves out the optional arguments a host from before `keep_tab` rejects. Such a host
 * shows no field values and keeps every archived agent's tab for the grace, so nothing is lost.
 */
function withoutUnsupportedArgs(
  command: BrowserAutomationCommand,
  supportedCommands: ReadonlySet<BrowserAutomationCommandName>,
): BrowserAutomationCommand {
  if (supportedCommands.has("keep_tab")) return command;
  if (command.command === "new_tab") {
    const { keepOpen: _keepOpen, ...args } = command.args;
    return { command: "new_tab", args };
  }
  if (command.command === "fill") {
    const { valueVisible: _valueVisible, ...args } = command.args;
    return { command: "fill", args };
  }
  if (command.command === "type") {
    const { valueVisible: _valueVisible, ...args } = command.args;
    return { command: "type", args };
  }
  if (command.command === "select") {
    const { valueVisible: _valueVisible, ...args } = command.args;
    return { command: "select", args };
  }
  return command;
}

export class BrowserToolsBroker {
  /** Delta 175: the order of each agent's tool calls on a tab; tools.ts runs them through it. */
  public readonly agentTabCalls = new AgentTabCallQueue();
  private readonly defaultTimeoutMs: number;
  private readonly createRequestId: () => string;
  private readonly clients = new Map<string, RegisteredBrowserHost>();
  private readonly pending = new Map<string, PendingBrowserToolsRequest>();
  private readonly browserHostByBrowserId = new Map<string, string>();
  private readonly strandedBrowserHostByBrowserId = new Map<string, StrandedBrowserTab>();
  private readonly strandedTabTtlMs: number;
  private readonly now: () => number;
  private registrationSequence = 0;
  private readonly securityPromptProbe: SecurityPromptProbe | null;
  private stallListener: BrowserHostStallListener | null = null;
  private hostPresence: BrowserHostPresence;
  private absenceWatch: BrowserHostAbsenceWatch | null = null;
  private absenceTimer: ReturnType<typeof setInterval> | null = null;

  public constructor(options: BrowserToolsBrokerOptions) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_BROWSER_TOOLS_TIMEOUT_MS;
    this.createRequestId = options.createRequestId ?? (() => `browser_${randomUUID()}`);
    this.securityPromptProbe = options.securityPromptProbe ?? null;
    this.strandedTabTtlMs = options.strandedTabTtlMs ?? DEFAULT_STRANDED_TAB_TTL_MS;
    this.now = options.now ?? Date.now;
    this.hostPresence = { status: "never_connected", since: this.now() };
  }

  /**
   * Delta 170: logs one warning per absence when the browser host that was connected has been
   * gone longer than the threshold while agents exist. A daemon no desktop app ever joined (a
   * headless install) stays quiet.
   */
  public watchHostAbsence(watch: BrowserHostAbsenceWatch): void {
    this.absenceWatch = watch;
    this.armAbsenceWatch();
  }

  public stopHostAbsenceWatch(): void {
    this.absenceWatch = null;
    this.disarmAbsenceWatch();
  }

  private armAbsenceWatch(): void {
    this.disarmAbsenceWatch();
    const watch = this.absenceWatch;
    if (!watch || this.hostPresence.status !== "gone") {
      return;
    }
    const absence = this.hostPresence;
    const thresholdMs = watch.thresholdMs ?? DEFAULT_HOST_ABSENCE_WARNING_MS;
    const timer = setInterval(() => {
      if (this.hostPresence !== absence) {
        this.disarmAbsenceWatch();
        return;
      }
      const goneMs = this.now() - absence.since;
      if (goneMs < thresholdMs || !watch.hasAgents()) {
        return;
      }
      this.disarmAbsenceWatch();
      watch.logger.warn(
        {
          hostKind: absence.hostKind,
          goneSince: new Date(absence.since).toISOString(),
          goneMs,
        },
        "Browser automation host has been disconnected for over a minute while agents exist; browser tools fail with browser_no_host until the Daseo desktop app reconnects",
      );
    }, watch.checkIntervalMs ?? DEFAULT_HOST_ABSENCE_CHECK_INTERVAL_MS);
    timer.unref?.();
    this.absenceTimer = timer;
  }

  private disarmAbsenceWatch(): void {
    if (this.absenceTimer) {
      clearInterval(this.absenceTimer);
      this.absenceTimer = null;
    }
  }

  /** Delta 161: tabs whose host affinity is remembered, connected and stranded. */
  public getRememberedTabCount(): { connected: number; stranded: number } {
    this.pruneStrandedTabs();
    return {
      connected: this.browserHostByBrowserId.size,
      stranded: this.strandedBrowserHostByBrowserId.size,
    };
  }

  private pruneStrandedTabs(): void {
    const cutoff = this.now() - this.strandedTabTtlMs;
    for (const [browserId, stranded] of this.strandedBrowserHostByBrowserId) {
      if (stranded.strandedAt <= cutoff) this.strandedBrowserHostByBrowserId.delete(browserId);
    }
  }

  private forgetBrowserTab(browserId: string): void {
    this.browserHostByBrowserId.delete(browserId);
    this.strandedBrowserHostByBrowserId.delete(browserId);
  }

  /** Delta 92: told when a browser host stalls and when a command is answered again. */
  public setHostStallListener(listener: BrowserHostStallListener | null): void {
    this.stallListener = listener;
  }

  public registerClient(client: BrowserHostClient): () => void {
    this.unregisterClient(client.id);
    const registeredAt = ++this.registrationSequence;
    this.clients.set(client.id, {
      client,
      registeredAt,
      supportedCommands: new Set(client.supportedCommands),
    });
    this.hostPresence = { status: "connected" };
    this.disarmAbsenceWatch();
    return () => this.unregisterClient(client.id, registeredAt);
  }

  public unregisterClient(clientId: string, registeredAt?: number): void {
    const current = this.clients.get(clientId);
    if (!current || (registeredAt !== undefined && current.registeredAt !== registeredAt)) {
      return;
    }
    this.clients.delete(clientId);
    this.pruneStrandedTabs();
    if (this.clients.size === 0) {
      this.hostPresence = {
        status: "gone",
        since: this.now(),
        hostKind: current.client.hostKind,
      };
      this.armAbsenceWatch();
    }

    const strandedAt = this.now();
    for (const [browserId, ownerClientId] of this.browserHostByBrowserId) {
      if (ownerClientId !== clientId) {
        continue;
      }
      this.browserHostByBrowserId.delete(browserId);
      this.strandedBrowserHostByBrowserId.set(browserId, { clientId, strandedAt });
    }

    for (const [requestId, pending] of this.pending) {
      if (pending.clientId !== clientId) {
        continue;
      }
      this.pending.delete(requestId);
      clearTimeout(pending.timeout);
      pending.resolve(
        browserToolsFailure({
          requestId,
          code: "browser_no_host",
          message: "The browser automation host disconnected before responding.",
          retryable: true,
        }),
      );
    }
  }

  public getPendingRequestCount(): number {
    return this.pending.size;
  }

  public getRegisteredClientCount(): number {
    return this.clients.size;
  }

  public async execute(input: BrowserToolsExecuteInput): Promise<BrowserToolsResponsePayload> {
    const requestId = input.requestId ?? this.createRequestId();
    this.pruneStrandedTabs();

    const request = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      ...(input.cwd ? { cwd: input.cwd } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
      command: input.command,
    });

    if (!request.success) {
      return browserToolsFailure({
        requestId,
        code: "browser_unknown_error",
        message: formatBrowserAutomationValidationError(request.error.issues[0]?.message),
      });
    }

    if (request.data.command.command === "list_tabs") {
      return this.diagnoseStall(
        "list_tabs",
        await this.executeListTabs({
          request: request.data,
          timeoutMs: input.timeoutMs ?? this.defaultTimeoutMs,
        }),
      );
    }

    const host = this.selectHostForCommand(request.data.command, requestId);
    if (!host.ok) {
      return host.payload;
    }

    const unsupported = this.unsupportedCommandFailure({
      host: host.value,
      commandName: request.data.command.command,
      requestId,
      command: request.data.command,
    });
    if (unsupported) {
      return unsupported;
    }

    const pageSnapshotBudget = requestsPageSnapshot(request.data.command)
      ? PAGE_SNAPSHOT_TIMEOUT_BUDGET_MS
      : 0;
    return this.diagnoseStall(
      request.data.command.command,
      await this.sendRequest({
        host: host.value,
        request: {
          ...request.data,
          command: withoutUnsupportedArgs(request.data.command, host.value.supportedCommands),
        },
        timeoutMs: (input.timeoutMs ?? this.defaultTimeoutMs) + pageSnapshotBudget,
      }),
    );
  }

  /**
   * Delta 92. A host that sent no answer, or whose app reported its main process blocked, is
   * checked for an open macOS security prompt: the tool result then names it, and the stall
   * listener (the phone push) hears about it. An answered command ends the stall episode;
   * list_tabs does not count, since the desktop renderer can answer it from its own state.
   */
  private async diagnoseStall(
    commandName: BrowserAutomationCommandName,
    payload: BrowserToolsResponsePayload,
  ): Promise<BrowserToolsResponsePayload> {
    if (payload.ok) {
      if (commandName !== "list_tabs") this.stallListener?.answered();
      return payload;
    }
    const hostUnresponsive = payload.error.hostUnresponsive === true;
    if (!hostUnresponsive && !unansweredTimeouts.has(payload)) {
      return payload;
    }
    const securityPrompt = (await this.securityPromptProbe?.()) === true;
    if (hostUnresponsive || securityPrompt) {
      this.stallListener?.stalled({ securityPrompt });
    }
    if (!securityPrompt) {
      return payload;
    }
    return {
      ...payload,
      error: { ...payload.error, message: `${payload.error.message} ${SECURITY_PROMPT_HINT}` },
    };
  }

  /**
   * Takes the host's answer. Delta 161: also an answer the WebSocket layer could not validate
   * (`unknown`), so the waiting tool call fails at once with the validation error instead of
   * timing out.
   */
  public receiveResponse(response: unknown): boolean {
    const parsed = BrowserAutomationExecuteResponseSchema.safeParse(response);
    if (!parsed.success) {
      const requestId = getBrowserAutomationResponseRequestId(response);
      if (!requestId) {
        return false;
      }

      const pending = this.pending.get(requestId);
      if (!pending) {
        return false;
      }

      this.pending.delete(requestId);
      clearTimeout(pending.timeout);
      pending.resolve(
        browserToolsFailure({
          requestId,
          code: "browser_unknown_error",
          message: formatBrowserAutomationResponseValidationError(parsed.error.issues[0]?.message),
        }),
      );
      return true;
    }

    const pending = this.pending.get(parsed.data.payload.requestId);
    if (!pending) {
      return false;
    }

    this.pending.delete(parsed.data.payload.requestId);
    clearTimeout(pending.timeout);
    this.forgetClosedTabs(pending, parsed.data.payload);
    if (pending.rememberAffinity) {
      this.rememberBrowserHostForPayload(pending.clientId, parsed.data.payload, {
        fullTabList: pending.fullTabList,
      });
    }
    pending.resolve(parsed.data.payload);
    return true;
  }

  /**
   * Delta 161: a tab closed by a person or by auto-close never goes through close_tab; the host
   * reports it as a tab_closed event, or answers a command on it with a tab-gone error.
   */
  private forgetClosedTabs(
    pending: PendingBrowserToolsRequest,
    payload: BrowserAutomationExecuteResponse["payload"],
  ): void {
    if (payload.ok) {
      for (const event of payload.events ?? []) {
        if (event.type === "tab_closed") this.forgetBrowserTab(event.browserId);
      }
      return;
    }
    if (
      pending.browserId &&
      TAB_GONE_ERROR_CODES.has(payload.error.code) &&
      this.browserHostByBrowserId.get(pending.browserId) === pending.clientId
    ) {
      this.forgetBrowserTab(pending.browserId);
    }
  }

  private async executeListTabs(params: {
    request: BrowserAutomationExecuteRequest;
    timeoutMs: number;
  }): Promise<BrowserToolsResponsePayload> {
    const hosts = Array.from(this.clients.values());
    if (hosts.length === 0) {
      return this.noBrowserHostFailure(params.request.requestId);
    }

    for (const host of hosts) {
      const unsupported = this.unsupportedCommandFailure({
        host,
        commandName: "list_tabs",
        requestId: params.request.requestId,
      });
      if (unsupported) {
        return unsupported;
      }
    }

    if (hosts.length === 1) {
      return this.sendRequest({
        host: hosts[0],
        request: params.request,
        timeoutMs: params.timeoutMs,
      });
    }

    const hostResponses = await Promise.all(
      hosts.map(async (host) => ({
        host,
        payload: await this.sendRequest({
          host,
          request: {
            ...params.request,
            requestId: `${params.request.requestId}:${host.client.id}`,
          },
          rememberAffinity: false,
          timeoutMs: params.timeoutMs,
        }),
      })),
    );

    // Daseo delta 91: one host that does not answer (an app window that is closing, a stuck
    // renderer) no longer hides the tabs of the hosts that did. Only when every host failed is
    // the list a failure.
    const answered = hostResponses.filter(({ payload }) => payload.ok);
    if (answered.length === 0) {
      const first = hostResponses[0]!.payload;
      const failure = withBrowserToolsRequestId(first, params.request.requestId);
      if (unansweredTimeouts.has(first)) unansweredTimeouts.add(failure);
      return failure;
    }

    for (const { host, payload } of answered) {
      this.rememberBrowserHostForPayload(host.client.id, payload, {
        fullTabList: params.request.workspaceId === undefined,
      });
    }

    return {
      requestId: params.request.requestId,
      ok: true,
      result: {
        command: "list_tabs",
        tabs: answered.flatMap(({ payload }) =>
          payload.ok && payload.result.command === "list_tabs" ? payload.result.tabs : [],
        ),
      },
    };
  }

  private selectHostForCommand(
    command: BrowserAutomationCommand,
    requestId: string,
  ):
    | { ok: true; value: RegisteredBrowserHost }
    | { ok: false; payload: BrowserToolsResponsePayload } {
    if (command.command === "new_tab") {
      const host = this.selectMostRecentlyRegisteredHost();
      return host
        ? { ok: true, value: host }
        : { ok: false, payload: this.noBrowserHostFailure(requestId) };
    }

    const browserId = getBrowserIdForCommand(command);
    if (!browserId) {
      const host = this.selectMostRecentlyRegisteredHost();
      return host
        ? { ok: true, value: host }
        : { ok: false, payload: this.noBrowserHostFailure(requestId) };
    }

    const ownerClientId = this.browserHostByBrowserId.get(browserId);
    if (ownerClientId) {
      const host = this.clients.get(ownerClientId);
      if (host) {
        return { ok: true, value: host };
      }
      return {
        ok: false,
        payload: this.strandedBrowserTabFailure({ requestId, browserId }),
      };
    }

    const strandedOwnerClientId = this.strandedBrowserHostByBrowserId.get(browserId)?.clientId;
    if (strandedOwnerClientId) {
      const reconnectedHost = this.clients.get(strandedOwnerClientId);
      if (reconnectedHost) {
        this.strandedBrowserHostByBrowserId.delete(browserId);
        this.browserHostByBrowserId.set(browserId, strandedOwnerClientId);
        return { ok: true, value: reconnectedHost };
      }
      return {
        ok: false,
        payload: this.strandedBrowserTabFailure({ requestId, browserId }),
      };
    }

    if (this.clients.size === 1) {
      const host = this.selectMostRecentlyRegisteredHost();
      if (host) {
        return { ok: true, value: host };
      }
    }

    if (this.clients.size === 0) {
      return { ok: false, payload: this.noBrowserHostFailure(requestId) };
    }

    return {
      ok: false,
      payload: browserToolsFailure({
        requestId,
        code: "browser_tab_not_found",
        message: `Browser tab ${browserId} is not associated with a connected browser automation host. Call browser_list_tabs and use one of the returned browserId values.`,
      }),
    };
  }

  private selectMostRecentlyRegisteredHost(): RegisteredBrowserHost | null {
    let selected: RegisteredBrowserHost | null = null;
    for (const host of this.clients.values()) {
      selected = host;
    }
    return selected;
  }

  private unsupportedCommandFailure(params: {
    host: RegisteredBrowserHost;
    commandName: BrowserAutomationCommandName;
    requestId: string;
    command?: BrowserAutomationCommand;
  }): BrowserToolsResponsePayload | null {
    if (params.host.supportedCommands.has(params.commandName)) {
      // Delta 93: a host that cannot answer dialogs predates the `dialog` argument, and its
      // strict argument schema would reject the whole command.
      if (
        params.command &&
        hasDialogPreArm(params.command) &&
        !params.host.supportedCommands.has("handle_dialog")
      ) {
        return browserToolsFailure({
          requestId: params.requestId,
          code: "browser_unsupported",
          message: `The dialog argument needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Call without it; the dialog is then handled by the app's own policy.`,
        });
      }
      // Delta 104: an older host's strict action arguments would reject `snapshot`; the action is
      // not run, so nothing happens twice when the agent retries without it.
      if (
        params.command &&
        params.command.command !== "settle" &&
        requestsPageSnapshot(params.command) &&
        !params.host.supportedCommands.has("settle")
      ) {
        return browserToolsFailure({
          requestId: params.requestId,
          code: "browser_unsupported",
          message: `snapshot needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Call without it, then browser_snapshot.`,
        });
      }
      // Delta 99: response headers in a list came with network_export; an older host's strict
      // network arguments would reject the whole list.
      if (
        params.command?.command === "network" &&
        params.command.args.includeResponseHeaders === true &&
        !params.host.supportedCommands.has("network_export")
      ) {
        return browserToolsFailure({
          requestId: params.requestId,
          code: "browser_unsupported",
          message: `includeResponseHeaders needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Update the Daseo app, or list without it.`,
        });
      }
      return null;
    }
    if (params.commandName === "passkey_use") {
      return browserToolsFailure({
        requestId: params.requestId,
        code: "browser_unsupported",
        message: `browser_passkeys use needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Update the Daseo app; until then click the site's passkey button.`,
      });
    }
    if (params.commandName === "keep_tab") {
      return browserToolsFailure({
        requestId: params.requestId,
        code: "browser_unsupported",
        message: `browser_keep_tab needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Update the Daseo app; this one keeps a finished agent's unseen tabs for hours anyway.`,
      });
    }
    if (params.commandName === "settle") {
      return browserToolsFailure({
        requestId: params.requestId,
        code: "browser_unsupported",
        message: `Waiting for the page to settle needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Update the Daseo app; until then use browser_wait with text, selector, or load networkidle, then browser_snapshot.`,
      });
    }
    if (params.commandName === "network_export") {
      return browserToolsFailure({
        requestId: params.requestId,
        code: "browser_unsupported",
        message: `browser_network export needs a newer Daseo desktop app than the ${describeBrowserHost(params.host)}. Update the Daseo app; until then use action list.`,
      });
    }
    return browserToolsFailure({
      requestId: params.requestId,
      code: "browser_unsupported",
      message: `Browser automation command "${params.commandName}" is not supported by the ${describeBrowserHost(params.host)}.`,
    });
  }

  private noBrowserHostFailure(requestId: string): BrowserToolsResponsePayload {
    return browserToolsFailure({
      requestId,
      code: "browser_no_host",
      message: describeMissingBrowserHost(this.hostPresence, this.now()),
      retryable: true,
    });
  }

  private strandedBrowserTabFailure(params: {
    requestId: string;
    browserId: string;
  }): BrowserToolsResponsePayload {
    return browserToolsFailure({
      requestId: params.requestId,
      code: "browser_no_host",
      message: `The app hosting browser tab ${params.browserId} disconnected.`,
      retryable: true,
    });
  }

  private rememberBrowserHostForPayload(
    clientId: string,
    payload: BrowserToolsResponsePayload,
    options: { fullTabList: boolean },
  ): void {
    if (!payload.ok) {
      return;
    }

    if (payload.result.command === "list_tabs") {
      if (options.fullTabList) {
        // Delta 161: an unscoped list is every tab this host has; the rest are gone.
        const listed = new Set(payload.result.tabs.map((tab) => tab.browserId));
        for (const [browserId, ownerClientId] of this.browserHostByBrowserId) {
          if (ownerClientId === clientId && !listed.has(browserId)) {
            this.browserHostByBrowserId.delete(browserId);
          }
        }
      }
      for (const tab of payload.result.tabs) {
        this.browserHostByBrowserId.set(tab.browserId, clientId);
        this.strandedBrowserHostByBrowserId.delete(tab.browserId);
      }
      return;
    }

    if (payload.result.command === "close_tab") {
      this.browserHostByBrowserId.delete(payload.result.browserId);
      this.strandedBrowserHostByBrowserId.delete(payload.result.browserId);
      return;
    }

    if ("browserId" in payload.result) {
      this.browserHostByBrowserId.set(payload.result.browserId, clientId);
      this.strandedBrowserHostByBrowserId.delete(payload.result.browserId);
    }
  }

  /** The tab's list_tabs entry when the host reports it still loading. */
  private async probeLoadingTab(params: {
    host: RegisteredBrowserHost;
    browserId: string;
    requestId: string;
    timeoutMs: number;
  }): Promise<BrowserTabInfo | null> {
    const request = BrowserAutomationExecuteRequestSchema.safeParse({
      type: "browser.automation.execute.request",
      requestId: params.requestId,
      command: { command: "list_tabs", args: {} },
    });
    if (!request.success) {
      return null;
    }
    const payload = await this.sendRequest({
      host: params.host,
      request: request.data,
      rememberAffinity: false,
      timeoutMs: params.timeoutMs,
    });
    if (!payload.ok || payload.result.command !== "list_tabs") {
      return null;
    }
    return (
      payload.result.tabs.find((tab) => tab.browserId === params.browserId && tab.isLoading) ?? null
    );
  }

  /** Drop a pending request nobody waits for anymore; its response is then ignored. */
  private cancelPending(requestId: string): void {
    const pending = this.pending.get(requestId);
    if (!pending) {
      return;
    }
    this.pending.delete(requestId);
    clearTimeout(pending.timeout);
  }

  private sendRequest(params: {
    host: RegisteredBrowserHost;
    request: BrowserAutomationExecuteRequest;
    rememberAffinity?: boolean;
    timeoutMs: number;
  }): Promise<BrowserToolsResponsePayload> {
    const { host, request, timeoutMs } = params;
    const client = host.client;
    let loadingTab: BrowserTabInfo | null = null;

    const settled = new Promise<BrowserToolsResponsePayload>((resolve) => {
      const timeout = setTimeout(() => {
        if (!this.pending.delete(request.requestId)) {
          return;
        }
        const failure = browserToolsFailure({
          requestId: request.requestId,
          code: "browser_timeout",
          message: loadingTab
            ? formatStillLoadingMessage(loadingTab)
            : `The browser did not respond within ${timeoutMs}ms. Try again or check the browser host.`,
          retryable: true,
        });
        if (!loadingTab) unansweredTimeouts.add(failure);
        resolve(failure);
      }, timeoutMs);

      this.pending.set(request.requestId, {
        clientId: client.id,
        rememberAffinity: params.rememberAffinity ?? true,
        browserId: getBrowserIdForCommand(request.command),
        fullTabList: request.command.command === "list_tabs" && request.workspaceId === undefined,
        timeout,
        resolve,
      });

      try {
        Promise.resolve(client.sendBrowserAutomationRequest(request)).catch((error: unknown) => {
          resolveSendFailure({
            requestId: request.requestId,
            pending: this.pending,
            timeout,
            resolve,
            error,
          });
        });
      } catch (error) {
        resolveSendFailure({
          requestId: request.requestId,
          pending: this.pending,
          timeout,
          resolve,
          error,
        });
      }
    });

    const browserId = getBrowserIdForCommand(request.command);
    if (!browserId || !host.supportedCommands.has("list_tabs")) {
      return settled;
    }
    const probeRequestId = `${request.requestId}:loading-probe`;
    const lead = Math.min(LOADING_PROBE_LEAD_MS, Math.floor(timeoutMs / 3));
    const probe = async (): Promise<void> => {
      loadingTab = await this.probeLoadingTab({
        host,
        browserId,
        requestId: probeRequestId,
        timeoutMs: lead,
      });
    };
    const probeTimer = setTimeout(() => void probe(), timeoutMs - lead);
    return settled.finally(() => {
      clearTimeout(probeTimer);
      this.cancelPending(probeRequestId);
    });
  }
}

function formatStillLoadingMessage(tab: BrowserTabInfo): string {
  const duration =
    tab.loadingForMs === undefined
      ? "is still loading"
      : `has been loading ${Math.round(tab.loadingForMs / 1000)}s`;
  const url = tab.url ? ` (url: ${tab.url})` : "";
  return `Tab ${tab.browserId} ${duration}${url}. The page has not finished loading; try browser_reload, a different URL, or wait.`;
}

function getBrowserIdForCommand(command: BrowserAutomationCommand): string | null {
  if (command.command === "list_tabs" || command.command === "new_tab") {
    return null;
  }
  // passkeys list/delete need no tab; status names one.
  return command.args.browserId ?? null;
}

function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** Delta 170: tells the agent whether a desktop app was the host before, and since when not. */
function describeMissingBrowserHost(presence: BrowserHostPresence, now: number): string {
  if (presence.status === "gone") {
    const hostKind = presence.hostKind.trim() || "browser host";
    return (
      `No browser automation host is connected. The ${hostKind} that hosted the browser ` +
      `disconnected ${formatElapsed(now - presence.since)} ago ` +
      `(${new Date(presence.since).toISOString()}) and has not reconnected; it reconnects by ` +
      `itself while it runs, so a longer gap means the Daseo app is not running on the Mac.`
    );
  }
  if (presence.status === "never_connected") {
    return (
      `No browser automation host is connected. No Daseo desktop app has connected since the ` +
      `daemon started ${formatElapsed(now - presence.since)} ago; browser tools need the Daseo ` +
      `app running on the Mac.`
    );
  }
  return "No browser automation host is connected.";
}

function describeBrowserHost(host: RegisteredBrowserHost): string {
  const hostKind = host.client.hostKind.trim();
  return hostKind || "browser host";
}

function withBrowserToolsRequestId(
  payload: BrowserToolsResponsePayload,
  requestId: string,
): BrowserToolsResponsePayload {
  return { ...payload, requestId } as BrowserToolsResponsePayload;
}

function resolveSendFailure(params: {
  requestId: string;
  pending: Map<string, PendingBrowserToolsRequest>;
  timeout: ReturnType<typeof setTimeout>;
  resolve: (payload: BrowserToolsResponsePayload) => void;
  error: unknown;
}): void {
  if (!params.pending.delete(params.requestId)) {
    return;
  }
  clearTimeout(params.timeout);
  params.resolve(
    browserToolsFailure({
      requestId: params.requestId,
      code: "browser_unknown_error",
      message: formatBrowserAutomationSendError(params.error),
    }),
  );
}

function formatBrowserAutomationValidationError(message: string | undefined): string {
  if (!message) {
    return "Browser automation request is invalid.";
  }
  return `Browser automation request is invalid: ${message}.`;
}

function formatBrowserAutomationResponseValidationError(message: string | undefined): string {
  if (!message) {
    return "Browser automation response is invalid.";
  }
  return `Browser automation response is invalid: ${message}.`;
}

function formatBrowserAutomationSendError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return `Browser automation request failed to send: ${error.message}`;
  }
  return `Browser automation request failed to send: ${String(error)}`;
}

function getBrowserAutomationResponseRequestId(response: unknown): string | null {
  if (!isRecord(response)) {
    return null;
  }
  const payload = response.payload;
  if (!isRecord(payload) || typeof payload.requestId !== "string") {
    return null;
  }
  return payload.requestId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
