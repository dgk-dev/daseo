import { useEffect } from "react";
import { BrowserAutomationBrowserIdSchema } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { getDesktopHost, type DesktopBrowserNewTabRequestEvent } from "@/desktop/host";
import { collectAllTabs, type WorkspaceLayout } from "@/stores/workspace-layout-store";
import { getIsElectron } from "@/constants/platform";
import { useStableEvent } from "@/hooks/use-stable-event";

export type BrowserNewTabRequest = DesktopBrowserNewTabRequestEvent;

function isAllowedBrowserNewTabUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.href === "about:blank"
    );
  } catch {
    return false;
  }
}

export function readDesktopBrowserNewTabRequest(payload: unknown): BrowserNewTabRequest | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const candidate = payload as Partial<BrowserNewTabRequest>;
  if (typeof candidate.sourceBrowserId !== "string" || !candidate.sourceBrowserId.trim()) {
    return null;
  }
  if (typeof candidate.url !== "string" || !isAllowedBrowserNewTabUrl(candidate.url)) {
    return null;
  }
  return {
    sourceBrowserId: candidate.sourceBrowserId,
    url: candidate.url,
    ...(typeof candidate.workspaceId === "string" ? { workspaceId: candidate.workspaceId } : {}),
    ...(candidate.byAgent === true ? { byAgent: true } : {}),
    ...(BrowserAutomationBrowserIdSchema.safeParse(candidate.newBrowserId).success
      ? { newBrowserId: candidate.newBrowserId }
      : {}),
  };
}

function workspaceContainsBrowser(input: {
  workspaceLayout: WorkspaceLayout | null | undefined;
  browserId: string;
}): boolean {
  if (!input.workspaceLayout) {
    return false;
  }
  return collectAllTabs(input.workspaceLayout.root).some((tab) => {
    return tab.target.kind === "browser" && tab.target.browserId === input.browserId;
  });
}

export function resolveBrowserNewTabRequest(input: {
  payload: unknown;
  workspaceLayout: WorkspaceLayout | null | undefined;
}): BrowserNewTabRequest | null {
  const request = readDesktopBrowserNewTabRequest(input.payload);
  if (!request || request.byAgent) {
    return null;
  }
  if (
    !workspaceContainsBrowser({
      workspaceLayout: input.workspaceLayout,
      browserId: request.sourceBrowserId,
    })
  ) {
    return null;
  }
  return request;
}

type NewTabRequestScreen = (payload: unknown) => boolean;

const mountedScreens = new Set<NewTabRequestScreen>();

/**
 * Daseo delta 187: whether a workspace screen opens this request itself. Only mounted screens hear
 * requests, and before this one from any other workspace was dropped: the page said it opened a
 * window (WEHAGO's voucher window, 2026-12-10) that no tab list ever showed.
 */
export function isHandledByWorkspaceScreen(payload: unknown): boolean {
  return Array.from(mountedScreens).some((handles) => handles(payload));
}

export function registerNewTabRequestScreen(screen: NewTabRequestScreen): () => void {
  mountedScreens.add(screen);
  return () => {
    mountedScreens.delete(screen);
  };
}

export function useDesktopBrowserNewTabRequests(input: {
  enabled: boolean;
  workspaceLayout: WorkspaceLayout | null | undefined;
  openUrl: (url: string) => void;
}): void {
  const handleNewTabRequest = useStableEvent((payload: unknown) => {
    const request = resolveBrowserNewTabRequest({
      payload,
      workspaceLayout: input.workspaceLayout,
    });
    if (!request) {
      return;
    }
    input.openUrl(request.url);
  });
  const handlesRequest = useStableEvent(
    (payload: unknown) =>
      resolveBrowserNewTabRequest({ payload, workspaceLayout: input.workspaceLayout }) !== null,
  );

  useEffect(() => {
    if (!input.enabled || !getIsElectron()) return;
    return registerNewTabRequestScreen(handlesRequest);
  }, [handlesRequest, input.enabled]);

  useEffect(() => {
    if (!input.enabled || !getIsElectron()) {
      return;
    }
    const unsubscribe = getDesktopHost()?.events?.on?.(
      "browser-new-tab-request",
      handleNewTabRequest,
    );
    if (typeof unsubscribe === "function") {
      return unsubscribe;
    }
    return () => {
      void unsubscribe?.then((dispose) => dispose());
    };
  }, [handleNewTabRequest, input.enabled]);
}
