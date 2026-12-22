import type { z } from "zod";

export interface PaseoToolExecutionContext {
  signal?: AbortSignal;
  sendUpdate?: (update: PaseoToolResult) => void;
  /** Tells the caller the call is still pending, which restarts its request timeout (delta 175). */
  keepAlive?: () => void;
}

export interface PaseoToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface PaseoToolConfig {
  title?: string;
  description?: string;
  inputSchema?: z.ZodRawShape | z.ZodType;
  outputSchema?: z.ZodRawShape;
  /**
   * Rewrites a call's raw arguments before inputSchema validates them, for argument
   * names agents commonly send in place of the real ones. It never changes what
   * tools/list advertises; inputSchema stays the only contract.
   */
  normalizeInput?: (input: unknown) => unknown;
  /**
   * Called with the normalized arguments of a call inputSchema refused; the refusal is answered
   * once this resolves. For a tool whose failure decides what happens to other calls (delta 176).
   */
  onInputRefused?: (input: unknown, context: PaseoToolExecutionContext) => Promise<void>;
}

export interface PaseoToolDefinition extends PaseoToolConfig {
  name: string;
  description: string;
  handler: (input: unknown, context: PaseoToolExecutionContext) => Promise<PaseoToolResult>;
}

export interface PaseoToolCatalog {
  tools: ReadonlyMap<string, PaseoToolDefinition>;
  getTool(name: string): PaseoToolDefinition | undefined;
  executeTool(
    name: string,
    input: unknown,
    context?: PaseoToolExecutionContext,
  ): Promise<PaseoToolResult>;
}

export interface PaseoToolRuntimeContext {
  callerAgentId?: string;
  enableVoiceTools?: boolean;
  voiceOnly?: boolean;
}

export type PaseoToolCatalogFactory = (
  context: PaseoToolRuntimeContext,
) => PaseoToolCatalog | Promise<PaseoToolCatalog>;
