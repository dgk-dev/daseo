// Local fork (DASEO.md delta 180): takes credentials out of text the daemon puts on a row by itself,
// such as a subagent's current command. The rules are those of pi-local's
// extensions/secret-output-redaction.ts (known values, token formats) and
// extensions/wait-for/redact.ts (what a screen should not show); keep the three in step.

import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const MIN_KNOWN_VALUE_LENGTH = 12;
/** Credentials rotate while the daemon keeps running. */
const KNOWN_VALUES_MAX_AGE_MS = 10 * 60_000;
const CREDENTIAL_NAME =
  /(?:API_?KEY|_KEY$|^KEY$|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_PAT$|DATABASE_URL|_DSN$|CONNECTION_STRING)/i;

const VALUE = String.raw`"(?!\[redacted)[^"]*"?|'(?!\[redacted)[^']*'?|(?!\[redacted|\$|process\.env)[^\s"',;&)]+`;
const SECRET_WORD =
  "password|passwd|passphrase|[_-]pwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|비밀번호|비번|암호|패스워드";

const RULES: ReadonlyArray<[RegExp, string]> = [
  // Token formats.
  [/\btvly-[A-Za-z0-9_-]{16,}/g, "[redacted]"],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[redacted]"],
  [/\b(?:napi_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{30,}|vc[pk]_[A-Za-z0-9]{20,})/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    "[redacted]",
  ],
  // scheme://user:password@host, the password up to the last @; then a lone token before the @.
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/[^\s'"<>/@:]*):(?!\d+\/)[^\s'"<>]+@/gi, "$1:[redacted]@"],
  [/\b([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s'"<>/@:[\]]{12,}@/gi, "$1[redacted]@"],
  [
    /\b(authorization["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token|digest)\s+)?)(?!\[redacted|\$)[^\s"',;]+/gi,
    "$1[redacted]",
  ],
  [/\b(bearer\s+)(?!\[redacted|\$)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[redacted]"],
  [
    new RegExp(
      String.raw`(--?(?:[a-z0-9]+-){0,4}(?:password|passwd|passphrase|token|secret|api-key|access-key)\s+)(?!-)(?:${VALUE})`,
      "gi",
    ),
    "$1[redacted]",
  ],
  [/((?:^|\s)(?:-u|--user)[\s=]+["']?[^\s:"']+:)(?!\[redacted|\$)[^\s"']+/g, "$1[redacted]"],
  [/\b(sshpass\s+-p\s*)(?!\[redacted|["']?\$)\S+/g, "$1[redacted]"],
];
/** `token: 4096` is a count; every other value under such a name is hidden. */
const NAMED = new RegExp(
  String.raw`([A-Za-z0-9_-]{0,64}(?:${SECRET_WORD})["']?\s*[:=]\s*)(${VALUE})`,
  "gi",
);

export function hideSecrets(text: string, knownValues: readonly string[] = knownSecretValues()) {
  let result = text;
  for (const value of knownValues) {
    if (result.includes(value)) result = result.split(value).join("[redacted]");
  }
  for (const [pattern, replacement] of RULES) result = result.replace(pattern, replacement);
  return result.replace(NAMED, (whole, name: string, value: string) =>
    /token/i.test(name) && /^\d{1,7}$/.test(value) ? whole : `${name}[redacted]`,
  );
}

let known: { values: string[]; readAt: number } | null = null;

/** Credential values of the daemon's environment and of this Mac's credential files. */
function knownSecretValues(): readonly string[] {
  if (!known || Date.now() - known.readAt >= KNOWN_VALUES_MAX_AGE_MS) {
    known = {
      values: collectSecretValues(process.env, path.join(homedir(), ".config", "agent-secrets")),
      readAt: Date.now(),
    };
  }
  return known.values;
}

/** Longest first, so a value that contains another is replaced whole. */
export function collectSecretValues(
  env: Record<string, string | undefined>,
  directory: string,
): string[] {
  const values = new Set<string>();
  const add = (name: string, raw: string | undefined) => {
    const value = raw?.trim();
    if (value && value.length >= MIN_KNOWN_VALUE_LENGTH && CREDENTIAL_NAME.test(name)) {
      values.add(value);
    }
  };
  for (const [name, value] of Object.entries(env)) add(name, value);
  for (const text of readEnvFiles(directory)) {
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (match) add(match[1]!, match[2]!.trim().replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  return [...values].sort((left, right) => right.length - left.length);
}

function readEnvFiles(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".env"))
      .map((name) => readFileSync(path.join(directory, name), "utf8"));
  } catch {
    // No such folder on this host: the formats above still apply.
    return [];
  }
}
