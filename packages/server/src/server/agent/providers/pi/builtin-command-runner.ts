import { constants as fsConstants } from "node:fs";
import { access, copyFile, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { AgentOutOfBandHost } from "../../agent-sdk-types.js";
import {
  PI_HOTKEYS_TEXT,
  findAccountCommands,
  formatBuiltinGuide,
  suggestSlashCommands,
} from "./builtin-commands.js";
import type { PiModel, PiSessionState, PiSessionStats } from "./rpc-types.js";

/** The Pi RPC calls the built-in commands use. */
export interface PiBuiltinRuntime {
  getState(): Promise<PiSessionState>;
  getSessionStats(): Promise<PiSessionStats>;
  getAvailableModels(): Promise<PiModel[]>;
  request(command: { type: string; [key: string]: unknown }): Promise<unknown>;
}

export interface PiChangelog {
  path: string;
  text: string;
}

export interface PiBuiltinCommandInput {
  /** Lower-case built-in name from `PI_BUILTIN_COMMANDS` (not compact or autocompact). */
  name: string;
  args?: string;
  runtime: PiBuiltinRuntime;
  host: AgentOutOfBandHost | undefined;
  cwd: string;
  /** Names Pi's RPC lists (extensions, prompt templates, skills). */
  rpcCommandNames: readonly string[];
  readChangelog?: () => Promise<PiChangelog | null>;
  say(text: string): void;
}

const CHANGELOG_DISPLAY_LIMIT = 3_500;
const MODEL_LIST_LIMIT = 8;

export async function runPiBuiltinCommand(input: PiBuiltinCommandInput): Promise<void> {
  switch (input.name) {
    case "reload":
      return runReload(input);
    case "model":
      return runModel(input);
    case "thinking":
      return runThinking(input);
    case "name":
      return runName(input);
    case "export":
      return runExport(input);
    case "session":
      return runSession(input);
    case "changelog":
      return runChangelog(input);
    case "hotkeys":
      input.say(PI_HOTKEYS_TEXT);
      return;
    default:
      input.say(formatBuiltinGuide(input.name, findAccountCommands(input.rpcCommandNames)));
  }
}

async function runReload(input: PiBuiltinCommandInput): Promise<void> {
  const { host } = input;
  if (!host) {
    input.say("Pi cannot be restarted from here. Use Reload agent in the tab menu.");
    return;
  }
  if (host.hasActiveRun()) {
    input.say(
      "A turn is running, so nothing was reloaded. Send /reload again after the turn ends, or stop it first.",
    );
    return;
  }
  input.say(
    "Restarting Pi on the same session to reload extensions, skills, prompts, and context files.",
  );
  await host.reload();
  input.say("Reloaded.");
}

export type PiModelResolution =
  | { kind: "match"; model: PiModel }
  | { kind: "ambiguous"; candidates: PiModel[] }
  | { kind: "none"; suggestions: PiModel[] };

function modelKey(model: PiModel): string {
  return `${model.provider}/${model.id}`;
}

function uniqueMatch(models: PiModel[]): PiModelResolution | null {
  if (models.length === 1) return { kind: "match", model: models[0]! };
  if (models.length > 1) return { kind: "ambiguous", candidates: models };
  return null;
}

/** `provider/id`, a bare id, a display name, or a unique part of one, case-insensitive. */
export function resolvePiModelArgument(argument: string, models: PiModel[]): PiModelResolution {
  const query = argument.trim().toLowerCase();
  const byExactKey = uniqueMatch(models.filter((model) => modelKey(model).toLowerCase() === query));
  if (byExactKey) return byExactKey;
  const byId = uniqueMatch(models.filter((model) => model.id.toLowerCase() === query));
  if (byId) return byId;
  const byName = uniqueMatch(models.filter((model) => model.name?.toLowerCase() === query));
  if (byName) return byName;
  const partial = models.filter(
    (model) =>
      modelKey(model).toLowerCase().includes(query) ||
      (model.name?.toLowerCase().includes(query) ?? false),
  );
  const byPart = uniqueMatch(partial);
  if (byPart) return byPart;
  const byKey = new Map(models.map((model) => [modelKey(model), model]));
  const close = suggestSlashCommands(query, [...byKey.keys()], MODEL_LIST_LIMIT);
  return { kind: "none", suggestions: close.flatMap((key) => byKey.get(key) ?? []) };
}

function formatModelList(models: PiModel[]): string {
  const shown = models.slice(0, MODEL_LIST_LIMIT).map((model) => `\`${modelKey(model)}\``);
  const more =
    models.length > MODEL_LIST_LIMIT ? ` and ${models.length - MODEL_LIST_LIMIT} more` : "";
  return `${shown.join(", ")}${more}`;
}

async function runModel(input: PiBuiltinCommandInput): Promise<void> {
  const state = await input.runtime.getState();
  const current = state.model ? modelKey(state.model) : "unknown";
  if (!input.args) {
    input.say(
      `Current model: \`${current}\`\nTo change it, use the model picker in the composer or send /model <provider/model>.`,
    );
    return;
  }
  const models = await input.runtime.getAvailableModels();
  const resolution = resolvePiModelArgument(input.args, models);
  if (resolution.kind === "ambiguous") {
    input.say(
      `Several models match '${input.args}': ${formatModelList(resolution.candidates)}\nPick one and send /model <provider/model>.`,
    );
    return;
  }
  if (resolution.kind === "none") {
    const hint =
      resolution.suggestions.length > 0
        ? `\nSimilar models: ${formatModelList(resolution.suggestions)}`
        : "";
    input.say(`No model matches '${input.args}'. The current model is \`${current}\`.${hint}`);
    return;
  }
  if (!input.host) {
    input.say("The model cannot be changed from here. Use the model picker in the composer.");
    return;
  }
  const target = modelKey(resolution.model);
  await input.host.setModel(target);
  input.say(`Switched the model to \`${target}\`.`);
}

async function runThinking(input: PiBuiltinCommandInput): Promise<void> {
  const state = await input.runtime.getState();
  const data = (await input.runtime.request({ type: "get_available_thinking_levels" })) as {
    levels?: unknown;
  } | null;
  const levels = Array.isArray(data?.levels)
    ? data.levels.filter((level): level is string => typeof level === "string")
    : [];
  const levelList = levels.length > 0 ? levels.join(", ") : "unknown";
  if (!input.args) {
    input.say(
      `Current thinking level: ${state.thinkingLevel}\nAvailable levels: ${levelList}\nTo change it, send /thinking <level>.`,
    );
    return;
  }
  const level = input.args.trim().toLowerCase();
  if (!levels.includes(level)) {
    input.say(`This model has no '${input.args}' level. Available levels: ${levelList}`);
    return;
  }
  if (!input.host) {
    input.say(
      "The thinking level cannot be changed from here. Use the thinking level picker in the composer.",
    );
    return;
  }
  await input.host.setThinkingOption(level);
  input.say(`Set the thinking level to ${level}.`);
}

async function runName(input: PiBuiltinCommandInput): Promise<void> {
  const title = input.args?.trim();
  if (!title) {
    const state = await input.runtime.getState();
    const current = state.sessionName ? `'${state.sessionName}'` : "none";
    input.say(`Current Pi session name: ${current}\nTo change it, send /name <name>.`);
    return;
  }
  await input.runtime.request({ type: "set_session_name", name: title });
  await input.host?.rename(title);
  input.say(`Renamed to '${title}'. Automatic naming will not overwrite this name.`);
}

function resolveUserPath(cwd: string, target: string): string {
  if (target === "~") return os.homedir();
  if (target.startsWith("~/")) return path.join(os.homedir(), target.slice(2));
  return path.resolve(cwd, target);
}

async function runExport(input: PiBuiltinCommandInput): Promise<void> {
  const target = input.args ? resolveUserPath(input.cwd, input.args) : null;
  if (target?.toLowerCase().endsWith(".jsonl")) {
    const state = await input.runtime.getState();
    if (!state.sessionFile) {
      input.say("This session has no session file, so it cannot be exported as JSONL.");
      return;
    }
    try {
      await copyFile(state.sessionFile, target, fsConstants.COPYFILE_EXCL);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      input.say(
        code === "EEXIST"
          ? `\`${target}\` already exists and was not overwritten. Give another path.`
          : `Could not export as JSONL: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    input.say(`Exported the session as JSONL: \`${target}\``);
    return;
  }
  const data = (await input.runtime.request({
    type: "export_html",
    ...(target ? { outputPath: target } : {}),
  })) as { path?: unknown } | null;
  const written = typeof data?.path === "string" ? data.path : target;
  input.say(
    written ? `Exported the session as HTML: \`${written}\`` : "Exported the session as HTML.",
  );
}

function formatNumber(value: number | null | undefined): string | null {
  return typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US") : null;
}

export function formatPiSessionInfo(state: PiSessionState, stats: PiSessionStats): string {
  const lines = [`Session name: ${state.sessionName ?? "none"}`];
  if (state.sessionFile) lines.push(`Session file: \`${state.sessionFile}\``);
  lines.push(`Session ID: ${state.sessionId}`);
  if (state.model)
    lines.push(`Model: \`${modelKey(state.model)}\`, thinking level: ${state.thinkingLevel}`);
  lines.push(`Messages: ${state.messageCount}`);
  const tokens = stats.tokens;
  if (tokens) {
    const parts = [
      ["input", tokens.input],
      ["output", tokens.output],
      ["cache read", tokens.cacheRead],
      ["cache write", tokens.cacheWrite],
      ["total", tokens.total],
    ]
      .map(([label, value]) => {
        const formatted = formatNumber(value as number | undefined);
        return formatted ? `${label} ${formatted}` : null;
      })
      .filter((part): part is string => part !== null);
    if (parts.length > 0) lines.push(`Tokens: ${parts.join(", ")}`);
  }
  if (typeof stats.cost === "number") lines.push(`Cost: $${stats.cost.toFixed(4)}`);
  const usage = stats.contextUsage ?? state.contextUsage;
  const used = formatNumber(usage?.tokens);
  const window = formatNumber(usage?.contextWindow);
  if (used && window) {
    const percent = typeof usage?.percent === "number" ? ` (${usage.percent.toFixed(1)}%)` : "";
    lines.push(`Context: ${used} / ${window}${percent}`);
  }
  if (state.autoCompactionEnabled !== undefined) {
    lines.push(`Auto-compaction: ${state.autoCompactionEnabled ? "on" : "off"}`);
  }
  return lines.join("\n");
}

async function runSession(input: PiBuiltinCommandInput): Promise<void> {
  const [state, stats] = await Promise.all([
    input.runtime.getState(),
    input.runtime.getSessionStats(),
  ]);
  input.say(formatPiSessionInfo(state, stats));
}

/** The newest version section of a Pi CHANGELOG.md, capped for the timeline. */
export function latestChangelogSection(markdown: string): string | null {
  const latest = markdown
    .split(/^(?=## )/m)
    .find((section) => section.startsWith("## "))
    ?.trim();
  if (!latest) return null;
  if (latest.length <= CHANGELOG_DISPLAY_LIMIT) return latest;
  return `${latest.slice(0, CHANGELOG_DISPLAY_LIMIT).trimEnd()}\n…`;
}

async function runChangelog(input: PiBuiltinCommandInput): Promise<void> {
  const changelog = await (input.readChangelog ?? readInstalledPiChangelog)();
  const section = changelog ? latestChangelogSection(changelog.text) : null;
  if (!changelog || !section) {
    input.say(
      "Could not find the installed Pi's changelog. Run `pi --version` in a terminal on the Mac to see the version.",
    );
    return;
  }
  input.say(`${section}\n\nFull changelog: \`${changelog.path}\``);
}

async function findOnPath(command: string): Promise<string | null> {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, command);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // not in this directory
    }
  }
  return null;
}

/** Find CHANGELOG.md next to the `pi` on PATH, which is the binary Daseo launches. */
export async function readInstalledPiChangelog(): Promise<PiChangelog | null> {
  const binary = await findOnPath("pi");
  if (!binary) return null;
  let dir = path.dirname(await realpath(binary));
  for (let depth = 0; depth < 6; depth += 1) {
    try {
      const manifest = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8")) as {
        name?: unknown;
      };
      if (typeof manifest.name === "string" && manifest.name.endsWith("pi-coding-agent")) {
        const changelogPath = path.join(dir, "CHANGELOG.md");
        return { path: changelogPath, text: await readFile(changelogPath, "utf8") };
      }
    } catch {
      // no package.json here, keep walking up
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
