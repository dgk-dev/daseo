import { memo, useCallback, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { formatDuration } from "@/utils/time";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";
import { useCollapsedWork } from "./collapsed-work-context";
import { formatWorkActivity } from "./collapsed-work";

const HIT_SLOP = { top: 6, bottom: 6, left: 4, right: 4 } as const;

/**
 * Codex-style summary of collapsed activity, rendered right above the answer it
 * led to, or below the message that asked for it when no answer followed. The
 * row itself toggles the hidden work items back into the transcript.
 */
export const CollapsedWorkRow = memo(function CollapsedWorkRow({
  turnKey,
  side = "above",
}: {
  turnKey: string;
  side?: "above" | "below";
}) {
  const controller = useCollapsedWork();
  const workCount = controller?.getWorkCount(turnKey) ?? 0;
  const expanded = controller?.isExpanded(turnKey) ?? false;
  const durationMs = controller?.getDurationMs(turnKey);
  const activity = controller?.getWorkActivity(turnKey);
  const handlePress = useCallback(() => {
    controller?.toggle(turnKey);
  }, [controller, turnKey]);
  const accessibilityState = useMemo(() => ({ expanded }), [expanded]);

  if (!controller || workCount === 0) {
    return null;
  }

  const duration = durationMs !== undefined ? formatDuration(durationMs) : undefined;
  const steps = `${workCount} ${workCount === 1 ? "step" : "steps"}`;
  // Daseo delta 89: the row reads as a terminal summary line, `▸ worked 6m 12s · 2 edits`;
  // its spoken label keeps the full wording.
  const title = duration !== undefined ? `worked ${duration}` : steps;
  const spokenTitle = duration !== undefined ? `Worked for ${duration}` : steps;
  // What the folded work was, after the time: `worked 7s · 2 edits · 1 command`. The
  // counts end in an ellipsis on a narrow screen; the title is never cut.
  const activityParts = activity ? formatWorkActivity(activity) : [];
  const label = [spokenTitle, ...activityParts].join(" · ");

  return (
    <View style={side === "above" ? stylesheet.rowAbove : stylesheet.rowBelow}>
      <Pressable
        onPress={handlePress}
        accessibilityRole="button"
        accessibilityState={accessibilityState}
        accessibilityLabel={
          expanded ? `${label}, hide work details` : `${label}, show work details`
        }
        testID="collapsed-work-row"
        style={stylesheet.pressable}
        hitSlop={HIT_SLOP}
      >
        <Text style={stylesheet.label} dataSet={CODE_SURFACE_DATASET}>
          {`${expanded ? "▾" : "▸"} ${title}`}
        </Text>
        {activityParts.length > 0 ? (
          <Text style={stylesheet.activity} numberOfLines={1} dataSet={CODE_SURFACE_DATASET}>
            {`· ${activityParts.join(" · ")}`}
          </Text>
        ) : null}
      </Pressable>
    </View>
  );
});

const stylesheet = StyleSheet.create((theme) => ({
  rowAbove: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    marginBottom: theme.spacing[3],
  },
  rowBelow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
    marginTop: theme.spacing[3],
  },
  pressable: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingVertical: theme.spacing[1],
    minWidth: 0,
  },
  // Daseo delta 51: the work summary is machine text, so it is set in the mono face.
  label: {
    flexShrink: 0,
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
  },
  activity: {
    flexShrink: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.xs,
  },
}));
