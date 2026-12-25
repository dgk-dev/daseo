import React, { useCallback, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { AgentBackgroundWaitsPayload } from "@getpaseo/protocol/messages";
import { formatTerminalDuration } from "@/agent-stream/terminal-duration";
import { BrailleSpinner } from "@/components/braille-spinner";
import { useClockNow } from "@/components/braille-spinner/clock";
import { STREAM_METADATA_FONT_SIZE } from "@/components/message";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { readMeasuredWidth } from "@/hooks/use-container-width";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import type { Theme } from "@/styles/theme";
import { useHeldWaits } from "./held-waits";
import {
  fitListHeight,
  WAIT_LINE_GAP,
  WAIT_LINE_GLYPH_WIDTH,
  WAIT_LINE_HEIGHT,
  WAIT_LINE_TAIL_MIN_WIDTH,
  WORK_LIST_MAX_HEIGHT,
  WORK_LIST_STACKED_BELOW,
  WORK_LIST_STACKED_MAX_HEIGHT,
} from "./list-layout";
import { selectAgentBackgroundWaits } from "./select";
import {
  countMoreWaits,
  deriveBackgroundWaits,
  fitProgressColumn,
  fitWaitLine,
  formatCoarseDuration,
  formatUnobservedWaits,
  formatWaitDetail,
  formatWaitsAccessibleName,
  WAIT_STATE_GLYPH,
  WAIT_STATE_TONE,
  type BackgroundWaitsView,
  type ProgressTone,
  type WaitRow,
} from "./wait-progress";

const ThemedBrailleSpinner = withUnistyles(BrailleSpinner);
const spinnerColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });

const TONE_STYLE = {
  muted: "toneMuted",
  warning: "toneWarning",
  destructive: "toneDestructive",
} as const satisfies Record<ProgressTone, string>;

/**
 * Daseo delta 180: the line under a finished turn while background waits will still wake the
 * agent, or after they died. It reads the waits and the clock itself, so a report that only moves
 * the times re-renders this line and not the conversation above it.
 */
export function BackgroundWaitLine({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const waits = useSessionStore((state) => selectAgentBackgroundWaits(state, serverId, agentId));
  const hostConnected = useHostRuntimeIsConnected(serverId);
  if (!waits) return null;
  return <BackgroundWaits waits={waits} hostConnected={hostConnected} />;
}

export function BackgroundWaits({
  waits: reportedWaits,
  hostConnected,
}: {
  waits: AgentBackgroundWaitsPayload;
  hostConnected: boolean;
}): ReactElement {
  const panelActive = useRetainedPanelActive();
  const now = useClockNow(panelActive);
  const waits = useHeldWaits(reportedWaits, now);
  const [expanded, setExpanded] = useState(false);
  const [width, setWidth] = useState(0);
  const toggleExpanded = useCallback(() => setExpanded((current) => !current), []);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    // A retained tab reports 0 while hidden; the last real width still holds.
    const measured = readMeasuredWidth(event);
    if (measured !== null) setWidth(measured);
  }, []);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);

  const view = deriveBackgroundWaits({ waits, hostConnected, now });
  if (!view) {
    return (
      <View style={styles.line} testID="turn-background-wait-indicator">
        <WaitGlyph state="working" />
        <Text style={styles.unobserved} testID="turn-background-wait-label">
          {formatUnobservedWaits(waits)}
        </Text>
      </View>
    );
  }

  const [leading, ...others] = view.rows;
  const stacked = width < WORK_LIST_STACKED_BELOW;
  const hasProgressColumn = !stacked && view.rows.some((row) => row.count || row.stage);
  const progressColumnWidth = hasProgressColumn
    ? fitProgressColumn({ width, fontSize: STREAM_METADATA_FONT_SIZE, rows: view.rows })
    : null;
  return (
    <View style={styles.root} onLayout={handleLayout} testID="turn-background-wait-indicator">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={formatWaitsAccessibleName(view)}
        accessibilityState={accessibilityState}
        aria-expanded={expanded}
        hitSlop={8}
        onPress={toggleExpanded}
        testID="turn-background-wait-toggle"
      >
        {expanded ? (
          <WaitListRow row={leading} stacked={stacked} progressColumnWidth={progressColumnWidth} />
        ) : (
          <CollapsedWaitLine view={view} width={width} />
        )}
      </Pressable>
      {expanded && (others.length > 0 || view.unlistedCount > 0) ? (
        <WaitList
          rows={others}
          unlistedCount={view.unlistedCount}
          stacked={stacked}
          progressColumnWidth={progressColumnWidth}
        />
      ) : null}
    </View>
  );
}

const UNLISTED_ROW_KEY = "unlisted";

/** Capped: a long list must not push the conversation and the pressed line out of view. */
function WaitList({
  rows,
  unlistedCount,
  stacked,
  progressColumnWidth,
}: {
  rows: readonly WaitRow[];
  unlistedCount: number;
  stacked: boolean;
  progressColumnWidth: number | null;
}): ReactElement {
  // A stacked row has one or two lines of facts, so only the drawn rows tell where the cap cuts.
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const reportHeight = useCallback((key: string, height: number) => {
    setHeights((current) => (current[key] === height ? current : { ...current, [key]: height }));
  }, []);
  const keys = rows.map((row) => row.key);
  if (unlistedCount > 0) keys.push(UNLISTED_ROW_KEY);
  const maxHeight = fitListHeight(
    keys.map((key) => heights[key] ?? WAIT_LINE_HEIGHT),
    stacked ? WORK_LIST_STACKED_MAX_HEIGHT : WORK_LIST_MAX_HEIGHT,
  );
  const listSize = useMemo(() => ({ maxHeight }), [maxHeight]);
  return (
    <ScrollView style={listSize} nestedScrollEnabled testID="turn-background-wait-list">
      {rows.map((row) => (
        <MeasuredRow key={row.key} rowKey={row.key} onHeight={reportHeight}>
          <WaitListRow row={row} stacked={stacked} progressColumnWidth={progressColumnWidth} />
        </MeasuredRow>
      ))}
      {unlistedCount > 0 ? (
        <MeasuredRow rowKey={UNLISTED_ROW_KEY} onHeight={reportHeight}>
          <View style={styles.line}>
            <View style={styles.glyphCell} />
            <Text style={styles.toneMuted} dataSet={CODE_SURFACE_DATASET}>
              +{unlistedCount} more
            </Text>
          </View>
        </MeasuredRow>
      ) : null}
    </ScrollView>
  );
}

function MeasuredRow({
  rowKey,
  onHeight,
  children,
}: {
  rowKey: string;
  onHeight: (key: string, height: number) => void;
  children: ReactNode;
}): ReactElement {
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      // A retained tab reports 0 while hidden; the last real height still holds.
      const { height } = event.nativeEvent.layout;
      if (height > 0) onHeight(rowKey, height);
    },
    [onHeight, rowKey],
  );
  return <View onLayout={handleLayout}>{children}</View>;
}

/** `⠹ push check 4/7 · 3min 12s · 8s ago office-typecheck passed in 41s +2` */
function CollapsedWaitLine({
  view,
  width,
}: {
  view: BackgroundWaitsView;
  width: number;
}): ReactElement {
  const [row] = view.rows;
  const moreCount = countMoreWaits(view);
  const fits = fitWaitLine({ width, fontSize: STREAM_METADATA_FONT_SIZE, row, moreCount });
  const toneStyle = styles[TONE_STYLE[WAIT_STATE_TONE[row.state]]];
  // The state and its note are one text, so nothing separates them but the dot.
  const status = [row.status, fits.note ? row.note : null].filter(Boolean).join(" · ");
  return (
    <View style={styles.line}>
      <WaitGlyph state={row.state} />
      <Text style={styles.label} numberOfLines={1} testID="turn-background-wait-label">
        {row.label}
      </Text>
      <WaitProgress row={row} />
      {fits.elapsed ? (
        <Text
          style={[styles.toneMuted, styles.fixed]}
          numberOfLines={1}
          dataSet={CODE_SURFACE_DATASET}
          testID="turn-background-wait-elapsed"
        >
          · {formatTerminalDuration(row.elapsedMs)}
        </Text>
      ) : null}
      <Text
        style={[toneStyle, styles.fixed]}
        numberOfLines={1}
        dataSet={CODE_SURFACE_DATASET}
        testID="turn-background-wait-status"
      >
        · {status}
      </Text>
      {/* Takes only the space that is left, so the output line gives way before anything else. */}
      <View style={styles.tail}>
        {row.line ? (
          <Text
            style={[toneStyle, styles.shrink]}
            numberOfLines={1}
            dataSet={CODE_SURFACE_DATASET}
            testID="turn-background-wait-output"
          >
            {row.line}
          </Text>
        ) : null}
        {moreCount > 0 ? (
          <Text
            style={[styles.toneMuted, styles.fixed]}
            dataSet={CODE_SURFACE_DATASET}
            testID="turn-background-wait-more"
          >
            +{moreCount}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function WaitListRow({
  row,
  stacked,
  progressColumnWidth,
}: {
  row: WaitRow;
  stacked: boolean;
  /** Null without a column: stacked rows, or no wait that reports a count or stage. */
  progressColumnWidth: number | null;
}): ReactElement {
  const progressColumnSize = useMemo(
    () => ({ width: progressColumnWidth ?? 0 }),
    [progressColumnWidth],
  );
  const detail = (
    <Text
      style={[
        styles[TONE_STYLE[WAIT_STATE_TONE[row.state]]],
        stacked ? styles.detailStacked : styles.detailColumn,
      ]}
      numberOfLines={stacked ? 2 : 1}
      dataSet={CODE_SURFACE_DATASET}
      testID={`background-wait-detail-${row.state}`}
    >
      {formatWaitDetail(row)}
    </Text>
  );
  return (
    <View testID={`background-wait-row-${row.state}`}>
      <View style={styles.line}>
        <WaitGlyph state={row.state} />
        <Text
          style={[styles.label, stacked ? styles.labelStacked : styles.labelColumn]}
          numberOfLines={1}
          testID="background-wait-name"
        >
          {row.label}
        </Text>
        {progressColumnWidth !== null ? (
          <View style={[styles.progressColumn, progressColumnSize]}>
            <WaitProgress row={row} />
          </View>
        ) : null}
        {stacked ? <WaitProgress row={row} /> : null}
        <Text style={styles.time} numberOfLines={1} dataSet={CODE_SURFACE_DATASET}>
          {formatCoarseDuration(row.elapsedMs)}
        </Text>
        {stacked ? null : detail}
      </View>
      {stacked ? detail : null}
    </View>
  );
}

function WaitProgress({ row }: { row: WaitRow }): ReactElement | null {
  if (!row.count && !row.stage) return null;
  return (
    <Text
      style={row.count ? styles.count : styles.stage}
      numberOfLines={1}
      dataSet={CODE_SURFACE_DATASET}
      testID="background-wait-progress"
    >
      {row.count ?? row.stage}
    </Text>
  );
}

function WaitGlyph({ state }: { state: WaitRow["state"] }): ReactElement {
  const glyph = WAIT_STATE_GLYPH[state];
  return (
    <View style={styles.glyphCell}>
      {glyph === null ? (
        <ThemedBrailleSpinner
          size={14}
          uniProps={spinnerColorMapping}
          testID="turn-working-spinner"
        />
      ) : (
        <Text
          style={styles[TONE_STYLE[WAIT_STATE_TONE[state]]]}
          dataSet={CODE_SURFACE_DATASET}
          selectable={false}
          aria-hidden
          testID={`background-wait-glyph-${state}`}
        >
          {glyph}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => {
  const machineText = {
    fontFamily: theme.fontFamily.mono,
    fontSize: STREAM_METADATA_FONT_SIZE,
    fontVariant: ["tabular-nums" as const],
  };
  return {
    root: {
      flex: 1,
      minWidth: 0,
    },
    line: {
      minHeight: WAIT_LINE_HEIGHT,
      flexDirection: "row",
      alignItems: "center",
      gap: WAIT_LINE_GAP,
    },
    // One cell for the spinner and every still glyph, so a change of state moves nothing.
    glyphCell: {
      width: WAIT_LINE_GLYPH_WIDTH,
      flexShrink: 0,
      alignItems: "center",
      justifyContent: "center",
    },
    label: {
      flexShrink: 1,
      minWidth: 0,
      color: theme.colors.foreground,
      fontSize: STREAM_METADATA_FONT_SIZE,
    },
    labelColumn: {
      flexGrow: 2,
      flexBasis: 0,
      maxWidth: 280,
    },
    // A long stage beside it gives way before the name does.
    labelStacked: {
      flexGrow: 2,
      flexBasis: 0,
      minWidth: "40%",
      maxWidth: 280,
    },
    unobserved: {
      flexShrink: 1,
      minWidth: 0,
      color: theme.colors.foregroundMuted,
      fontSize: STREAM_METADATA_FONT_SIZE,
    },
    count: {
      ...machineText,
      flexShrink: 0,
      color: theme.colors.promptPath,
    },
    stage: {
      ...machineText,
      flexShrink: 1,
      minWidth: 0,
      color: theme.colors.foreground,
    },
    progressColumn: {
      flexShrink: 0,
      flexDirection: "row",
    },
    time: {
      ...machineText,
      flexShrink: 0,
      minWidth: 64,
      marginLeft: "auto",
      textAlign: "right",
      color: theme.colors.foreground,
    },
    fixed: {
      flexShrink: 0,
    },
    shrink: {
      flexShrink: 1,
      minWidth: 0,
    },
    tail: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: WAIT_LINE_TAIL_MIN_WIDTH,
      flexDirection: "row",
      gap: theme.spacing[2],
    },
    detailColumn: {
      flexGrow: 3,
      flexShrink: 1,
      flexBasis: 0,
      minWidth: 0,
    },
    detailStacked: {
      marginLeft: WAIT_LINE_GLYPH_WIDTH + WAIT_LINE_GAP,
      marginBottom: theme.spacing[1],
    },
    toneMuted: {
      ...machineText,
      color: theme.colors.foregroundMuted,
    },
    toneWarning: {
      ...machineText,
      color: theme.colors.statusWarning,
    },
    toneDestructive: {
      ...machineText,
      color: theme.colors.destructive,
    },
  };
});
