import {
  type AgentBackgroundWaitItemPayload,
  AgentBackgroundWaitItemPayloadSchema,
} from "@getpaseo/protocol/messages";
import { z } from "zod";

import type { AgentBackgroundWaitProgress } from "../../agent-sdk-types.js";

// Local fork (DASEO.md delta 180): pi-local's wait_for extension publishes what its pending waits
// are doing through `ctx.ui.setStatus("wait_for", <JSON>)`, which Pi's RPC mode emits as an
// `extension_ui_request` that needs no answer.
const WAIT_STATUS_KEY = "wait_for";
/** As many as one session can have (pi-local MAX_ACTIVE_WAITS). */
const MAX_ITEMS = 16;
const MAX_LINE_LENGTH = 160;
const MAX_LABEL_LENGTH = 200;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The extension cuts its texts itself; this bounds any other sender, at a whole character. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = 0;
  for (const { index, segment } of graphemes.segment(text.slice(0, max + 64))) {
    if (index + segment.length > max) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

const WaitStatusSchema = z.object({
  v: z.literal(1),
  observedAt: z.number(),
  items: z.array(z.unknown()),
});

export function isWaitStatusRequest(event: { method: string; [key: string]: unknown }): boolean {
  return event.method === "setStatus" && event.statusKey === WAIT_STATUS_KEY;
}

/**
 * Null for anything that is not the published shape. An item that does not parse is left out; when
 * none does, the report says nothing and the facts known so far stand.
 */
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
  const items = new Map<string, AgentBackgroundWaitItemPayload>();
  for (const raw of status.data.items) {
    if (items.size >= MAX_ITEMS) break;
    const parsed = AgentBackgroundWaitItemPayloadSchema.safeParse(raw);
    if (!parsed.success || items.has(parsed.data.id)) continue;
    const { label, line, stage, ...facts } = parsed.data;
    items.set(facts.id, {
      ...facts,
      label: clip(label, MAX_LABEL_LENGTH),
      ...(line === undefined ? {} : { line: clip(line, MAX_LINE_LENGTH) }),
      ...(stage === undefined ? {} : { stage: clip(stage, MAX_LINE_LENGTH) }),
    });
  }
  if (items.size === 0 && status.data.items.length > 0) return null;
  return { observedAt: status.data.observedAt, items: [...items.values()] };
}
