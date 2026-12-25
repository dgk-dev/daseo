import React, { memo, useCallback, useMemo, type ReactNode } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { Theme } from "@/styles/theme";
import type { TurnTiming } from "@/timeline/turn-time";
import type { StreamItem } from "@/types/stream";
import {
  collectAssistantTurnContentForStreamRenderStrategy,
  type StreamStrategy,
} from "./strategy";
import { resolveAssistantTurnForkBoundary, type AssistantTurnForkBoundary } from "./turn-boundary";
import {
  AssistantTurnFooter,
  LiveElapsed,
  STREAM_METADATA_FONT_SIZE,
  type AssistantForkTarget,
} from "@/components/message";
import type { TurnFooterHost } from "./layout";
import { AssistantForkMenu } from "@/components/assistant-fork-menu";
import { BrailleSpinner } from "@/components/braille-spinner";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { useCollapsedWork } from "./collapsed-work-context";
import type { ActiveCompaction } from "./compaction-presentation";
import { BackgroundWaitLine } from "@/background-progress/background-wait-line";

const ThemedBrailleSpinner = withUnistyles(BrailleSpinner);
const workingIndicatorColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

export type TurnContentStrategy = StreamStrategy;
export type AssistantTurnForkHandler = (input: {
  target: AssistantForkTarget;
  boundary: AssistantTurnForkBoundary;
}) => Promise<void> | void;
/**
 * Fork handler for the turn that is still streaming. It deliberately takes no
 * boundary: `selectForkContextRows` projects the entire timeline when neither
 * boundary field is given, which is what captures the partially streamed text
 * the user is watching. Pinning a boundary here would silently drop the live
 * response — the opposite of what a fork button next to the loader promises.
 *
 * Kept separate from `AssistantTurnForkHandler` (whose `boundary` stays
 * required) so the compiler keeps enforcing that completed turns always pin one.
 */
export type InFlightTurnForkHandler = (target: AssistantForkTarget) => Promise<void> | void;

/**
 * Daseo delta 30: the agent whose background waits (pi-local `wait_for`) will still wake it, or
 * died. Only its identity: the line reads the waits itself (delta 180).
 */
export interface BackgroundWaitTarget {
  serverId: string;
  agentId: string;
}

export const TurnFooter = memo(function TurnFooter({
  isRunning,
  inFlightTurnStartedAt,
  activeCompaction = null,
  host,
  strategy,
  supportsTimelineCursor,
  onForkAssistantTurn,
  onForkInFlightTurn,
  backgroundWait = null,
}: {
  isRunning: boolean;
  inFlightTurnStartedAt: Date | null;
  activeCompaction?: ActiveCompaction | null;
  backgroundWait?: BackgroundWaitTarget | null;
  host: TurnFooterHost | null;
  strategy: TurnContentStrategy;
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
  onForkInFlightTurn?: InFlightTurnForkHandler;
}) {
  if (isRunning) {
    return (
      <TurnFooterRow>
        <RunningTurnFooter
          inFlightTurnStartedAt={inFlightTurnStartedAt}
          activeCompaction={activeCompaction}
          onForkInFlightTurn={onForkInFlightTurn}
        />
      </TurnFooterRow>
    );
  }
  if (backgroundWait) {
    // The last answer is complete, so its actions stay; the wait reads as work in progress below.
    return (
      <TurnFooterRow>
        {host ? (
          <CompletedTurnFooter
            strategy={strategy}
            items={host.items}
            timing={host.timing}
            startIndex={host.startIndex}
            supportsTimelineCursor={supportsTimelineCursor}
            onForkAssistantTurn={onForkAssistantTurn}
            hasTrailingRow
          />
        ) : null}
        <View style={stylesheet.backgroundWaitSlot}>
          <BackgroundWaitLine serverId={backgroundWait.serverId} agentId={backgroundWait.agentId} />
        </View>
      </TurnFooterRow>
    );
  }
  if (!host) {
    return null;
  }
  return (
    <CompletedTurnFooterRow
      strategy={strategy}
      items={host.items}
      timing={host.timing}
      startIndex={host.startIndex}
      supportsTimelineCursor={supportsTimelineCursor}
      onForkAssistantTurn={onForkAssistantTurn}
    />
  );
});

export const CompletedTurnFooterRow = memo(function CompletedTurnFooterRow({
  strategy,
  items,
  timing,
  startIndex,
  supportsTimelineCursor,
  onForkAssistantTurn,
}: {
  strategy: TurnContentStrategy;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
}) {
  return (
    <TurnFooterRow>
      <CompletedTurnFooter
        strategy={strategy}
        items={items}
        timing={timing}
        startIndex={startIndex}
        supportsTimelineCursor={supportsTimelineCursor}
        onForkAssistantTurn={onForkAssistantTurn}
      />
    </TurnFooterRow>
  );
});

const WorkingIndicator = memo(function WorkingIndicator({
  inFlightTurnStartedAt = null,
  activeCompaction = null,
  onForkInFlightTurn,
}: {
  inFlightTurnStartedAt?: Date | null;
  activeCompaction?: ActiveCompaction | null;
  onForkInFlightTurn?: InFlightTurnForkHandler;
}) {
  const active = useRetainedPanelActive();
  const { t } = useTranslation();
  // Compaction owns its own wall clock while it runs, like Codex's status
  // header: the turn's elapsed time keeps counting but says nothing about how
  // long the model has been waiting for context to shrink.
  const startedAt = activeCompaction?.startedAt ?? inFlightTurnStartedAt;
  return (
    <View style={stylesheet.turnFooterContent}>
      <View style={stylesheet.workingLoader}>
        <ThemedBrailleSpinner
          size={14}
          uniProps={workingIndicatorColorMapping}
          testID="turn-working-spinner"
        />
      </View>
      {activeCompaction ? (
        <Text style={stylesheet.compactingLabel} testID="turn-compacting-label">
          {t("message.compaction.loading")}
        </Text>
      ) : null}
      {/* Match the completed-turn footer: actions precede timing metadata. */}
      {onForkInFlightTurn ? <AssistantForkMenu onFork={onForkInFlightTurn} /> : null}
      {startedAt ? (
        <LiveElapsed
          startedAt={startedAt}
          active={active}
          style={stylesheet.workingElapsed}
          testID="turn-working-elapsed"
        />
      ) : null}
    </View>
  );
});

function RunningTurnFooter({
  inFlightTurnStartedAt,
  activeCompaction,
  onForkInFlightTurn,
}: {
  inFlightTurnStartedAt: Date | null;
  activeCompaction: ActiveCompaction | null;
  onForkInFlightTurn?: InFlightTurnForkHandler;
}) {
  return (
    <View style={stylesheet.turnFooterSlot} testID="turn-working-indicator">
      <WorkingIndicator
        inFlightTurnStartedAt={inFlightTurnStartedAt}
        activeCompaction={activeCompaction}
        onForkInFlightTurn={onForkInFlightTurn}
      />
    </View>
  );
}

function CompletedTurnFooter({
  strategy,
  items,
  timing,
  startIndex,
  supportsTimelineCursor,
  onForkAssistantTurn,
  hasTrailingRow = false,
}: {
  strategy: TurnContentStrategy;
  items: StreamItem[];
  timing?: TurnTiming;
  startIndex: number;
  supportsTimelineCursor: boolean;
  onForkAssistantTurn?: AssistantTurnForkHandler;
  /** Another footer row follows, which owns the bottom spacing. */
  hasTrailingRow?: boolean;
}) {
  const getContent = useCallback(
    () =>
      collectAssistantTurnContentForStreamRenderStrategy({
        strategy,
        items,
        startIndex,
      }),
    [strategy, items, startIndex],
  );
  const boundary = resolveAssistantTurnForkBoundary({
    items,
    startIndex,
    supportsTimelineCursor,
  });
  const handleFork = useCallback(
    (target: AssistantForkTarget) => {
      if (!boundary) {
        return;
      }
      return onForkAssistantTurn?.({ target, boundary });
    },
    [boundary, onForkAssistantTurn],
  );
  const turnKey = items[startIndex]?.id;
  const collapsedWork = useCollapsedWork();
  // The Codex-style "Worked for …" row above the message already shows the
  // duration when it covers the whole turn; avoid repeating it here. A turn he
  // sent messages into has a row per part, so the footer then gives the total.
  // The end time is the footer's alone, so it stays (Daseo delta 32).
  const workRowDurationMs =
    turnKey && (collapsedWork?.getWorkCount(turnKey) ?? 0) > 0
      ? collapsedWork?.getDurationMs(turnKey)
      : undefined;
  const isDurationShownAbove =
    workRowDurationMs !== undefined && workRowDurationMs === timing?.durationMs;
  return (
    <View style={hasTrailingRow ? stylesheet.turnFooterSlotStacked : stylesheet.turnFooterSlot}>
      <AssistantTurnFooter
        getContent={getContent}
        completedAt={timing?.completedAt}
        durationMs={isDurationShownAbove ? undefined : timing?.durationMs}
        onFork={boundary && onForkAssistantTurn ? handleFork : undefined}
      />
    </View>
  );
}

function TurnFooterRow({ children }: { children: ReactNode }) {
  const rowStyle = useMemo(() => [stylesheet.streamItemWrapper, stylesheet.turnFooterRow], []);
  return <View style={rowStyle}>{children}</View>;
}

const stylesheet = StyleSheet.create((theme) => ({
  streamItemWrapper: {
    width: "100%",
    paddingHorizontal: theme.spacing[2],
  },
  turnFooterRow: {
    marginTop: theme.spacing[4],
  },
  turnFooterSlot: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    minHeight: 24,
    paddingBottom: theme.spacing[6],
  },
  // The whole row, so the line can use its width; the same bottom spacing as the other footers.
  backgroundWaitSlot: {
    flexDirection: "row",
    alignSelf: "stretch",
    minHeight: 24,
    paddingBottom: theme.spacing[6],
  },
  turnFooterSlotStacked: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    minHeight: 24,
  },
  turnFooterContent: {
    height: 24,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: theme.spacing[3],
  },
  workingElapsed: {
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: STREAM_METADATA_FONT_SIZE,
    fontVariant: ["tabular-nums"],
  },
  compactingLabel: {
    color: theme.colors.foregroundMuted,
    fontSize: STREAM_METADATA_FONT_SIZE,
  },
  workingLoader: {
    marginLeft: -2,
  },
}));
