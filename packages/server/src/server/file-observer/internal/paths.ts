import { posix, resolve, win32 } from "node:path";

export interface ObserverPaths {
  isInside(root: string, path: string): boolean;
  normalizeIgnoredRoots(root: string, paths: string[]): string[];
  collapse(paths: string[]): string[];
  /** Tests whether a path is one of `roots` or inside one, in O(path depth) per call. */
  coveredBy(roots: Iterable<string>): (path: string) => boolean;
  isExpectedWatchDisappearance(error: unknown): boolean;
}

export function createObserverPaths(platform: NodeJS.Platform): ObserverPaths {
  const { dirname, sep } = platform === "win32" ? win32 : posix;

  function comparable(path: string): string {
    return platform === "win32" ? path.toLowerCase() : path;
  }

  function isInside(root: string, path: string): boolean {
    const comparedRoot = comparable(root);
    const comparedPath = comparable(path);
    return comparedPath === comparedRoot || comparedPath.startsWith(`${comparedRoot}${sep}`);
  }

  // Walks the path's ancestors against a set instead of testing every root, so
  // a burst of thousands of scopes (a deleted node_modules-sized tree) costs
  // O(scopes x depth), not O(scopes^2) (DASEO.md delta 154). Observer paths are
  // already normalized (resolve/join), which makes dirname equivalent to isInside.
  function hasAncestorIn(keys: ReadonlySet<string>, path: string): boolean {
    let current = comparable(path);
    for (;;) {
      if (keys.has(current)) return true;
      const parent = dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }

  function coveredBy(roots: Iterable<string>): (path: string) => boolean {
    const keys = new Set<string>();
    for (const root of roots) keys.add(comparable(root));
    return (path) => keys.size > 0 && hasAncestorIn(keys, path);
  }

  function collapse(paths: string[]): string[] {
    const kept: string[] = [];
    const keys = new Set<string>();
    for (const path of [...new Set(paths)].sort((left, right) => left.length - right.length)) {
      if (hasAncestorIn(keys, path)) continue;
      kept.push(path);
      keys.add(comparable(path));
    }
    return kept;
  }

  return {
    isInside,
    collapse,
    coveredBy,
    normalizeIgnoredRoots(root, paths) {
      const inside = paths
        .map((path) => resolve(path))
        .filter((path) => path !== root && isInside(root, path));
      return collapse(inside);
    },
    isExpectedWatchDisappearance(error) {
      const code = getErrorCode(error);
      return code === "ENOENT" || (platform === "win32" && code === "EPERM");
    },
  };
}

export function isMissingPathError(error: unknown): boolean {
  const code = getErrorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

export function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function getErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}
