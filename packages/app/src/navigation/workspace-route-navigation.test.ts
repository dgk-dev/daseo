import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NavigationContainerRefWithCurrent } from "@react-navigation/native";
import {
  navigateToHostWorkspaceRoute,
  registerWorkspaceRouteNavigationRef,
} from "./workspace-route-navigation";

function createNavigationRef(rootState: unknown, options: { ready?: boolean } = {}) {
  const dispatch = vi.fn();
  const navigationRef = {
    current: {
      isReady: () => options.ready ?? true,
      getRootState: () => rootState,
      dispatch,
    },
  } as unknown as NavigationContainerRefWithCurrent<ReactNavigation.RootParamList>;

  return { navigationRef, dispatch };
}

describe("navigateToHostWorkspaceRoute", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    registerWorkspaceRouteNavigationRef({
      current: null,
    } as unknown as NavigationContainerRefWithCurrent<ReactNavigation.RootParamList>)();
  });

  it("falls back to route navigation when no host route is mounted yet", () => {
    const { navigationRef, dispatch } = createNavigationRef({
      key: "root-stack",
      routeNames: ["index", "settings/[section]", "h/[serverId]"],
      routes: [{ key: "settings-general", name: "settings/[section]" }],
    });
    registerWorkspaceRouteNavigationRef(navigationRef);
    const dismissTo = vi.fn();

    navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace-a", { dismissTo });

    expect(dispatch).not.toHaveBeenCalled();
    expect(dismissTo).toHaveBeenCalledWith("/h/server-1/workspace/workspace-a");
  });

  it("pops to the mounted host route and targets the requested workspace", () => {
    const { navigationRef, dispatch } = createNavigationRef({
      key: "root-stack",
      routeNames: ["index", "settings/[section]", "h/[serverId]"],
      routes: [
        {
          key: "host-server-1",
          name: "h/[serverId]",
          params: { serverId: "server-1" },
        },
        { key: "settings-general", name: "settings/[section]" },
      ],
    });
    registerWorkspaceRouteNavigationRef(navigationRef);
    const dismissTo = vi.fn();

    navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace-a", { dismissTo });

    expect(dismissTo).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({
      type: "POP_TO",
      target: "root-stack",
      payload: {
        name: "h/[serverId]",
        params: {
          serverId: "server-1",
          screen: "workspace/[workspaceId]/index",
          params: {
            serverId: "server-1",
            workspaceId: "workspace-a",
          },
          pop: true,
        },
      },
    });
  });

  it("preserves a workspace open intent in the POP_TO target", () => {
    const { navigationRef, dispatch } = createNavigationRef({
      key: "root-stack",
      routes: [{ key: "host-server-1", name: "h/[serverId]" }],
    });
    registerWorkspaceRouteNavigationRef(navigationRef);

    navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace-a?open=agent%3Aagent-1");

    expect(dispatch).toHaveBeenCalledWith({
      type: "POP_TO",
      target: "root-stack",
      payload: {
        name: "h/[serverId]",
        params: {
          serverId: "server-1",
          screen: "workspace/[workspaceId]/index",
          params: {
            serverId: "server-1",
            workspaceId: "workspace-a",
            open: "agent:agent-1",
          },
          pop: true,
        },
      },
    });
  });

  describe("between two workspaces of one host", () => {
    function focusedOn(leaf: { name: string; params?: object }) {
      return {
        key: "expo-root",
        index: 0,
        routes: [
          {
            key: "root-route",
            name: "__root",
            state: {
              key: "root-stack",
              index: 1,
              routes: [
                { key: "index", name: "index" },
                {
                  key: "host-server-1",
                  name: "h/[serverId]",
                  params: { serverId: "server-1" },
                  state: { key: "host-stack", index: 0, routes: [{ key: "leaf", ...leaf }] },
                },
              ],
            },
          },
        ],
      };
    }
    const workspaceA = {
      name: "workspace/[workspaceId]/index",
      params: { serverId: "server-1", workspaceId: "workspace-a" },
    };

    it("dispatches to the host stack itself", () => {
      const { navigationRef, dispatch } = createNavigationRef(focusedOn(workspaceA));
      registerWorkspaceRouteNavigationRef(navigationRef);

      navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace-b");

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith({
        type: "POP_TO",
        target: "host-stack",
        payload: {
          name: "workspace/[workspaceId]/index",
          params: { serverId: "server-1", workspaceId: "workspace-b" },
        },
      });
    });

    it.each([
      ["another host", "/h/server-2/workspace/workspace-b", workspaceA],
      ["an open intent", "/h/server-1/workspace/workspace-b?open=agent%3Aagent-1", workspaceA],
      ["another host screen", "/h/server-1/workspace/workspace-b", { name: "sessions" }],
    ])("keeps the root stack path for %s", (_case, route, leaf) => {
      const { navigationRef, dispatch } = createNavigationRef(focusedOn(leaf));
      registerWorkspaceRouteNavigationRef(navigationRef);

      navigateToHostWorkspaceRoute(route);

      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: "POP_TO", target: "root-stack" }),
      );
    });

    it("keeps the root stack path while a global screen covers the workspace", () => {
      const state = focusedOn(workspaceA);
      const rootStack = state.routes[0].state;
      rootStack.routes.push({ key: "settings", name: "settings/[section]" });
      rootStack.index = 2;
      const { navigationRef, dispatch } = createNavigationRef(state);
      registerWorkspaceRouteNavigationRef(navigationRef);

      navigateToHostWorkspaceRoute("/h/server-1/workspace/workspace-b");

      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ target: "root-stack" }));
    });
  });
});
