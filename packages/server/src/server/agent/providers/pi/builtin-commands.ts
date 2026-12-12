/**
 * Local fork (DASEO.md delta 109): every Pi built-in slash command answers in Daseo.
 *
 * Pi's interactive mode handles its built-in commands itself; RPC `get_commands` lists only
 * extension, prompt-template, and skill commands, so before this table a typed `/reload` reached
 * the model as prompt text and cost a turn. Each built-in now either runs (`run`), shows
 * information in the timeline (`info`), or says where Daseo does it (`guide`). The client
 * intercepts `/new` and `/quit` before sending (aliases of `/clear` and `/exit`), so the server
 * only sees them with arguments.
 *
 * This file has no runtime imports on purpose: `~/ws/pi-local` doctor imports it with Node type
 * stripping and compares `PI_BUILTIN_COMMANDS` with the installed Pi's `BUILTIN_SLASH_COMMANDS`,
 * so a Pi upgrade that adds a built-in is reported before anyone types it.
 */

export type PiBuiltinCommandHandling = "run" | "info" | "guide";

export interface PiBuiltinCommand {
  name: string;
  /** Shown in autocomplete. Pi's own wording unless Daseo does something different. */
  description: string;
  argumentHint: string;
  handling: PiBuiltinCommandHandling;
}

export const PI_BUILTIN_COMMANDS: readonly PiBuiltinCommand[] = [
  {
    name: "compact",
    description: "Manually compact the session context",
    argumentHint: "[instructions]",
    handling: "run",
  },
  {
    name: "autocompact",
    description: "Toggle automatic context compaction",
    argumentHint: "[on|off|toggle]",
    handling: "run",
  },
  {
    name: "reload",
    description: "Restart Pi to reload extensions, skills, prompts, and context files",
    argumentHint: "",
    handling: "run",
  },
  {
    name: "model",
    description: "Switch model, or show the current one",
    argumentHint: "[provider/model]",
    handling: "run",
  },
  {
    name: "thinking",
    description: "Set thinking level, or show the levels",
    argumentHint: "[level]",
    handling: "run",
  },
  {
    name: "name",
    description: "Set session display name",
    argumentHint: "<name>",
    handling: "run",
  },
  {
    name: "export",
    description: "Export session (HTML default, or specify path: .html/.jsonl)",
    argumentHint: "[path]",
    handling: "run",
  },
  {
    name: "session",
    description: "Show session info and stats",
    argumentHint: "",
    handling: "info",
  },
  {
    name: "changelog",
    description: "Show changelog entries",
    argumentHint: "",
    handling: "info",
  },
  {
    name: "hotkeys",
    description: "Show where Daseo keyboard shortcuts are listed",
    argumentHint: "",
    handling: "info",
  },
  {
    name: "new",
    description: "Archive this agent and start a fresh draft (same as /clear)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "quit",
    description: "Archive the current agent (same as /exit)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "tree",
    description: "Navigate session tree (in Daseo: rewind from a message)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "fork",
    description: "Create a new fork from a previous user message (in Daseo: rewind)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "clone",
    description: "Duplicate the current session at the current position",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "resume",
    description: "Resume another session (in Daseo: Import session)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "import",
    description: "Import a JSONL session (in Daseo: Import session)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "copy",
    description: "Copy last agent message to clipboard (in Daseo: the message's copy button)",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "share",
    description: "Share session via a Radius artifact or a GitHub gist",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "settings",
    description: "Open settings menu",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "scoped-models",
    description: "Enable/disable models for Ctrl+P cycling",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "login",
    description: "Configure provider authentication",
    argumentHint: "<provider>",
    handling: "guide",
  },
  {
    name: "logout",
    description: "Remove provider authentication",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "trust",
    description: "Save project trust decision for future sessions",
    argumentHint: "",
    handling: "guide",
  },
  {
    name: "bug",
    description: "Report a bug to the Pi developers",
    argumentHint: "<description>",
    handling: "guide",
  },
];

const BUILTIN_BY_NAME = new Map(PI_BUILTIN_COMMANDS.map((command) => [command.name, command]));

export function findPiBuiltinCommand(name: string): PiBuiltinCommand | null {
  return BUILTIN_BY_NAME.get(name.toLowerCase()) ?? null;
}

export interface SlashCommandToken {
  name: string;
  args?: string;
}

/**
 * A command candidate is `/name` at the start, where the name starts with a letter and holds only
 * letters, digits, `_`, `:`, `.`, or `-`, followed by whitespace or the end. `/Users/me/a.txt`,
 * `/tmp/x 봐줘`, and `/` followed by Korean are ordinary text and go to the model.
 */
const SLASH_COMMAND_PATTERN = /^\/([A-Za-z][\w:.-]*)(?:\s+([\s\S]*))?$/;

export function parseSlashCommandToken(text: string): SlashCommandToken | null {
  const match = SLASH_COMMAND_PATTERN.exec(text.trim());
  if (!match) {
    return null;
  }
  const name = match[1]!;
  const args = match[2]?.trim();
  return args ? { name, args } : { name };
}

function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0]!;
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      previous[j] = Math.min(above + 1, previous[j - 1]! + 1, diagonal + cost);
      diagonal = above;
    }
  }
  return previous[b.length]!;
}

/** Up to `limit` known names close to `name`: prefix matches first, then by edit distance. */
export function suggestSlashCommands(
  name: string,
  knownNames: readonly string[],
  limit = 3,
): string[] {
  const target = name.toLowerCase();
  const maxDistance = Math.max(1, Math.floor(target.length / 3));
  const scored: Array<{ name: string; score: number }> = [];
  for (const candidate of new Set(knownNames)) {
    const lower = candidate.toLowerCase();
    if (lower === target) continue;
    if (lower.startsWith(target) || (target.length >= 3 && lower.includes(target))) {
      scored.push({ name: candidate, score: lower.startsWith(target) ? 0 : 0.5 });
      continue;
    }
    const distance = editDistance(target, lower);
    if (distance <= maxDistance) {
      scored.push({ name: candidate, score: distance });
    }
  }
  scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit).map((entry) => entry.name);
}

/** Edit distance where swapping two neighbors counts as one edit (optimal string alignment). */
function typoDistance(a: string, b: string): number {
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i += 1) {
    const row = Array.from({ length: b.length + 1 }, () => 0);
    row[0] = i;
    rows.push(row);
  }
  for (let j = 0; j <= b.length; j += 1) rows[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      }
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

/** Shortest name that can count as a typo; `/tmp`, `/etc`, `/bin` stay text. */
const MIN_TYPO_NAME_LENGTH = 4;

/**
 * Known names one edit away from `name` (a changed, missing, extra, or swapped character). Only
 * these make an unknown `/word` look like a typo and stop it before the model. Prefix and
 * substring matches never do: autocomplete already offers those, and a Claude Code command such
 * as `/code-review` or `/loop`, which the harness behind the Pi bridge answers itself, must reach
 * it. Two edits were measured too loose: `/effort` hit `/export` and `/rename` hit `/name`.
 */
export function suggestTypoCommands(
  name: string,
  knownNames: readonly string[],
  limit = 3,
): string[] {
  const target = name.toLowerCase();
  if (target.length < MIN_TYPO_NAME_LENGTH) return [];
  const matches = new Set<string>();
  for (const candidate of knownNames) {
    const lower = candidate.toLowerCase();
    if (lower !== target && typoDistance(target, lower) === 1) matches.add(candidate);
  }
  return [...matches].sort().slice(0, limit);
}

export function formatUnknownSlashCommand(name: string, suggestions: readonly string[]): string {
  return [
    `There is no /${name} command. Nothing was sent to the model.`,
    `Did you mean: ${suggestions.map((suggestion) => `/${suggestion}`).join(", ")}`,
    `If this was text, not a command, put a word in front and send it again (for example "path /${name}").`,
  ].join("\n");
}

/** What a `guide` built-in says, by name. `login`/`logout` add the account commands they find. */
export const PI_BUILTIN_GUIDES: Readonly<Record<string, string>> = {
  new: "In Daseo, /new with no arguments archives this agent and opens a new draft (same as /clear).",
  quit: "In Daseo, /quit with no arguments archives this agent (same as /exit).",
  tree: "Daseo has no session tree. Use 'Rewind to this message' next to the message you want to go back to; you can rewind the conversation, the files, or both.",
  fork: "In Daseo, use 'Rewind to this message' next to your message where the branch should start. Pi's /fork is not run because it swaps the session file and would break Daseo's history.",
  clone:
    "Daseo has no session clone. Use /new to start fresh with the same settings, or /export to save this conversation to a file.",
  resume:
    "In Daseo, open another Pi session with 'Import session' in the ⋯ menu of the workspace header.",
  import:
    "In Daseo, use 'Import session' in the ⋯ menu of the workspace header. Pi's /import is not run because it swaps the session file.",
  copy: "In Daseo, copy with the 'Copy message' button next to a reply (the server cannot write to this device's clipboard).",
  share:
    "Sharing uploads the session to an outside service (gist or Radius), so Daseo does not run it. Make an HTML file with /export and upload it yourself.",
  settings:
    "Change Daseo settings in the app's Settings screen. Pi settings live in `~/.pi/agent/settings.json`; after editing it, send /reload to read it again.",
  "scoped-models":
    "Daseo's model list follows enabledModels in the Pi settings `~/.pi/agent/settings.json`. Switch models with the model picker in the composer or with /model <name>.",
  login:
    "Daseo cannot open the Pi login screen. Run `pi auth login <provider>` in a terminal on the Mac.",
  logout:
    "Daseo cannot open the Pi logout screen. Run `pi auth logout <provider>` in a terminal on the Mac.",
  trust:
    "Pi started by Daseo follows the saved trust settings. To save a trust decision, open `pi` in this folder in a terminal on the Mac and run /trust.",
  bug: "Report Pi bugs with /bug in `pi` in a terminal on the Mac. For Daseo problems, use 'Report an issue' under Help and support.",
};

/** Extension commands that manage accounts, named in the login and logout guides. */
export function findAccountCommands(commandNames: readonly string[]): string[] {
  return commandNames.filter((name) => /(auth|login|logout|account)/i.test(name)).sort();
}

export function formatBuiltinGuide(name: string, accountCommands: readonly string[] = []): string {
  const guide = PI_BUILTIN_GUIDES[name] ?? `Daseo does not run /${name}.`;
  if ((name === "login" || name === "logout") && accountCommands.length > 0) {
    return `${guide}\nAccount commands here: ${accountCommands.map((command) => `/${command}`).join(", ")}`;
  }
  return guide;
}

export const PI_HOTKEYS_TEXT =
  "To see Daseo's shortcuts, press ? outside the composer, or open 'Keyboard shortcuts' under Help and support. You can change them in Settings; the phone app has no shortcuts.";
