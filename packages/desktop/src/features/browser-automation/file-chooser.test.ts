import { JSDOM } from "jsdom";
import { describe, expect, test, vi } from "vitest";
import {
  armPickerGuardScript,
  chooseFilesThroughPage,
  FileChooserInterception,
  finishPickerGuardScript,
  withPickersClosed,
} from "./file-chooser.js";
import { DocumentReplacedError } from "./replaced-document.js";

function fakePage(chooser: Record<string, unknown> | null) {
  const sent: Array<[string, Record<string, unknown> | undefined]> = [];
  let listener: (method: string, params?: Record<string, unknown>) => void = () => {};
  const send = async (command: string, params?: Record<string, unknown>) => {
    sent.push([command, params]);
  };
  const interception = new FileChooserInterception({
    send,
    subscribe: (next) => {
      listener = next;
    },
    lingerMs: 5,
  });
  return {
    sent,
    interception,
    input: {
      send,
      interception,
      press: async () => {
        if (chooser) listener("Page.fileChooserOpened", chooser);
        return true;
      },
      waitMs: 20,
    },
  };
}

describe("withPickersClosed", () => {
  // The guard's own script is lost with the old page, and swallowed; what comes next must notice.
  function tabThatMoves() {
    let documents = 0;
    return {
      tab: {
        holdFileChoosers: async () => ({ opened: () => false, release: () => {} }),
        getURL: () => "https://a.test/next",
        documentNumber: () => documents,
      },
      page: {
        executeJavaScript: async () => {
          documents = 1;
          throw new DocumentReplacedError("https://a.test/next");
        },
      },
    };
  }

  test("an input is not sent to a page that came while the guard went up (delta 191)", async () => {
    const { tab, page } = tabThatMoves();
    const press = vi.fn(async () => true);
    await expect(withPickersClosed(tab, page, press)).rejects.toThrow(DocumentReplacedError);
    expect(press).not.toHaveBeenCalled();
  });

  test("page code still runs in the page that is there", async () => {
    const { tab, page } = tabThatMoves();
    const code = vi.fn(async () => 1);
    await expect(
      withPickersClosed(tab, page, code, { personMayOpen: true }),
    ).resolves.toMatchObject({ value: 1 });
  });
});

describe("chooseFilesThroughPage", () => {
  test("answers the chooser the press opened, and shows choosers again afterwards", async () => {
    const page = fakePage({ backendNodeId: 41, mode: "selectSingle" });
    await expect(chooseFilesThroughPage({ ...page.input, files: ["/w/a.xlsx"] })).resolves.toBe(
      "chosen",
    );
    await vi.waitFor(() => expect(page.sent).toHaveLength(4));
    expect(page.sent).toEqual([
      ["Page.enable", undefined],
      ["Page.setInterceptFileChooserDialog", { enabled: true }],
      ["DOM.setFileInputFiles", { backendNodeId: 41, files: ["/w/a.xlsx"] }],
      ["Page.setInterceptFileChooserDialog", { enabled: false }],
    ]);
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
      await vi.waitFor(() =>
        expect(page.sent.at(-1)).toEqual([
          "Page.setInterceptFileChooserDialog",
          { enabled: false },
        ]),
      );
    }
  });

  test("a second command right behind the first keeps the interception, with no gap", async () => {
    const page = fakePage(null);
    const first = await page.interception.hold();
    first.release();
    const second = await page.interception.hold();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(page.sent.filter(([command]) => command.startsWith("Page.setIntercept"))).toHaveLength(
      1,
    );
    second.release();
  });
});

describe("the page's picker guard (delta 190)", () => {
  const html = `<input id=file type=file><label id=label for=file>Attach</label>
    <input id=date type=date><input id=text list=names><datalist id=names></datalist>`;

  function openPage() {
    const { window } = new JSDOM(html, { runScripts: "outside-only", url: "https://a.test/" });
    const opened: string[] = [];
    window.document.addEventListener("click", (event) => {
      const target = event.target as HTMLInputElement;
      if (target.nodeName === "INPUT" && !event.defaultPrevented) opened.push(target.type);
    });
    const proto = window.HTMLInputElement.prototype as { showPicker?: () => void };
    proto.showPicker = function (this: HTMLInputElement) {
      opened.push(`${this.type} by script`);
    };
    return { window, opened, run: (code: string) => window.eval(code) as unknown };
  }

  test.each([
    ["a click on the file input", "file.click()", "file"],
    ["a click on its label", "label.click()", "file"],
    [
      "an input made in script",
      "Object.assign(document.createElement('input'), { type: 'file' }).click()",
      "file",
    ],
    ["a click on a date field", "date.click()", "date"],
    ["showPicker", "date.showPicker()", "date"],
  ])("%s opens nothing and is reported", (_label, code, type) => {
    const { opened, run } = openPage();
    run(armPickerGuardScript());
    run(code);
    expect(opened).toEqual([]);
    expect(run(finishPickerGuardScript(0))).toMatchObject({ type });
  });

  test("while page code runs, only what the person opens is let through", () => {
    const { opened, run } = openPage();
    run(armPickerGuardScript({ personMayOpen: true }));
    run("file.click(); date.showPicker()");
    expect(opened).toEqual([]);
    // Real input during page code can only be the person's.
    run(`window[Symbol.for('paseo.browser-automation.pickers')].personAt = performance.now()`);
    run("file.click(); date.showPicker()");
    expect(opened).toEqual(["file", "date by script"]);
    expect(run(finishPickerGuardScript(0))).toMatchObject({ kind: "file" });
  });

  test("the agent's own click right before page code does not count as the person's", () => {
    const { opened, run } = openPage();
    run(armPickerGuardScript());
    run(`window[Symbol.for('paseo.browser-automation.pickers')].personAt = performance.now()`);
    run(finishPickerGuardScript());
    run(armPickerGuardScript({ personMayOpen: true }));
    run("file.click()");
    expect(opened).toEqual([]);
    run(finishPickerGuardScript(0));
  });

  test("typing right behind page code still keeps a suggestion list closed", () => {
    const { run } = openPage();
    run("document.body.insertAdjacentHTML('beforeend', '<input id=hint list=hints>')");
    const list = () =>
      run("document.getElementById('hint').attributes.getNamedItem('list')?.value ?? null");
    run(armPickerGuardScript({ personMayOpen: true }));
    expect(list()).toBe("hints");
    // The guard of the page code lingers when the next command arms its own.
    run(finishPickerGuardScript());
    run(armPickerGuardScript());
    expect(list()).toBeNull();
    run(finishPickerGuardScript(0));
    expect(list()).toBe("hints");
  });

  test("a list comes back once its field is left, and the page sees it all along", () => {
    vi.useFakeTimers();
    try {
      const { run, window } = openPage();
      const kept = () =>
        run("document.getElementById('text').attributes.getNamedItem('list') !== null");
      const seen = () =>
        run(
          "[text.list?.id, text.getAttribute('list'), text.hasAttribute('list')].join()".replaceAll(
            "text.",
            "document.getElementById('text').",
          ),
        );
      run("document.getElementById('text').focus()");
      for (const _command of [1, 2]) {
        run(armPickerGuardScript());
        expect([kept(), seen()]).toEqual([false, "names,names,true"]);
        // Still focused: its window would open the moment the list is back.
        run(finishPickerGuardScript(0));
        expect([kept(), seen()]).toEqual([false, "names,names,true"]);
      }
      Object.assign(window, { setTimeout: (act: () => void) => setTimeout(act, 0) });
      run("document.getElementById('text').blur()");
      vi.runAllTimers();
      expect([kept(), seen()]).toEqual([true, "names,names,true"]);
      expect(run("Object.hasOwn(document.getElementById('text'), 'getAttribute')")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an event sent to an input outside the page is kept closed too", () => {
    const { run } = openPage();
    run(armPickerGuardScript({ personMayOpen: true }));
    const opened = run(
      "(() => { const made = document.createElement('input'); made.type = 'file'; return made.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); })()",
    );
    expect(opened).toBe(false);
    expect(run(finishPickerGuardScript(0))).toMatchObject({ kind: "file" });
  });

  test("a person's chooser opens as always once the guard is over", () => {
    const { opened, run, window } = openPage();
    run(armPickerGuardScript());
    expect(window.document.getElementById("text")?.attributes.getNamedItem("list")).toBeNull();
    expect(run(finishPickerGuardScript(0))).toBeNull();
    run("file.click(); date.showPicker()");
    expect(opened).toEqual(["file", "date by script"]);
    expect(window.document.getElementById("text")?.getAttribute("list")).toBe("names");
  });
});
