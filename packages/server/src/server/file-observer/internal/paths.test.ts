import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { createObserverPaths } from "./paths.js";

const paths = createObserverPaths(process.platform);
const root = join("/", "repo");

/** The definition collapse has to match: drop every path inside an earlier, shorter one. */
function collapseByDefinition(input: string[]): string[] {
  return [...new Set(input)]
    .sort((left, right) => left.length - right.length)
    .filter(
      (path, index, all) => !all.slice(0, index).some((parent) => paths.isInside(parent, path)),
    );
}

describe("observer paths", () => {
  test("collapse keeps the outermost scopes in the order the definition gives", () => {
    const input = [
      join(root, "a", "b"),
      join(root, "a"),
      join(root, "ab"),
      join(root, "ab", "c"),
      join(root, "x", "y", "z"),
      join(root, "x", "y"),
      join(root, "a"),
      join(root, "q"),
    ];
    expect(paths.collapse(input)).toEqual(collapseByDefinition(input));
    expect(paths.collapse(input)).toEqual([
      join(root, "a"),
      join(root, "q"),
      join(root, "ab"),
      join(root, "x", "y"),
    ]);
  });

  test("collapse of a deleted tree's thousands of directories stays linear in their number", () => {
    const input: string[] = [];
    for (let pkg = 0; pkg < 5_000; pkg += 1) {
      input.push(join(root, "install", `pkg-${pkg}`));
      for (let dir = 0; dir < 6; dir += 1)
        input.push(join(root, "install", `pkg-${pkg}`, `d${dir}`));
    }
    input.push(join(root, "install"));
    expect(paths.collapse(input)).toEqual([join(root, "install")]);
    expect(paths.collapse(input.filter((path) => path !== join(root, "install")))).toHaveLength(
      5_000,
    );
  });

  test("coveredBy answers like isInside against any root", () => {
    const roots = [join(root, "node_modules"), join(root, "packages", "app", "dist")];
    const covered = paths.coveredBy(roots);
    const probes = [
      join(root, "node_modules"),
      join(root, "node_modules", "react", "index.js"),
      join(root, "node_modules_extra", "file"),
      join(root, "packages", "app", "dist", "a.js"),
      join(root, "packages", "app", "src", "a.ts"),
      root,
    ];
    for (const probe of probes) {
      expect(covered(probe)).toBe(roots.some((candidate) => paths.isInside(candidate, probe)));
    }
    expect(paths.coveredBy([])(join(root, "anything"))).toBe(false);
  });

  test("on Windows, coverage ignores case like isInside", () => {
    const windows = createObserverPaths("win32");
    const covered = windows.coveredBy(["C:\\Repo\\Node_Modules"]);
    expect(covered("c:\\repo\\node_modules\\pkg\\index.js")).toBe(
      windows.isInside("C:\\Repo\\Node_Modules", "c:\\repo\\node_modules\\pkg\\index.js"),
    );
    expect(windows.collapse(["C:\\Repo\\A\\B", "c:\\repo\\a"])).toEqual(["c:\\repo\\a"]);
  });
});
