import { describe, expect, test } from "vitest";
import { chooseFilesThroughPage } from "./file-chooser.js";

function fakePage(chooser: Record<string, unknown> | null) {
  const sent: Array<[string, Record<string, unknown> | undefined]> = [];
  let listener: ((method: string, params?: Record<string, unknown>) => void) | null = null;
  return {
    sent,
    listening: () => listener !== null,
    input: {
      send: async (command: string, params?: Record<string, unknown>) => {
        sent.push([command, params]);
      },
      subscribe: (next: (method: string, params?: Record<string, unknown>) => void) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
      press: async () => {
        if (chooser) listener?.("Page.fileChooserOpened", chooser);
        return true;
      },
      waitMs: 20,
    },
  };
}

describe("chooseFilesThroughPage", () => {
  test("answers the chooser the press opened, and shows choosers again afterwards", async () => {
    const page = fakePage({ backendNodeId: 41, mode: "selectSingle" });
    await expect(chooseFilesThroughPage({ ...page.input, files: ["/w/a.xlsx"] })).resolves.toBe(
      "chosen",
    );
    expect(page.sent).toEqual([
      ["Page.enable", undefined],
      ["Page.setInterceptFileChooserDialog", { enabled: true }],
      ["DOM.setFileInputFiles", { backendNodeId: 41, files: ["/w/a.xlsx"] }],
      ["Page.setInterceptFileChooserDialog", { enabled: false }],
    ]);
    expect(page.listening()).toBe(false);
  });

  test("chooses nothing when no chooser opened or it takes one file", async () => {
    const none = fakePage(null);
    await expect(chooseFilesThroughPage({ ...none.input, files: ["/w/a"] })).resolves.toBe(
      "no-chooser",
    );
    const single = fakePage({ backendNodeId: 41, mode: "selectSingle" });
    await expect(
      chooseFilesThroughPage({ ...single.input, files: ["/w/a", "/w/b"] }),
    ).resolves.toBe("single-file-only");
    for (const page of [none, single]) {
      expect(page.sent.map(([command]) => command)).not.toContain("DOM.setFileInputFiles");
      expect(page.sent.at(-1)).toEqual(["Page.setInterceptFileChooserDialog", { enabled: false }]);
    }
  });
});
