import AsyncStorage from "@react-native-async-storage/async-storage";
import { BrowserAutomationBrowserIdSchema } from "@getpaseo/protocol/browser-automation/rpc-schemas";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import {
  applyBrowserPatch,
  BrowserIndexStateSchema,
  type BrowserIndexState,
  type BrowserRecord,
  type BrowserRecordPatch,
  type BrowserViewport,
  createBrowserRecord,
  normalizeBrowserIndexState,
  normalizeBrowserUrl,
  removeBrowserFromIndex,
  resolveBrowserAddressInput,
  sanitizeBrowsersForPersist,
  trimNonEmpty,
} from "./state";

export {
  createFixedBrowserViewport,
  DEFAULT_BROWSER_URL,
  RESPONSIVE_BROWSER_VIEWPORT,
  type BrowserRecord,
  type BrowserViewport,
} from "./state";

interface BrowserStoreState extends BrowserIndexState {
  createBrowser: (input?: { initialUrl?: string }) => string;
  adoptBrowser: (browserId: string, input?: { initialUrl?: string }) => void;
  updateBrowser: (browserId: string, patch: BrowserRecordPatch) => void;
  setBrowserViewport: (browserId: string, viewport: BrowserViewport) => void;
  removeBrowser: (browserId: string) => void;
}

function createBrowserId(): string {
  let browserId: string;
  if (typeof globalThis.crypto?.randomUUID === "function") {
    browserId = globalThis.crypto.randomUUID();
  } else {
    const randomSuffix = Math.random().toString(16).slice(2) || "0";
    browserId = `${Date.now()}-${randomSuffix}`;
  }
  return BrowserAutomationBrowserIdSchema.parse(browserId);
}

export const useBrowserStore = create<BrowserStoreState>()(
  persist(
    (set) => ({
      browsersById: {},
      createBrowser: (input) => {
        const browserId = createBrowserId();
        const record = createBrowserRecord({
          browserId,
          initialUrl: input?.initialUrl,
          now: Date.now(),
        });

        set((state) => ({
          browsersById: {
            ...state.browsersById,
            [browserId]: record,
          },
        }));

        return browserId;
      },
      adoptBrowser: (browserId, input) => {
        const normalizedBrowserId = trimNonEmpty(browserId);
        if (!normalizedBrowserId) {
          return;
        }
        set((state) => {
          if (state.browsersById[normalizedBrowserId]) {
            return state;
          }
          return {
            browsersById: {
              ...state.browsersById,
              [normalizedBrowserId]: createBrowserRecord({
                browserId: normalizedBrowserId,
                initialUrl: input?.initialUrl,
                now: Date.now(),
              }),
            },
          };
        });
      },
      updateBrowser: (browserId, patch) => {
        set((state) => applyBrowserPatch(state, browserId, patch));
      },
      setBrowserViewport: (browserId, viewport) => {
        set((state) => applyBrowserPatch(state, browserId, { viewport }));
      },
      removeBrowser: (browserId) => {
        set((state) => removeBrowserFromIndex(state, browserId));
      },
    }),
    {
      name: "workspace-browser-store",
      storage: createValidatedPersistStorage(AsyncStorage, BrowserIndexStateSchema),
      partialize: (state) => sanitizeBrowsersForPersist(state),
      merge: (persistedState, currentState) => ({
        ...currentState,
        ...normalizeBrowserIndexState(persistedState),
      }),
    },
  ),
);

export function getBrowserRecord(browserId: string): BrowserRecord | null {
  const normalizedBrowserId = trimNonEmpty(browserId);
  if (!normalizedBrowserId) {
    return null;
  }
  return useBrowserStore.getState().browsersById[normalizedBrowserId] ?? null;
}

/** `browserId` is given where the desktop host has already named the tab (delta 190). */
export function createWorkspaceBrowser(input?: { initialUrl?: string; browserId?: string }): {
  browserId: string;
  url: string;
} {
  const store = useBrowserStore.getState();
  if (input?.browserId) store.adoptBrowser(input.browserId, input);
  const browserId = input?.browserId ?? store.createBrowser(input);
  const record = getBrowserRecord(browserId);
  return {
    browserId,
    url: record?.url ?? normalizeBrowserUrl(input?.initialUrl),
  };
}

export function normalizeWorkspaceBrowserUrl(value: string | null | undefined): string {
  return normalizeBrowserUrl(value);
}

export function resolveWorkspaceBrowserAddressInput(value: string | null | undefined): string {
  return resolveBrowserAddressInput(value);
}

/** Register a browser record for a tab that already exists on the desktop host. */
export function adoptWorkspaceBrowser(browserId: string, input?: { initialUrl?: string }): void {
  useBrowserStore.getState().adoptBrowser(browserId, input);
}
