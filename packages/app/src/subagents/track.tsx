import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, ScrollView, Text, View, type PressableStateCallbackType } from "react-native";
import { useTranslation } from "react-i18next";
import { Archive, Unlink } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { formatTerminalDuration } from "@/agent-stream/terminal-duration";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHeldWaits } from "@/background-progress/held-waits";
import {
  WORK_LIST_MAX_HEIGHT,
  WORK_LIST_STACKED_BELOW,
  WORK_LIST_STACKED_MAX_HEIGHT,
} from "@/background-progress/list-layout";
import { formatCoarseDuration, type ProgressTone } from "@/background-progress/wait-progress";
import { useContainerWidthBelow } from "@/hooks/use-container-width";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { isNative } from "@/constants/platform";
import type { Theme } from "@/styles/theme";
import {
  selectLeadIdleSince,
  useHasSubagentProgress,
  useSubagentProgressFacts,
  type SubagentRow,
} from "./select";
import {
  countStillSubagents,
  deriveSubagentRowProgress,
  NOT_PICKED_UP_AFTER_MS,
  subagentMarkGlyph,
  subagentMarkWord,
  type SubagentRowMark,
  type SubagentRowProgress,
} from "./row-progress";
import type { ArchiveFinishedStatus } from "./use-archive-finished";
import { BrailleSpinner } from "@/components/braille-spinner";
import { useClockNow } from "@/components/braille-spinner/clock";
import {
  buildSubagentRowPresentationData,
  buildTrackHeader,
  countFinishedSubagents,
  formatTrackElapsed,
  formatTrackHeaderText,
  resolveSubagentRowDurationMs,
  resolveSubagentRowState,
  summarizeSubagentTrack,
  type SubagentRowState,
  type TrackHeaderTone,
} from "./track-presentation";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";

const ThemedArchive = withUnistyles(Archive);
const ThemedUnlink = withUnistyles(Unlink);

// The running spinners: the row's in the row glyph's size, the header's in the header's size.
const RowSpinner = withUnistyles(BrailleSpinner, (theme) => ({
  color: theme.colors.accent,
  size: theme.fontSize.sm,
}));
const HeaderSpinner = withUnistyles(BrailleSpinner, (theme) => ({
  color: theme.colors.accent,
  size: theme.fontSize.xs,
}));

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const foregroundMutedColorMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

export interface SubagentsTrackProps {
  serverId: string;
  parentAgentId: string;
  rows: SubagentRow[];
  onOpenSubagent: (id: string) => void;
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
  onArchiveSubagent: (id: string) => void;
  onArchiveFinished?: () => void;
  archiveFinishedStatus?: ArchiveFinishedStatus;
  onDetachSubagent?: (id: string) => void;
}

function headerToggleStyle({
  hovered,
  pressed,
}: PressableStateCallbackType & { hovered?: boolean }) {
  return hovered || pressed ? styles.headerToggleActive : styles.headerToggle;
}

const HEADER_TONE_STYLE = {
  spinner: "headerPrompt",
  prompt: "headerPrompt",
  strong: "headerStrong",
  muted: "headerMuted",
  warning: "headerWarning",
  destructive: "headerDestructive",
} as const satisfies Record<TrackHeaderTone, string>;

const STATE_STYLE = {
  running: "stateRunning",
  waiting: "stateWaiting",
  done: "stateDone",
  error: "stateError",
  canceled: "stateMuted",
  same: "stateWaiting",
  quiet: "stateWaiting",
  silent: "stateMuted",
  unchecked: "stateMuted",
  lost: "stateError",
} as const satisfies Record<SubagentRowMark, string>;

// The running row's cell is the spinner, so only the still states have a glyph style.
const GLYPH_STYLE = {
  waiting: "glyphWaiting",
  done: "glyphDone",
  error: "glyphError",
  canceled: "glyphMuted",
  same: "glyphWaiting",
  quiet: "glyphWaiting",
  silent: "glyphMuted",
  unchecked: "glyphMuted",
  lost: "glyphError",
} as const satisfies Record<Exclude<SubagentRowMark, "running">, string>;

/** The colour alone, for a piece inside a running text. */
const STATE_TONE_STYLE = {
  running: "toneAccent",
  waiting: "toneWarning",
  done: "toneMuted",
  error: "toneDestructive",
  canceled: "toneMuted",
  same: "toneWarning",
  quiet: "toneWarning",
  silent: "toneMuted",
  unchecked: "toneMuted",
  lost: "toneDestructive",
} as const satisfies Record<SubagentRowMark, string>;

const DETAIL_TONE_STYLE = {
  muted: "toneMuted",
  warning: "toneWarning",
  destructive: "toneDestructive",
} as const satisfies Record<ProgressTone, string>;

const DETAIL_STYLE = {
  muted: "detailMuted",
  warning: "detailWarning",
  destructive: "detailDestructive",
} as const satisfies Record<ProgressTone, string>;

/**
 * `[⠹] Running 1/3  2min 13s` while anything runs, a muted `[+] 3 subagents · done` otherwise.
 * Only this control re-renders on the shared clock's second and on the subagents' reports; the
 * track around it does not, and the spinner moves on its own (components/braille-spinner).
 */
function TrackHeaderToggle({
  serverId,
  rows,
  agentIds,
  expanded,
  isNarrow,
  onToggle,
}: {
  serverId: string;
  rows: SubagentRow[];
  agentIds: readonly string[];
  expanded: boolean;
  isNarrow: boolean;
  onToggle: () => void;
}): ReactElement {
  const panelActive = useRetainedPanelActive();
  const hostConnected = useHostRuntimeIsConnected(serverId);
  const factsById = useSubagentProgressFacts(serverId, agentIds);
  const summary = summarizeSubagentTrack(rows);
  const startedAt = summary.oldestRunningStartedAt;
  const now = useClockNow(panelActive && startedAt !== null);
  const still = countStillSubagents({ rows, factsById, hostConnected, now });
  const elapsedLabel =
    startedAt === null
      ? null
      : formatTrackElapsed({ elapsedMs: now - startedAt, isNarrow, summary, still });
  const segments = buildTrackHeader(summary, elapsedLabel, still);
  const [first, ...rest] = segments;
  const spinnerFirst = first?.tone === "spinner";
  const textSegments = spinnerFirst ? rest : segments;
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);
  return (
    <Pressable
      accessibilityRole="button"
      // The ticking time is left out so it is not re-announced every second.
      accessibilityLabel={formatTrackHeaderText(buildTrackHeader(summary, null, still))}
      accessibilityState={accessibilityState}
      aria-expanded={expanded}
      testID="subagents-track-header"
      onPress={onToggle}
      style={headerToggleStyle}
    >
      <View style={styles.headerLabelRow} testID="subagents-track-header-label">
        {spinnerFirst ? (
          <>
            <Text style={styles.headerPrompt} selectable={false} dataSet={CODE_SURFACE_DATASET}>
              [
            </Text>
            <HeaderSpinner />
          </>
        ) : null}
        <Text style={styles.headerLabel} numberOfLines={1} dataSet={CODE_SURFACE_DATASET}>
          {/* The closing bracket shares the text run, so the space after it does not collapse. */}
          {spinnerFirst ? (
            <Text style={styles.headerPrompt} dataSet={CODE_SURFACE_DATASET}>
              ]
            </Text>
          ) : null}
          {textSegments.map((segment) => (
            <Text key={segment.tone + segment.text} style={styles[HEADER_TONE_STYLE[segment.tone]]}>
              {segment.text}
            </Text>
          ))}
        </Text>
      </View>
    </Pressable>
  );
}

/** The leading cell: the braille spinner while the row runs, the state's glyph otherwise. */
function SubagentStateGlyph({ mark }: { mark: SubagentRowMark }): ReactElement {
  if (mark === "running") {
    // The same role and name the row's loader had before the glyph replaced it.
    return (
      <View
        style={styles.glyphCell}
        accessibilityRole="progressbar"
        accessibilityLabel="Agent running"
      >
        <RowSpinner testID="subagents-track-glyph-running" />
      </View>
    );
  }
  return (
    <View style={styles.glyphCell}>
      <Text
        style={styles[GLYPH_STYLE[mark]]}
        dataSet={CODE_SURFACE_DATASET}
        selectable={false}
        // The state word next to it carries the meaning.
        aria-hidden
        testID={`subagents-track-glyph-${mark}`}
      >
        {subagentMarkGlyph(mark)}
      </Text>
    </View>
  );
}

/**
 * Live elapsed time while the row works, its total once it ended. Without real times the column
 * stays empty but keeps its width, so the words before it stay on one column.
 */
function SubagentRowTime({
  row,
  state,
}: {
  row: SubagentRow;
  state: SubagentRowState;
}): ReactElement {
  const panelActive = useRetainedPanelActive();
  const live = state === "running" || state === "waiting";
  const now = useClockNow(live && panelActive);
  const durationMs = resolveSubagentRowDurationMs(row, now);
  if (durationMs === null) return <Text style={styles.rowTime} />;
  return (
    <Text
      style={styles.rowTime}
      numberOfLines={1}
      testID={`subagents-track-time-${row.id}`}
      dataSet={CODE_SURFACE_DATASET}
    >
      {formatTerminalDuration(durationMs)}
    </Text>
  );
}

export function SubagentsTrack({
  serverId,
  parentAgentId,
  rows,
  onOpenSubagent,
  onOpenProviderSubagent,
  onArchiveSubagent,
  onArchiveFinished,
  archiveFinishedStatus = { kind: "idle" },
  onDetachSubagent,
}: SubagentsTrackProps): ReactElement | null {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const toggleExpanded = useCallback(() => {
    setExpanded((current) => !current);
  }, []);

  const agentIds = useMemo(() => rows.map((row) => row.id), [rows]);
  const hasProgress = useHasSubagentProgress(serverId, agentIds);
  const isCompact = useIsCompactFormFactor();
  const { onLayout, isBelow: isNarrow } = useContainerWidthBelow(WORK_LIST_STACKED_BELOW, {
    initialIsBelow: isCompact,
  });
  const progressLayout = resolveProgressLayout(hasProgress, isNarrow);
  const leadIdleSince = useSessionStore((state) =>
    selectLeadIdleSince(state, { serverId, parentAgentId }),
  );

  const surfaceStyle = useMemo(
    () => [styles.surface, expanded && styles.surfaceExpanded],
    [expanded],
  );

  const headerContainerStyle = useMemo(
    () => [styles.header, expanded ? styles.headerDivider : styles.headerCollapsed],
    [expanded],
  );

  const isArchivingFinished = archiveFinishedStatus.kind === "archiving";
  const isArchiveFinishedFailed = archiveFinishedStatus.kind === "failed";
  if (rows.length === 0 && !isArchivingFinished && !isArchiveFinishedFailed) {
    return null;
  }

  // A running sibling will still wake the lead, so nothing is left lying yet.
  const isAnyRunning = rows.some((row) => resolveSubagentRowState(row) === "running");
  const finishedCount = countFinishedSubagents(rows);
  const showArchiveFinished = finishedCount > 0 || isArchivingFinished || isArchiveFinishedFailed;

  return (
    <View style={styles.outer} onLayout={onLayout} testID="subagents-track">
      <View style={styles.track}>
        <View style={surfaceStyle}>
          <View style={headerContainerStyle}>
            <TrackHeaderToggle
              serverId={serverId}
              rows={rows}
              agentIds={agentIds}
              expanded={expanded}
              isNarrow={isNarrow}
              onToggle={toggleExpanded}
            />
            {showArchiveFinished && onArchiveFinished ? (
              <View style={styles.headerAction}>
                <SubagentActionButton
                  accessibilityLabel={t("subagents.archiveFinishedAction")}
                  testID="subagents-track-archive-finished"
                  tooltipLabel={t("subagents.archiveFinishedTooltip")}
                  icon="archive"
                  visible
                  disabled={isArchivingFinished}
                  onPress={onArchiveFinished}
                />
                {archiveFinishedStatus.kind === "archiving" ? (
                  <Text
                    style={styles.archiveFinishedStatus}
                    testID="subagents-track-archive-progress"
                  >
                    {archiveFinishedStatus.completedCount}/{archiveFinishedStatus.totalCount}
                  </Text>
                ) : null}
                {archiveFinishedStatus.kind === "failed" ? (
                  <Text
                    style={styles.archiveFinishedStatus}
                    testID="subagents-track-archive-failed"
                  >
                    {t("subagents.archiveFinishedRetry", {
                      failed: archiveFinishedStatus.failedCount,
                      total: archiveFinishedStatus.totalCount,
                    })}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {expanded ? (
            <ScrollView
              style={progressLayout === "stacked" ? styles.scrollStacked : styles.scroll}
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled
            >
              {rows.map((row) => (
                <SubagentsTrackRow
                  key={row.id}
                  serverId={serverId}
                  row={row}
                  progressLayout={progressLayout}
                  leadIdleSince={isAnyRunning ? null : leadIdleSince}
                  onOpenSubagent={onOpenSubagent}
                  onOpenProviderSubagent={onOpenProviderSubagent}
                  onArchiveSubagent={onArchiveSubagent}
                  onDetachSubagent={onDetachSubagent}
                />
              ))}
            </ScrollView>
          ) : null}
        </View>
      </View>
    </View>
  );
}

/** `none` is the plain row of an older host; `stacked` puts the detail under the name. */
type ProgressLayout = "none" | "column" | "stacked";

function resolveProgressLayout(hasProgress: boolean, isNarrow: boolean): ProgressLayout {
  if (!hasProgress) return "none";
  return isNarrow ? "stacked" : "column";
}

/** The row's report on the shared clock. Ticks only where the words depend on the time. */
function useSubagentRowProgress(input: {
  serverId: string;
  row: SubagentRow;
  leadIdleSince: number | null;
}): SubagentRowProgress {
  const { serverId, row, leadIdleSince } = input;
  const panelActive = useRetainedPanelActive();
  const hostConnected = useHostRuntimeIsConnected(serverId);
  const agentIds = useMemo(() => [row.id], [row.id]);
  const facts = useSubagentProgressFacts(serverId, agentIds).get(row.id);
  const endedAt = row.endedAt?.getTime();
  const mayBeNotPickedUp =
    leadIdleSince !== null &&
    endedAt !== undefined &&
    endedAt - leadIdleSince >= NOT_PICKED_UP_AFTER_MS;
  const waits = facts?.backgroundWaits ?? (row.kind === "paseo" ? row.backgroundWaits : undefined);
  const now = useClockNow(
    panelActive && (facts !== undefined || waits !== undefined || mayBeNotPickedUp),
  );
  const backgroundWaits = useHeldWaits(waits, now);
  return deriveSubagentRowProgress({
    row,
    facts: { ...facts, backgroundWaits },
    hostConnected,
    leadIdleSince,
    now,
  });
}

interface SubagentsTrackRowProps {
  serverId: string;
  row: SubagentRow;
  progressLayout: ProgressLayout;
  leadIdleSince: number | null;
  onOpenSubagent: (id: string) => void;
  onOpenProviderSubagent: (parentAgentId: string, subagentId: string) => void;
  onArchiveSubagent: (id: string) => void;
  onDetachSubagent?: (id: string) => void;
}

function SubagentsTrackRow({
  serverId,
  row,
  progressLayout,
  leadIdleSince,
  onOpenSubagent,
  onOpenProviderSubagent,
  onArchiveSubagent,
  onDetachSubagent,
}: SubagentsTrackRowProps): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [hovered, setHovered] = useState(false);
  const presentation = useMemo(() => buildSubagentRowPresentationData(row), [row]);
  const state = resolveSubagentRowState(row);
  const progress = useSubagentRowProgress({ serverId, row, leadIdleSince });
  const isStacked = progressLayout === "stacked";
  const displayLabel =
    presentation.titleState === "loading" ? t("common.states.loading") : presentation.label;
  const handlePress = useCallback(() => {
    if (row.kind === "provider") {
      onOpenProviderSubagent(row.parentAgentId, row.id);
    } else {
      onOpenSubagent(row.id);
    }
  }, [onOpenProviderSubagent, onOpenSubagent, row]);
  const handleArchivePress = useCallback(() => {
    onArchiveSubagent(row.id);
  }, [onArchiveSubagent, row.id]);
  const handleDetachPress = useCallback(() => {
    onDetachSubagent?.(row.id);
  }, [onDetachSubagent, row.id]);
  const handlePointerEnter = useCallback(() => setHovered(true), []);
  const handlePointerLeave = useCallback(() => setHovered(false), []);
  const actionsAlwaysVisible = isNative || isCompact;
  const actionsVisible = actionsAlwaysVisible || hovered;

  return (
    // Wrapper View handles hover so moving the pointer between the row and
    // the archive button doesn't drop the hover state — the same pattern
    // used by sidebar workspace rows.
    <View onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={displayLabel}
        testID={`subagents-track-row-${row.id}`}
        onPress={handlePress}
      >
        {({ pressed }) => (
          <View style={hovered || pressed ? styles.rowActive : styles.row}>
            <View style={styles.rowLine}>
              <SubagentStateGlyph mark={progress.mark} />
              <Text style={styles.rowLabel} numberOfLines={1}>
                {displayLabel}
              </Text>
              {isStacked ? null : (
                <SubagentRowColumns
                  row={row}
                  state={state}
                  subtitle={presentation.subtitle}
                  progress={progress}
                  hasCountColumn={progressLayout === "column"}
                />
              )}
              {progressLayout === "column" ? (
                <View style={styles.detailColumn}>
                  <SubagentRowDetail rowId={row.id} progress={progress} />
                </View>
              ) : null}
              {row.kind === "paseo" ? (
                <SubagentRowActions
                  rowId={row.id}
                  displayLabel={displayLabel}
                  visible={actionsVisible}
                  onDetachPress={onDetachSubagent ? handleDetachPress : undefined}
                  onArchivePress={handleArchivePress}
                />
              ) : null}
            </View>
            {isStacked ? (
              <SubagentRowFacts
                row={row}
                state={state}
                subtitle={presentation.subtitle}
                progress={progress}
              />
            ) : null}
          </View>
        )}
      </Pressable>
    </View>
  );
}

interface SubagentRowFactsProps {
  row: SubagentRow;
  state: SubagentRowState;
  subtitle: string;
  progress: SubagentRowProgress;
}

/** The facts beside the name, each in a column of its own. */
function SubagentRowColumns({
  row,
  state,
  subtitle,
  progress,
  hasCountColumn,
}: SubagentRowFactsProps & { hasCountColumn: boolean }): ReactElement {
  return (
    <>
      {subtitle ? (
        <Text style={styles.rowSubtitle} numberOfLines={1}>
          {subtitle}
        </Text>
      ) : null}
      {hasCountColumn ? (
        <Text
          style={styles.countColumn}
          dataSet={CODE_SURFACE_DATASET}
          testID={`subagents-track-count-${row.id}`}
        >
          {progress.count}
        </Text>
      ) : null}
      <Text
        style={styles[STATE_STYLE[progress.mark]]}
        dataSet={CODE_SURFACE_DATASET}
        numberOfLines={1}
        testID={`subagents-track-state-${row.id}`}
      >
        {subagentMarkWord(progress.mark)}
      </Text>
      <SubagentRowTime row={row} state={state} />
    </>
  );
}

/** `Running · 6/8 · 29min · 20s ago · browser_screenshot` under the name, on two lines at most. */
function SubagentRowFacts({ row, state, subtitle, progress }: SubagentRowFactsProps): ReactElement {
  const panelActive = useRetainedPanelActive();
  const now = useClockNow(panelActive && (state === "running" || state === "waiting"));
  const durationMs = resolveSubagentRowDurationMs(row, now);
  return (
    <Text style={styles.stackedFacts} numberOfLines={2} dataSet={CODE_SURFACE_DATASET}>
      <Text
        style={styles[STATE_TONE_STYLE[progress.mark]]}
        testID={`subagents-track-state-${row.id}`}
      >
        {subagentMarkWord(progress.mark)}
      </Text>
      {progress.count ? (
        <>
          {" · "}
          <Text style={styles.toneCount} testID={`subagents-track-count-${row.id}`}>
            {progress.count}
          </Text>
        </>
      ) : null}
      {durationMs === null ? null : (
        <>
          {" · "}
          <Text testID={`subagents-track-time-${row.id}`}>{formatCoarseDuration(durationMs)}</Text>
        </>
      )}
      {subtitle ? ` · ${subtitle}` : null}
      {progress.detail ? (
        <>
          {" · "}
          <Text
            style={styles[DETAIL_TONE_STYLE[progress.detailTone]]}
            testID={`subagents-track-detail-${row.id}`}
          >
            {progress.detail}
          </Text>
        </>
      ) : null}
    </Text>
  );
}

function SubagentRowDetail({
  rowId,
  progress,
}: {
  rowId: string;
  progress: SubagentRowProgress;
}): ReactElement | null {
  if (!progress.detail) return null;
  return (
    <Text
      style={styles[DETAIL_STYLE[progress.detailTone]]}
      numberOfLines={1}
      dataSet={CODE_SURFACE_DATASET}
      testID={`subagents-track-detail-${rowId}`}
    >
      {progress.detail}
    </Text>
  );
}

function SubagentRowActions({
  rowId,
  displayLabel,
  visible,
  onDetachPress,
  onArchivePress,
}: {
  rowId: string;
  displayLabel: string;
  visible: boolean;
  onDetachPress?: () => void;
  onArchivePress: () => void;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <View
      style={visible ? styles.actionClusterVisible : styles.actionClusterHidden}
      pointerEvents={visible ? "auto" : "none"}
    >
      {onDetachPress ? (
        <SubagentActionButton
          accessibilityLabel={t("subagents.detachAction", { label: displayLabel })}
          testID={`subagents-track-detach-${rowId}`}
          tooltipLabel={t("subagents.detachTooltip")}
          icon="detach"
          visible={visible}
          onPress={onDetachPress}
        />
      ) : null}
      <SubagentActionButton
        accessibilityLabel={t("subagents.archiveAction", { label: displayLabel })}
        testID={`subagents-track-archive-${rowId}`}
        tooltipLabel={t("subagents.archiveTooltip")}
        icon="archive"
        visible={visible}
        onPress={onArchivePress}
      />
    </View>
  );
}

type SubagentActionIcon = "archive" | "detach";

function renderSubagentActionIcon(icon: SubagentActionIcon, isActive: boolean): ReactElement {
  const uniProps = isActive ? foregroundColorMapping : foregroundMutedColorMapping;
  if (icon === "detach") {
    return <ThemedUnlink size={14} uniProps={uniProps} />;
  }
  return <ThemedArchive size={14} uniProps={uniProps} />;
}

function SubagentActionButton({
  accessibilityLabel,
  testID,
  tooltipLabel,
  icon,
  visible,
  disabled = false,
  onPress,
}: {
  accessibilityLabel: string;
  testID: string;
  tooltipLabel: string;
  icon: SubagentActionIcon;
  visible: boolean;
  disabled?: boolean;
  onPress: () => void;
}): ReactElement {
  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild disabled={!visible || disabled}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          testID={testID}
          disabled={disabled}
          onPress={onPress}
          style={styles.actionButton}
          hitSlop={8}
        >
          {({ hovered, pressed }) => renderSubagentActionIcon(icon, hovered || pressed)}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{tooltipLabel}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  outer: {
    width: "100%",
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
  },
  track: {
    width: "100%",
  },
  // Daseo delta 57: a status line over the prompt line (delta 53), not a tab tucked under a
  // composer box; no fill, sides, corners, or overlap with the composer. Delta 116: no top rule
  // either; the transcript, the track and the composer separate by spacing alone.
  surface: {
    alignSelf: "stretch",
    overflow: "hidden",
  },
  surfaceExpanded: {
    paddingBottom: theme.spacing[1],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
  },
  headerToggle: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    paddingVertical: theme.spacing[2],
  },
  headerToggleActive: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: theme.spacing[3],
    paddingRight: theme.spacing[1],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
  },
  headerAction: {
    paddingRight: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  archiveFinishedStatus: {
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  headerCollapsed: {},
  headerDivider: {
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  headerLabelRow: {
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
  },
  // Sketch option C (docker compose): `[⠹] Running 1/3  2min 13s`, machine text in the mono font.
  headerLabel: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: theme.fontSize.xs,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.foregroundMuted,
  },
  headerPrompt: {
    fontSize: theme.fontSize.xs,
    fontFamily: theme.fontFamily.mono,
    color: theme.colors.promptPath,
  },
  headerStrong: {
    color: theme.colors.foreground,
    fontWeight: theme.fontWeight.bold,
  },
  headerMuted: {
    color: theme.colors.foregroundMuted,
  },
  headerWarning: {
    color: theme.colors.statusWarning,
  },
  headerDestructive: {
    color: theme.colors.destructive,
  },
  scroll: {
    maxHeight: WORK_LIST_MAX_HEIGHT,
  },
  scrollStacked: {
    maxHeight: WORK_LIST_STACKED_MAX_HEIGHT,
  },
  scrollContent: {
    paddingVertical: theme.spacing[1],
  },
  row: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  rowLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  rowActive: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
  },
  rowLabel: {
    flex: 1,
    minWidth: 0,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  // Keep provider context secondary and bounded so the task remains readable on compact screens.
  rowSubtitle: {
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "30%",
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  // One monospace cell wide and fixed, so a spinner frame never shifts the label beside it.
  glyphCell: {
    width: Math.round(theme.fontSize.sm * 1.2),
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  glyphDone: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.accent,
  },
  glyphError: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
  glyphWaiting: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusWarning,
  },
  glyphMuted: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  stateRunning: {
    flexShrink: 0,
    // Eight cells, the longest word, so the words start on one column.
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 8),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.accent,
  },
  stateDone: {
    flexShrink: 0,
    // Eight cells, the longest word, so the words start on one column.
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 8),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  stateError: {
    flexShrink: 0,
    // Eight cells, the longest word, so the words start on one column.
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 8),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.destructive,
  },
  stateWaiting: {
    flexShrink: 0,
    // Eight cells, the longest word, so the words start on one column.
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 8),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.statusWarning,
  },
  stateMuted: {
    flexShrink: 0,
    // Eight cells, the longest word, so the words start on one column.
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 8),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  rowTime: {
    flexShrink: 0,
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 9),
    textAlign: "right",
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  // Five cells (`12/14`), kept on rows without steps so the words after it stay on one column.
  countColumn: {
    flexShrink: 0,
    minWidth: Math.round(theme.fontSize.xs * 0.6 * 5),
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.promptPath,
  },
  detailColumn: {
    flex: 1.4,
    minWidth: 0,
    paddingLeft: theme.spacing[2],
  },
  // Under the name: the glyph cell and its gap in.
  stackedFacts: {
    marginTop: theme.spacing[1],
    marginLeft: Math.round(theme.fontSize.sm * 1.2) + theme.spacing[2],
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  toneAccent: {
    color: theme.colors.accent,
  },
  toneCount: {
    color: theme.colors.promptPath,
  },
  toneMuted: {
    color: theme.colors.foregroundMuted,
  },
  toneWarning: {
    color: theme.colors.statusWarning,
  },
  toneDestructive: {
    color: theme.colors.destructive,
  },
  detailMuted: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.foregroundMuted,
  },
  detailWarning: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.statusWarning,
  },
  detailDestructive: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
    color: theme.colors.destructive,
  },
  actionClusterVisible: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    opacity: 1,
  },
  actionClusterHidden: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    opacity: 0,
  },
  actionButton: {
    padding: theme.spacing[1],
    alignItems: "center",
    justifyContent: "center",
  },
  tooltipText: {
    fontSize: theme.fontSize.xs,
    color: theme.colors.foreground,
  },
}));
