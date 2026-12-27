import type { TFunction } from "i18next";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { TodoEntry } from "@/types/stream";
import { CODE_SURFACE_DATASET } from "@/styles/code-surface";

type TaskRowState = "completed" | "running" | "decision" | "hold" | "deleted" | "pending";

/** One task's state as its row shows it (Daseo delta 95). */
export function resolveTaskRowState(task: TodoEntry): TaskRowState {
  if (task.state === "deleted") return "deleted";
  if (task.completed || task.status === "completed") return "completed";
  if (task.status === "in_progress") return "running";
  if (task.state === "decision") return "decision";
  if (task.state === "hold") return "hold";
  return "pending";
}

// Daseo delta 116: a task's state is a checkbox the way a terminal checklist prints one, in
// place of the circle icons. The colours keep their meaning: the task in progress in the
// running colour, a decision in the warning colour, closed tasks faint, the rest muted.
export const TASK_STATE_MARKERS: Record<TaskRowState, string> = {
  running: "[>]",
  decision: "[?]",
  pending: "[ ]",
  hold: "[=]",
  completed: "[x]",
  deleted: "[-]",
};

function resolveMarkerColorStyle(state: TaskRowState) {
  switch (state) {
    case "running":
      return styles.markerRunning;
    case "decision":
      return styles.markerDecision;
    case "completed":
    case "deleted":
      return styles.markerClosed;
    case "hold":
    case "pending":
      return styles.markerOpen;
  }
}

function TaskStateMarker({ state }: { state: TaskRowState }) {
  return (
    <Text
      style={[styles.marker, resolveMarkerColorStyle(state)]}
      testID="task-state-marker"
      accessible={false}
      aria-hidden
      selectable={false}
      dataSet={CODE_SURFACE_DATASET}
    >
      {TASK_STATE_MARKERS[state]}
    </Text>
  );
}

// Daseo delta 95: a held or waiting task says so, and the agent's one-line note follows.
function resolveTaskSuffix(
  state: TaskRowState,
  note: string | undefined,
  t: TFunction,
): string | null {
  let label: string | null = null;
  if (state === "decision") label = t("message.todo.state.decision");
  if (state === "hold") label = t("message.todo.state.hold");
  if (label && note) return `${label}: ${note}`;
  return label ?? note ?? null;
}

/** One task in the transcript's todo row, on one line with its state and note as a suffix. */
export const TaskListRow = memo(function TaskListRow({ task }: { task: TodoEntry }) {
  const { t } = useTranslation();
  const state = resolveTaskRowState(task);
  const suffix = resolveTaskSuffix(state, task.note, t);
  const text = state === "running" && task.activeForm ? task.activeForm : task.text;

  return (
    <View style={styles.row} accessibilityLabel={suffix ? `${text}, ${suffix}` : text}>
      <TaskStateMarker state={state} />
      <Text
        numberOfLines={suffix ? 2 : 1}
        style={[
          styles.text,
          state === "running" && styles.runningText,
          state === "completed" && styles.completedText,
          state === "deleted" && styles.droppedText,
        ]}
      >
        {text}
        {suffix ? <Text style={styles.note}>{` · ${suffix}`}</Text> : null}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  text: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  runningText: {
    color: theme.colors.foreground,
  },
  completedText: {
    color: theme.colors.foregroundExtraMuted,
    textDecorationLine: "line-through",
  },
  droppedText: {
    color: theme.colors.foregroundExtraMuted,
  },
  note: {
    color: theme.colors.foregroundExtraMuted,
    textDecorationLine: "none",
  },
  // The marker sets in the mono face at its row's text size.
  marker: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    flexShrink: 0,
  },
  markerRunning: {
    color: theme.colors.statusDotRunning,
  },
  // A decision waits for the user, the same signal as an agent that needs them.
  markerDecision: {
    color: theme.colors.statusDotWarning,
  },
  markerOpen: {
    color: theme.colors.foregroundMuted,
  },
  markerClosed: {
    color: theme.colors.foregroundExtraMuted,
  },
}));
