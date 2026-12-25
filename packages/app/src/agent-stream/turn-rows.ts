import type { StreamItem } from "@/types/stream";
import { isWaitWakeNotificationText } from "./system-notification";

/**
 * What a user row means for the turn it stands in. Folding, turn timing, the turn footer, and
 * turn copy all ask here, so they agree on where a turn begins.
 */

/**
 * A background-wait wake (pi-local `wait_for`, Daseo delta 30) is a system
 * user row that reports back to work already in progress. It is not a new
 * request, so it neither starts a turn nor stays visible once the turn is done.
 */
export function isWaitWakeRow(item: StreamItem): boolean {
  return (
    item.kind === "user_message" &&
    item.origin === "system" &&
    isWaitWakeNotificationText(item.text)
  );
}

/** A message of his sent into a running turn (Codex and Pi persist it inside that turn). */
export function isMidTurnMessage(item: StreamItem): boolean {
  return item.kind === "user_message" && item.steering === true && item.origin !== "system";
}

/** A wake, or another system notice that joined a running turn: part of the work. */
export function isMidTurnNotice(item: StreamItem): boolean {
  return (
    isWaitWakeRow(item) ||
    (item.kind === "user_message" && item.origin === "system" && item.steering === true)
  );
}

export function startsTurn(item: StreamItem): boolean {
  return item.kind === "user_message" && !isMidTurnMessage(item) && !isMidTurnNotice(item);
}
