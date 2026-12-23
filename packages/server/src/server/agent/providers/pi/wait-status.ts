import { AgentBackgroundWaitItemPayloadSchema } from "@getpaseo/protocol/messages";
import { z } from "zod";

import type { AgentBackgroundWaitProgress } from "../../agent-sdk-types.js";

// Local fork (DASEO.md delta 180): pi-local's wait_for extension publishes what its pending waits
// are doing through `ctx.ui.setStatus("wait_for", <JSON>)`, which Pi's RPC mode emits as an
// `extension_ui_request` that needs no answer.
const WAIT_STATUS_KEY = "wait_for";
const MAX_ITEMS = 8;
const MAX_LINE_LENGTH = 160;

const WaitStatusSchema = z.object({
  v: z.literal(1),
  observedAt: z.number(),
  items: z.array(z.unknown()),
});

export function isWaitStatusRequest(event: { method: string; [key: string]: unknown }): boolean {
  return event.method === "setStatus" && event.statusKey === WAIT_STATUS_KEY;
}

/** Null for anything that is not the published shape; an item that does not parse is left out. */
export function parseWaitStatus(statusText: unknown): AgentBackgroundWaitProgress | null {
  if (typeof statusText !== "string") return null;
  let value: unknown;
  try {
    value = JSON.parse(statusText);
  } catch {
    return null;
  }
  const status = WaitStatusSchema.safeParse(value);
  if (!status.success) return null;
  const items = status.data.items.slice(0, MAX_ITEMS).flatMap((raw) => {
    const item = AgentBackgroundWaitItemPayloadSchema.safeParse(raw);
    if (!item.success) return [];
    const { line, ...facts } = item.data;
    return [line === undefined ? facts : { ...facts, line: line.slice(0, MAX_LINE_LENGTH) }];
  });
  return { observedAt: status.data.observedAt, items };
}
