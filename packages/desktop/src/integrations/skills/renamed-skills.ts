import path from "node:path";
import type { SkillTargets } from "./operations.js";
import { isManagedSkillDir, retireManagedSkillDir } from "./sync.js";

/**
 * Bundled skills renamed when the CLI became `daseo` (Daseo delta 3), old name to new.
 * The old directories are retired after the new ones are installed, so no agent sees
 * both sets; a stored custom selection that names an old skill means the new one.
 */
export const RENAMED_SKILL_NAMES: Readonly<Record<string, string>> = {
  paseo: "daseo",
  "paseo-advisor": "daseo-advisor",
  "paseo-committee": "daseo-committee",
  "paseo-handoff": "daseo-handoff",
  "paseo-help": "daseo-help",
  "paseo-plugin": "daseo-plugin",
};

export function currentSkillName(name: string): string {
  return Object.hasOwn(RENAMED_SKILL_NAMES, name) ? RENAMED_SKILL_NAMES[name] : name;
}

type SkillHomes = Pick<SkillTargets, "agentsDir" | "claudeDir" | "codexDir">;

/** Old-name directories, skipping any name the bundle ships again. */
function renamedSkillDirs(targets: SkillHomes, available: readonly string[]): string[] {
  const dirs: string[] = [];
  for (const home of [targets.agentsDir, targets.claudeDir, targets.codexDir]) {
    for (const oldName of Object.keys(RENAMED_SKILL_NAMES)) {
      if (available.includes(oldName)) continue;
      dirs.push(path.join(home, oldName));
    }
  }
  return dirs;
}

/** True when an old-name directory this sync installed is still on disk. */
export async function hasRetirableRenamedSkill(
  targets: SkillHomes,
  available: readonly string[],
): Promise<boolean> {
  for (const dir of renamedSkillDirs(targets, available)) {
    if (await isManagedSkillDir(dir)) return true;
  }
  return false;
}

/**
 * Retires every old-name directory that carries this sync's manifest. Directories
 * without it (a user's own skill that happens to share a name) are not touched.
 * Returns true when anything was removed.
 */
export async function retireRenamedSkills(
  targets: SkillHomes,
  available: readonly string[],
): Promise<boolean> {
  let changed = false;
  for (const dir of renamedSkillDirs(targets, available)) {
    if (await retireManagedSkillDir(dir)) changed = true;
  }
  return changed;
}
