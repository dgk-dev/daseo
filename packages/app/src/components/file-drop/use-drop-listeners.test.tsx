/**
 * @vitest-environment jsdom
 */
import { act, render } from "@testing-library/react";
import React, { type Ref } from "react";
import type { SharedValue } from "react-native-reanimated";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setAttachmentStoreForTests } from "@/attachments/store";
import type { AttachmentStore } from "@/attachments/types";
import type { DroppedImages, FileDropSink } from "./types";
import { useDropListeners } from "./use-drop-listeners";

const shared = (value: boolean) => ({ value }) as SharedValue<boolean>;

function DropZone({ sink }: { sink: FileDropSink }) {
  const [state] = React.useState(() => ({
    isDragging: shared(false),
    suppressed: shared(false),
    hasSink: shared(true),
    getSink: () => sink,
  }));
  const ref = useDropListeners({ ...state, disabled: false });
  return <div data-testid="zone" ref={ref as Ref<HTMLDivElement>} />;
}

const batches: Promise<DroppedImages>[] = [];
const SINK: FileDropSink = { onImages: (batch) => void batches.push(batch) };

describe("useDropListeners", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
    const store: Partial<AttachmentStore> = {
      storageType: "web-indexeddb",
      save: async ({ fileName, mimeType }) => {
        if (fileName === "bad.png") throw new Error("disk full");
        const id = fileName ?? "";
        return {
          id,
          mimeType: mimeType ?? "",
          storageType: "web-indexeddb",
          storageKey: id,
          createdAt: 0,
        };
      },
    };
    __setAttachmentStoreForTests(store as AttachmentStore);
  });
  afterEach(() => {
    __setAttachmentStoreForTests(null);
    vi.unstubAllGlobals();
  });

  it("hands over the images at the drop and keeps the good ones when one fails", async () => {
    const view = render(<DropZone sink={SINK} />);
    await act(async () => {});
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(drop, {
      dataTransfer: {
        getData: () => "",
        files: ["1.png", "bad.png", "2.png"].map(
          (name) => new File(["x"], name, { type: "image/png" }),
        ),
      },
    });
    view.getByTestId("zone").dispatchEvent(drop);

    expect(batches).toHaveLength(1);
    const { images, error } = await batches[0];
    expect(images.map(({ id }) => id)).toEqual(["1.png", "2.png"]);
    expect(error?.errors).toEqual([new Error("disk full")]);
  });
});
