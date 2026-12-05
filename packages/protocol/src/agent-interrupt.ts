/**
 * Daseo delta 157: what asked the daemon to interrupt a running agent. A client sends it on
 * `cancel_agent_request.source`; the daemon logs it and records it on the interrupt marker
 * row it appends to the agent's timeline, which the app shows as `interrupted (esc)`.
 *
 * The wire carries an open string so a later source never breaks an older peer; this
 * normalization runs after validation and maps anything unknown to `other`.
 */
export const AGENT_INTERRUPT_SOURCES = ["escape", "button", "voice", "tool", "other"] as const;

export type AgentInterruptSource = (typeof AGENT_INTERRUPT_SOURCES)[number];

/** The marker an interrupted turn carries. A null source is a client that did not say (older). */
export interface AgentInterruptMarker {
  source: AgentInterruptSource | null;
}

const KNOWN_SOURCES: ReadonlySet<string> = new Set(AGENT_INTERRUPT_SOURCES);

export function normalizeAgentInterruptSource(
  value: string | null | undefined,
): AgentInterruptSource | null {
  if (value === undefined || value === null || value.length === 0) return null;
  return KNOWN_SOURCES.has(value) ? (value as AgentInterruptSource) : "other";
}

const SOURCE_LABELS: Record<AgentInterruptSource, string> = {
  escape: "esc",
  button: "button",
  voice: "voice",
  tool: "tool",
  other: "other",
};

/**
 * The conversation line for an interrupt. English command vocabulary like the composer's hint
 * line: `interrupted (esc)`, or `interrupted` when the client did not say what caused it.
 */
export function formatAgentInterruptLabel(source: string | null | undefined): string {
  const normalized = normalizeAgentInterruptSource(source);
  return normalized ? `interrupted (${SOURCE_LABELS[normalized]})` : "interrupted";
}
