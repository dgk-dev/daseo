/**
 * @vitest-environment jsdom
 */
import React, { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type {
  AgentBackgroundWaitsPayload,
  AgentSnapshotPayload,
} from "@getpaseo/protocol/messages";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";

const host = vi.hoisted(() => ({ connected: true }));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => host.connected,
}));
vi.mock("@/components/message", () => ({ STREAM_METADATA_FONT_SIZE: 13 }));
vi.mock("@/components/braille-spinner", () => ({
  BrailleSpinner: () => <span data-testid="spinner" />,
}));
vi.mock("@/hooks/use-archive-agent", () => ({
  usePendingArchiveAgentIds: () => NO_PENDING_ARCHIVE,
}));
const NO_PENDING_ARCHIVE = new Set<string>();

import { useSessionStore } from "@/stores/session-store";
import { useSubagentProgressFacts, useSubagentsForParent } from "@/subagents/select";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { BackgroundWaitLine, BackgroundWaits } from "./background-wait-line";
import { useHeldWaits } from "./held-waits";
import { selectAgentBackgroundWaits } from "./select";

const SERVER = "server-1";
const NOW = Date.UTC(2026, 11, 23, 9, 0, 0);
const ago = (seconds: number) => NOW - seconds * 1000;

function snapshot(overrides: Partial<AgentSnapshotPayload> = {}): AgentSnapshotPayload {
  return {
    id: "agent",
    provider: "pi",
    cwd: "/repo",
    model: null,
    createdAt: new Date(ago(3600)).toISOString(),
    updatedAt: new Date(ago(600)).toISOString(),
    lastUserMessageAt: null,
    status: "idle",
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Agent",
    labels: {},
    ...overrides,
  };
}

function setAgents(...snapshots: AgentSnapshotPayload[]) {
  useSessionStore
    .getState()
    .setAgents(
      SERVER,
      new Map(snapshots.map((entry) => [entry.id, normalizeAgentSnapshot(entry, SERVER)])),
    );
}

const pushCheck = (seconds: number) => ({
  id: "push",
  label: "push check",
  startedAt: ago(192),
  changedAt: ago(seconds),
  activeAt: ago(seconds),
  outputAt: ago(seconds),
  line: "office-typecheck passed",
  done: 4,
  total: 7,
});
const stuckInstall = {
  id: "install",
  label: "phone install",
  startedAt: ago(840),
  changedAt: ago(420),
  activeAt: ago(420),
};
const waits = (
  overrides: Partial<AgentBackgroundWaitsPayload> = {},
): AgentBackgroundWaitsPayload => ({
  pending: 1,
  labels: ["push check"],
  observedAt: ago(1),
  items: [pushCheck(8)],
  ...overrides,
});

const nothingPending = { pending: 0, labels: [] };
const oneWait = waits();
const gap = { pending: 1, labels: ["push check"], observedAt: NOW };
const unobserved = { pending: 3, labels: ["web build", "deploy", "log"] };

describe("background wait line", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
      value: true,
      configurable: true,
    });
    vi.useFakeTimers({ now: NOW });
    host.connected = true;
    useSessionStore.getState().initializeSession(SERVER, null as unknown as DaemonClient);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    useSessionStore.getState().clearSession(SERVER);
    vi.useRealTimers();
  });

  const render = (element: React.ReactElement) => act(() => root.render(element));
  const byId = (id: string) => container.querySelector(`[data-testid="${id}"]`);
  const text = (id: string) => byId(id)?.textContent;

  it("shows the leading wait, its count, state and output, and how many more wait", () => {
    render(<BackgroundWaits waits={waits({ pending: 3 })} hostConnected />);

    expect(text("turn-background-wait-label")).toBe("push check");
    expect(text("background-wait-progress")).toBe("4/7");
    expect(text("turn-background-wait-status")).toBe("· 8s ago");
    expect(text("turn-background-wait-output")).toBe("office-typecheck passed");
    expect(text("turn-background-wait-more")).toBe("+2");
    expect(byId("spinner")).not.toBeNull();
  });

  it("ticks on its own between reports", () => {
    render(<BackgroundWaits waits={waits()} hostConnected />);
    act(() => vi.advanceTimersByTime(3000));
    expect(text("turn-background-wait-status")).toBe("· 11s ago");
  });

  it("stops the spinner once a wait is quiet, lost, or not checked", () => {
    render(<BackgroundWaits waits={waits({ items: [stuckInstall] })} hostConnected />);
    expect(text("background-wait-glyph-quiet")).toBe("!");
    expect(byId("spinner")).toBeNull();

    render(<BackgroundWaits waits={waits()} hostConnected={false} />);
    expect(text("background-wait-glyph-unchecked")).toBe("-");
    expect(byId("spinner")).toBeNull();

    const lost = [{ label: "push", at: ago(480), cause: "daemon_restart" }];
    render(<BackgroundWaits waits={waits({ pending: 0, items: [], lost })} hostConnected />);
    expect(text("background-wait-glyph-lost")).toBe("✘");
    expect(byId("spinner")).toBeNull();
  });

  it("opens to one row per wait and closes again, with its state in the control", () => {
    render(
      <BackgroundWaits
        waits={waits({ pending: 2, items: [pushCheck(8), stuckInstall] })}
        hostConnected
      />,
    );
    const toggle = byId("turn-background-wait-toggle") as HTMLElement;
    expect(toggle.getAttribute("role")).toBe("button");
    expect(toggle.getAttribute("aria-label")).toBe(
      "Background work: phone install, no change, 1 more",
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(text("background-wait-detail-quiet")).toBe("no change for 7min");
    expect(text("background-wait-detail-moving")).toBe("8s ago · office-typecheck passed");

    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(byId("turn-background-wait-list")).toBeNull();
  });

  it("reads as before for an older extension, with nothing to press", () => {
    render(<BackgroundWaits waits={unobserved} hostConnected={false} />);
    expect(text("turn-background-wait-label")).toBe("Waiting in background · web build +2");
    expect(byId("spinner")).not.toBeNull();
    expect(byId("turn-background-wait-toggle")).toBeNull();
  });

  it("keeps the last facts for up to 5 s while the host lists none", () => {
    render(<BackgroundWaits waits={waits()} hostConnected />);
    render(<BackgroundWaits waits={gap} hostConnected />);
    expect(text("turn-background-wait-status")).toBe("· 8s ago");
    act(() => vi.advanceTimersByTime(4000));
    expect(text("turn-background-wait-status")).toBe("· 12s ago");

    act(() => vi.advanceTimersByTime(1000));
    expect(text("turn-background-wait-label")).toBe("Waiting in background · push check");

    render(<BackgroundWaits waits={waits({ observedAt: NOW })} hostConnected />);
    expect(text("turn-background-wait-label")).toBe("push check");
  });

  it("does not hand the facts of finished waits to a later one", () => {
    function Held({ reported }: { reported: AgentBackgroundWaitsPayload }) {
      return <i data-testid="held">{String(useHeldWaits(reported, NOW).items?.length ?? 0)}</i>;
    }
    render(<Held reported={oneWait} />);
    render(<Held reported={unobserved} />);
    expect(text("held")).toBe("1");
    render(<Held reported={oneWait} />);
    render(<Held reported={nothingPending} />);
    render(<Held reported={unobserved} />);
    expect(text("held")).toBe("0");
  });

  it("reads the agent's waits from the store, lost ones also after its process ended", () => {
    setAgents(snapshot({ backgroundWaits: waits() }));
    render(<BackgroundWaitLine serverId={SERVER} agentId="agent" />);
    expect(text("turn-background-wait-label")).toBe("push check");

    const lost = [{ label: "push", at: ago(480), cause: "pi_exit" }];
    act(() =>
      setAgents(snapshot({ status: "error", backgroundWaits: { pending: 0, labels: [], lost } })),
    );
    expect(text("turn-background-wait-status")).toContain("lost");

    act(() => setAgents(snapshot({ status: "error", backgroundWaits: waits() })));
    expect(text("turn-background-wait-status")).toBe("· 8s ago");

    act(() => setAgents(snapshot({ status: "running", backgroundWaits: waits() })));
    expect(byId("turn-background-wait-indicator")).toBeNull();
  });

  it("does not re-render the conversation or the composer for reports that only move times", () => {
    const renders = { conversation: 0, composer: 0, track: 0 };
    const childIds = ["child"];
    // The subscriptions the stream view, the composer's parent and the track's leaves hold.
    function Conversation() {
      useSessionStore((state) => selectAgentBackgroundWaits(state, SERVER, "agent") !== undefined);
      useRef(renders).current.conversation += 1;
      return null;
    }
    function ComposerSection() {
      useSubagentsForParent({ serverId: SERVER, parentAgentId: "agent" });
      useRef(renders).current.composer += 1;
      return null;
    }
    function TrackLeaf() {
      const at = useSubagentProgressFacts(SERVER, childIds).get("child")?.workPulse?.at;
      useRef(renders).current.track += 1;
      return <i data-testid="pulse">{at}</i>;
    }
    const report = (seconds: number) =>
      setAgents(
        snapshot({
          backgroundWaits: waits({ observedAt: ago(seconds), items: [pushCheck(seconds)] }),
        }),
        snapshot({
          id: "child",
          labels: { [PARENT_AGENT_ID_LABEL]: "agent" },
          backgroundWaits: waits({ observedAt: ago(seconds), items: [pushCheck(seconds)] }),
          workPulse: { at: ago(seconds), text: "bash" },
        }),
      );
    report(20);
    render(
      <>
        <Conversation />
        <ComposerSection />
        <TrackLeaf />
      </>,
    );
    const before = { ...renders };
    act(() => report(10));
    act(() => report(5));

    expect(text("pulse")).toBe(String(ago(5)));
    expect(renders.track).toBeGreaterThan(before.track);
    expect(renders).toMatchObject({
      conversation: before.conversation,
      composer: before.composer,
    });
  });
});
