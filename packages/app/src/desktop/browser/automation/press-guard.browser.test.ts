import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const webviews = new Map<string, HTMLElement>();
vi.mock("@/desktop/browser/resident-webviews", () => ({
  getResidentBrowserWebview: (id: string) => webviews.get(id) ?? null,
}));

import { beginPress, checkPress, endPress, watchPressGuardForTest } from "./press-guard";

function addWebview(id: string): HTMLElement {
  const webview = document.createElement("webview");
  webview.tabIndex = 0;
  document.body.append(webview);
  webviews.set(id, webview);
  return webview;
}

function addComposer(): HTMLTextAreaElement {
  const composer = document.createElement("textarea");
  document.body.append(composer);
  composer.value = "half a sentence";
  composer.focus();
  composer.setSelectionRange(2, 5);
  return composer;
}

const press = (browserId = "tab", token = "one") =>
  beginPress({ browserId, token, windowFocused: true });

describe("press guard", () => {
  let unwatch: () => void;
  beforeEach(() => {
    unwatch = watchPressGuardForTest();
  });
  afterEach(() => {
    unwatch();
    webviews.clear();
    document.body.innerHTML = "";
  });

  it("gives focus back with the selection, and the app sees no focus event", async () => {
    const composer = addComposer();
    const webview = addWebview("tab");
    const seen: string[] = [];
    for (const type of ["focus", "blur", "focusin", "focusout"]) {
      document.addEventListener(type, () => seen.push(type), true);
    }

    expect(press()).toEqual({ ok: true, ownPage: false });
    webview.focus();
    expect(document.activeElement).toBe(webview);
    const ended = endPress("one");
    expect(document.activeElement).toBe(composer);
    // Chromium reports the page's focus late, inside the last look.
    webview.focus();
    await expect(ended).resolves.toMatchObject({ restored: true });

    expect(document.activeElement).toBe(composer);
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([2, 5]);
    expect(seen).toEqual([]);
    composer.blur();
    expect(seen).toEqual(["blur", "focusout"]);
  });

  it("keeps the person's place across presses right behind each other", async () => {
    const composer = addComposer();
    const first = addWebview("a");
    const second = addWebview("b");
    press("a", "one");
    first.focus();
    void endPress("one");
    first.focus();
    press("b", "two");
    second.focus();
    await endPress("two");
    expect(document.activeElement).toBe(composer);
  });

  it("leaves a page the person is in alone", () => {
    const webview = addWebview("tab");
    webview.focus();
    expect(press()).toEqual({ ok: true, ownPage: true });
    expect(press("other")).toEqual({ ok: false, reason: "other-page" });
  });

  it("keeps the selection when nothing had focus", async () => {
    const text = document.createElement("p");
    text.textContent = "selected words";
    document.body.append(text);
    const webview = addWebview("tab");
    getSelection()?.selectAllChildren(text);
    press();
    webview.focus();
    await endPress("one");
    expect(document.activeElement).toBe(document.body);
    expect(getSelection()?.toString()).toBe("selected words");
  });

  it("refuses during a composition, also through an empty update, until it ends", () => {
    const composer = addComposer();
    addWebview("tab");
    composer.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composer.dispatchEvent(new CompositionEvent("compositionupdate", { bubbles: true, data: "" }));
    expect(checkPress("tab", true)).toEqual({ ok: false, reason: "composing" });
    composer.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    expect(checkPress("tab", true)).toEqual({ ok: true, ownPage: false });
  });

  it("does not wait forever for a composition whose field went away", () => {
    const composer = addComposer();
    composer.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    composer.remove();
    expect(checkPress("tab", true)).toMatchObject({ ok: true });
  });
});
