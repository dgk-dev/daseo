import { describe, expect, it } from "vitest";
import {
  resolveSidebarWorkspaceAccessibilityLabel,
  resolveSidebarWorkspaceTitleLines,
} from "@/components/sidebar/sidebar-workspace-title";

describe("resolveSidebarWorkspaceTitleLines", () => {
  const workspace = { name: "Investigate search", currentBranch: "fix/search" };

  it("uses the workspace name in title mode", () => {
    expect(resolveSidebarWorkspaceTitleLines({ workspace, workspaceTitleSource: "title" })).toEqual(
      { main: "Investigate search", secondary: null },
    );
  });

  it("uses the branch name in branch mode", () => {
    expect(
      resolveSidebarWorkspaceTitleLines({ workspace, workspaceTitleSource: "branch" }),
    ).toEqual({ main: "fix/search", secondary: null });
  });

  it("falls back to the workspace name in branch mode without a branch", () => {
    expect(
      resolveSidebarWorkspaceTitleLines({
        workspace: { name: "Local folder", currentBranch: null },
        workspaceTitleSource: "branch",
      }),
    ).toEqual({ main: "Local folder", secondary: null });
  });

  it.each([
    ["title", "Investigate search"],
    ["branch", "fix/search"],
  ] as const)("puts the %s label under the now line", (workspaceTitleSource, secondary) => {
    expect(
      resolveSidebarWorkspaceTitleLines({
        workspace: { ...workspace, nowLine: "Index rebuild running" },
        workspaceTitleSource,
      }),
    ).toEqual({ main: "Index rebuild running", secondary });
  });
});

describe("resolveSidebarWorkspaceAccessibilityLabel", () => {
  it("includes the visible host badge with the workspace title", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search", statusBucket: "done" },
      workspaceTitleSource: "title",
      hostBadgeLabel: "Build host",
    });

    expect(label).toBe("Investigate search, Build host");
  });

  it("owns every visual row contributor in one accessible label", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: {
        name: "Investigate search",
        currentBranch: "fix/search",
        statusBucket: "running",
      },
      workspaceTitleSource: "branch",
      leadingProjectName: "Search project",
      hostBadgeLabel: "Build host",
      pullRequestLabel: "Pull request 42",
      serviceLabel: "Service web running",
    });

    expect(label).toBe(
      "Search project, fix/search, Build host, Pull request 42, Service web running, Working",
    );
  });

  it("says where the session stands right before its name", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: {
        name: "매장 안내",
        currentBranch: null,
        statusBucket: "running",
        nowLine: "초안 승인 대기",
      },
      workspaceTitleSource: "title",
      hostBadgeLabel: "Build host",
    });

    expect(label).toBe("초안 승인 대기, 매장 안내, Build host, Working");
  });

  it("omits the idle status from the workspace label", () => {
    const label = resolveSidebarWorkspaceAccessibilityLabel({
      workspace: { name: "Investigate search", currentBranch: "fix/search", statusBucket: "done" },
      workspaceTitleSource: "title",
      leadingProjectName: "Search project",
      hostBadgeLabel: "Build host",
    });

    expect(label).toBe("Search project, Investigate search, Build host");
  });
});
