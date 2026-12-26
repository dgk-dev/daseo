// Daseo delta 187. An upload button without a file input behind it that the page would name (WEHAGO
// makes one in script and throws it away) still opens the browser's file chooser. Chromium can hand
// that chooser to us instead of showing it: the button is pressed, and the chooser is answered.

const CHOOSER_WAIT_MS = 3_000;

export type FileChoice = "chosen" | "no-chooser" | "single-file-only";

export async function chooseFilesThroughPage(input: {
  files: string[];
  press: () => Promise<boolean>;
  send: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
  subscribe: (listener: (method: string, params?: Record<string, unknown>) => void) => () => void;
  waitMs?: number;
}): Promise<FileChoice> {
  const { send } = input;
  let opened: (chooser: Record<string, unknown> | null) => void = () => {};
  const chooser = new Promise<Record<string, unknown> | null>((resolve) => {
    opened = resolve;
  });
  const unsubscribe = input.subscribe((method, params) => {
    if (method === "Page.fileChooserOpened") opened(params ?? {});
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await send("Page.enable");
    await send("Page.setInterceptFileChooserDialog", { enabled: true });
    if (!(await input.press())) return "no-chooser";
    timer = setTimeout(() => opened(null), input.waitMs ?? CHOOSER_WAIT_MS);
    const answer = await chooser;
    if (!answer || typeof answer.backendNodeId !== "number") return "no-chooser";
    if (answer.mode === "selectSingle" && input.files.length > 1) return "single-file-only";
    await send("DOM.setFileInputFiles", {
      backendNodeId: answer.backendNodeId,
      files: input.files,
    });
    return "chosen";
  } finally {
    clearTimeout(timer);
    unsubscribe();
    // A chooser the person opens later must show as always.
    await send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => undefined);
  }
}
