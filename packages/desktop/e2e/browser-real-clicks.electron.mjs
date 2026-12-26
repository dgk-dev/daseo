// Daseo delta 187: an agent's clicks are real mouse input in every tab, and the person at the
// composer notices nothing. Each check names the exact outcome. The part with real macOS keys needs
// the app in front, so it runs only with PASEO_DESKTOP_BROWSER_REAL_KEYS=1.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocket } from "ws";

const run = promisify(execFile);
const supportDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "support");
const HTML = { "content-type": "text/html; charset=utf-8" };
const KEYPAD_DIGITS = "2110457";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, label) {
  const [left, right] = [JSON.stringify(actual), JSON.stringify(expected)];
  assert(left === right, `${label}: expected ${right}, got ${left}`);
}

const FRAME_PAGE = `<!doctype html><title>Map</title><style>body{margin:0}</style>
<canvas id="map" role="button" aria-label="Map" tabindex="0" width="200" height="100" style="position:absolute;left:20px;top:10px"></canvas>
<div style="position:absolute;left:20px;top:140px;width:300px;height:30px;background:#ddd">
  <div id="handle" role="slider" aria-label="Zoom" aria-valuenow="0" tabindex="0" style="position:absolute;left:0;width:30px;height:30px;background:#333"></div>
  <div id="mark" role="button" aria-label="Zoom 200" tabindex="0" style="position:absolute;left:200px;width:30px;height:30px;background:#999;opacity:.5"></div>
</div>
<script>
  window.map = []; window.slider = { left: 0, moves: 0, trusted: true };
  document.getElementById('map').addEventListener('click', (e) => map.push([e.offsetX, e.offsetY, e.isTrusted]));
  const handle = document.getElementById('handle'); let start = null;
  handle.addEventListener('mousedown', (e) => { if (!e.isTrusted) return; start = e.clientX - slider.left; e.preventDefault(); });
  addEventListener('mousemove', (e) => { if (start === null) return; slider.moves += 1; slider.left = e.clientX - start; handle.style.left = slider.left + 'px'; });
  addEventListener('mouseup', () => { start = null; });
</script>`;

function mainPage(port) {
  return `<!doctype html><title>Real clicks</title>
<button id="plain">Plain</button>
<button id="hold" onmousedown="document.getElementById('menu').hidden=false" onblur="document.getElementById('menu').hidden=true">Open menu</button>
<ul id="menu" role="menu" hidden><li role="menuitem">First entry</li></ul>
<label>Booking date <input id="date" value="" autocomplete="off"></label>
<div id="upload" role="button" tabindex="0">Attach a document</div>
<button id="popup">Voucher window</button> <button id="popup-named">Voucher list</button> <button id="popup-blank">Voucher print</button>
<select id="country" aria-label="Country"><option>KR</option><option>JP</option></select>
<div style="position:relative;width:200px;height:40px"><button id="covered" style="position:absolute;inset:0">Covered</button><div id="cover" style="position:absolute;inset:0;background:#fff">Notice banner</div></div>
<button id="through" style="pointer-events:none">Passes through</button>
<div id="pin" role="button" tabindex="0" aria-label="Back digits" style="width:200px;height:30px;border:1px solid"></div>
<div id="pad" hidden style="width:260px"></div>
<iframe id="frame" src="http://localhost:${port}/real-clicks-frame" style="width:400px;height:200px;border:5px solid;margin-left:30px"></iframe>
<script>
  window.clicks = []; window.focusLog = [];
  addEventListener('click', (e) => clicks.push([e.target.id, e.isTrusted]), true);
  addEventListener('blur', () => focusLog.push('blur'));
  let date = '';
  const dateBox = document.getElementById('date');
  const shown = () => [date.slice(0, 4), date.slice(4, 6), date.slice(6, 8)].filter(Boolean).join('-');
  dateBox.addEventListener('keydown', (e) => { if (!e.isTrusted) return; if (/^\\d$/.test(e.key) && date.length < 8) date += e.key; if (e.key !== 'Tab') e.preventDefault(); dateBox.value = shown(); });
  dateBox.addEventListener('input', () => { dateBox.value = shown(); });
  window.uploaded = [];
  document.getElementById('upload').addEventListener('click', () => { const input = document.createElement('input'); input.type = 'file'; input.onchange = async () => { for (const file of input.files) uploaded.push([file.name, await file.text()]); }; input.click(); });
  document.getElementById('popup').onclick = () => { const w = window.open('', 'voucher', 'width=600,height=400'); window.popupOpened = Boolean(w); w.document.write('<title>Voucher entry</title><button>Save voucher</button>'); w.document.close(); };
  document.getElementById('popup-named').onclick = () => { window.open('/real-clicks-popup?list', 'voucherList'); };
  document.getElementById('popup-blank').onclick = () => { window.open('/real-clicks-popup?print', '_blank'); };
  window.entered = ''; window.ignored = 0;
  const pad = document.getElementById('pad'), pin = document.getElementById('pin');
  const draw = () => { pad.replaceChildren(...'0123456789'.split('').sort(() => Math.random() - .5).map((digit) => { const key = document.createElement('div'); key.className = 'transkey_key'; key.style.cssText = 'display:inline-block;width:40px;height:40px'; const image = document.createElement('img'); image.alt = digit; image.width = 36; image.height = 36; image.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; key.append(image);
    key.addEventListener('click', (e) => { if (!e.isTrusted) { ignored += 1; return; } entered += digit; pin.append(document.createElement('i')); if (entered.length === 7) pad.hidden = true; else draw(); }); return key; })); };
  pin.addEventListener('click', (e) => { if (e.isTrusted) { pad.hidden = false; draw(); } });
</script>`;
}

/** Answers this regression's pages; tells whether it did. */
export function answerRealClickPage(requestUrl, request, response) {
  const port = request.socket.localPort;
  const pages = {
    "/real-clicks": () => mainPage(port),
    "/real-clicks-frame": () => FRAME_PAGE,
    "/real-clicks-popup": () =>
      `<!doctype html><title>Voucher ${requestUrl.search.slice(1)}</title><button>Close voucher</button>`,
  };
  const page = pages[requestUrl.pathname];
  if (!page) return false;
  response.writeHead(200, HTML);
  response.end(page());
  return true;
}

async function evaluate(call, browserId, fn, ref) {
  const result = await call("browser_evaluate", {
    browserId,
    function: fn,
    ...(ref ? { ref } : {}),
  });
  return JSON.parse(result.resultJson);
}

async function refOf(call, browserId, role, name) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const found = await call("browser_find", { browserId, role, name, exact: true });
    const ref = found.matches[0]?.ref;
    if (ref) return ref;
    assert(Date.now() < deadline, `No ${role} "${name}": ${JSON.stringify(found)}`);
    await delay(100);
  }
}

/** Watches the composer from outside the app: what focus events and compositions reached it. */
async function watchComposer(page, composer) {
  await composer.evaluate((element) => {
    globalThis.__composerSaw = { focus: 0, blur: 0, compositions: 0, ended: 0 };
    const saw = globalThis.__composerSaw;
    if (element.dataset.watched) return;
    element.dataset.watched = "1";
    // On the document: behind the guard's window listener, where the app itself listens.
    for (const type of ["focus", "blur"]) {
      document.addEventListener(type, () => (globalThis.__composerSaw[type] += 1), true);
    }
    element.addEventListener(
      "compositionstart",
      () => (globalThis.__composerSaw.compositions += 1),
    );
    element.addEventListener("compositionend", () => (globalThis.__composerSaw.ended += 1));
    return saw;
  });
  return () => page.evaluate(() => globalThis.__composerSaw);
}

const composerState = (composer) =>
  composer.evaluate((element) => ({
    focused: document.activeElement === element,
    value: element.value,
    selection: [element.selectionStart, element.selectionEnd],
  }));

/** Every R7 fixture and each click route, in a tab the person is not in. */
async function checkFixtures({ call, client, browserId, composer, label, workspaceDir }) {
  const click = async (role, name) =>
    call("browser_click", { browserId, ref: await refOf(call, browserId, role, name) });
  const page = (fn, ref) => evaluate(call, browserId, fn, ref);
  const before = await composerState(composer);

  await page("() => { clicks.length = 0; focusLog.length = 0; return true; }");
  await click("button", "Plain");
  assertEqual(await page("() => clicks"), [["plain", true]], `${label}: plain click`);
  await call("browser_click", {
    browserId,
    ref: await refOf(call, browserId, "button", "Plain"),
    doubleClick: true,
  });
  assertEqual((await page("() => clicks")).length, 3, `${label}: double click`);

  await click("button", "Open menu");
  await delay(200);
  assertEqual(
    await page("() => ({ closed: document.getElementById('menu').hidden, focusLog })"),
    { closed: false, focusLog: [] },
    `${label}: a menu the click opened stays open`,
  );

  const dateRef = await refOf(call, browserId, "textbox", "Booking date");
  await call("browser_type", { browserId, ref: dateRef, text: "2026-12-31" });
  assertEqual(
    await page("() => document.getElementById('date').value"),
    "2026-12-31",
    `${label}: date box that takes only key presses`,
  );

  fs.writeFileSync(path.join(workspaceDir, "voucher.csv"), "a,b\n1,2\n");
  await call("browser_upload", {
    browserId,
    ref: await refOf(call, browserId, "button", "Attach a document"),
    filePaths: ["voucher.csv"],
  });
  await delay(200);
  assertEqual(
    await page("() => uploaded"),
    [["voucher.csv", "a,b\n1,2\n"]],
    `${label}: styled upload box`,
  );

  const listTitles = async () => (await call("browser_list_tabs")).tabs.map((tab) => tab.title);
  for (const [button, title] of [
    ["Voucher window", "Voucher entry"],
    ["Voucher list", "Voucher list"],
    ["Voucher print", "Voucher print"],
  ]) {
    const opened = await click("button", button);
    const deadline = Date.now() + 5_000;
    while (!(await listTitles()).includes(title)) {
      assert(
        Date.now() < deadline,
        `${label}: "${button}" is missing from the tab list: ${JSON.stringify([opened, (await call("browser_list_tabs")).tabs])}`,
      );
      await delay(100);
    }
    const tab = (await call("browser_list_tabs")).tabs.find((entry) => entry.title === title);
    await call("browser_close_tab", { browserId: tab.browserId });
  }

  const select = await click("combobox", "Country");
  assert(
    /page-made click because a real click would open the list/.test(select.effect),
    `${label}: select: ${JSON.stringify(select)}`,
  );
  await page("() => { clicks.length = 0; return true; }");
  await click("button", "Passes through");
  assertEqual(
    await page("() => clicks"),
    [["through", false]],
    `${label}: clipped keeps its route`,
  );
  const covered = await client.callTool({
    name: "browser_click",
    args: { browserId, ref: await refOf(call, browserId, "button", "Covered") },
  });
  assert(
    covered.structuredContent.ok === false &&
      covered.structuredContent.error.message.includes('covered by <div#cover "Notice banner">'),
    `${label}: covered element: ${JSON.stringify(covered.structuredContent)}`,
  );
  assertEqual(await page("() => clicks.length"), 1, `${label}: nothing pressed on the cover`);

  await click("button", "Back digits");
  for (const digit of KEYPAD_DIGITS) {
    await page(
      `() => { for (const image of document.querySelectorAll('#pad img')) { const on = image.alt === '${digit}'; image.parentElement.setAttribute('role', on ? 'button' : 'none'); image.parentElement.setAttribute('aria-label', on ? 'next key' : ''); } return true; }`,
    );
    await click("button", "next key");
  }
  assertEqual(
    await page("() => ({ entered, ignored, closed: document.getElementById('pad').hidden })"),
    { entered: KEYPAD_DIGITS, ignored: 0, closed: true },
    `${label}: keypad that ignores untrusted events`,
  );

  const mapRef = await refOf(call, browserId, "button", "Map");
  await call("browser_click", { browserId, ref: mapRef });
  assertEqual(
    await page("() => map", mapRef),
    [[100, 50, true]],
    `${label}: map in a cross-origin frame`,
  );
  const slid = await call("browser_drag", {
    browserId,
    sourceRef: await refOf(call, browserId, "slider", "Zoom"),
    targetRef: await refOf(call, browserId, "button", "Zoom 200"),
  });
  assertEqual(
    await page("() => [slider.left, slider.moves]", mapRef),
    [200, 2],
    `${label}: slider in a cross-origin frame ${JSON.stringify(slid)}`,
  );

  assertEqual(await composerState(composer), before, `${label}: the composer did not change`);
}

/** A list the composer has open stays open through an agent's click, with its text and caret. */
async function checkPopover({ page, call, browserId, composer, label }) {
  await composer.fill("");
  await composer.pressSequentially("/");
  const popover = page.getByTestId("composer-autocomplete-popover").filter({ visible: true });
  await popover.waitFor({ state: "visible", timeout: 10_000 });
  await delay(1_100);
  await evaluate(call, browserId, "() => { clicks.length = 0; return true; }");
  const before = await composerState(composer);
  await call("browser_click", { browserId, ref: await refOf(call, browserId, "button", "Plain") });
  await delay(300);
  assertEqual(
    await evaluate(call, browserId, "() => clicks"),
    [["plain", true]],
    `${label}: a real click while the composer's list is open`,
  );
  assertEqual(await popover.count(), 1, `${label}: the composer's list stays open`);
  assertEqual(await composerState(composer), before, `${label}: the composer behind its list`);
}

async function mainProcess(inspectorPort) {
  const [target] = await (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`)).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  let id = 0;
  return {
    evaluate: (expression) =>
      new Promise((resolve, reject) => {
        id += 1;
        const wanted = id;
        const onMessage = (data) => {
          const message = JSON.parse(String(data));
          if (message.id !== wanted) return;
          socket.off("message", onMessage);
          if (message.result?.exceptionDetails) {
            reject(new Error(JSON.stringify(message.result.exceptionDetails)));
          } else resolve(message.result?.result?.value);
        };
        socket.on("message", onMessage);
        socket.send(
          JSON.stringify({
            id: wanted,
            method: "Runtime.evaluate",
            params: {
              expression,
              returnByValue: true,
              awaitPromise: true,
              includeCommandLineAPI: true,
            },
          }),
        );
      }),
    close: () => socket.close(),
  };
}

/** Key names on a US keyboard and the text a 2-Set Korean source makes of them. */
const LATIN = { keys: "real keys stay here ", text: "real keys stay here " };
const HANGUL = { keys: "gksrmfdlqfur ", text: "한글입력 " };

async function typeWhileClicking({
  call,
  browserId,
  composer,
  keys,
  pid,
  script,
  clicks,
  label,
  sawOf,
}) {
  await composer.click();
  await composer.fill("");
  // The input method starts up on its first syllable; the check begins after it.
  await run(keys, [String(pid), "40", script.keys]);
  await delay(1_200);
  await composer.fill("");
  await composer.click();
  await delay(1_200);
  await evaluate(call, browserId, "() => { clicks.length = 0; return true; }");
  const ref = await refOf(call, browserId, "button", "Plain");
  const sawBefore = await sawOf();
  const counts = { real: 0, pageMade: 0 };
  let typed = 0;
  const work = { clicking: true };
  const typing = (async () => {
    while (work.clicking) {
      await run(keys, [String(pid), "15", script.keys.repeat(2)]);
      typed += 2;
      // Long enough for some clicks to be real, short enough that many meet typing.
      await delay(typed % 4 === 0 ? 2_500 : 600);
    }
  })();
  for (let index = 0; index < clicks; index += 1) {
    const result = await call("browser_click", { browserId, ref });
    counts[/page-made click because the owner/.test(result.effect ?? "") ? "pageMade" : "real"] +=
      1;
  }
  work.clicking = false;
  await typing;
  await delay(500);
  const seen = await evaluate(call, browserId, "() => clicks.map(([, trusted]) => trusted)");
  assertEqual(seen.length, clicks, `${label}: every click arrived once`);
  assertEqual(
    seen.filter(Boolean).length,
    counts.real,
    `${label}: the result tells real clicks from page-made ones`,
  );
  const state = await composerState(composer);
  assertEqual(state.value, script.text.repeat(typed), `${label}: composer text`);
  const saw = await sawOf();
  assertEqual(
    [saw.blur - sawBefore.blur, saw.focus - sawBefore.focus],
    [0, 0],
    `${label}: focus events the app saw`,
  );
  return { ...counts, keys: script.keys.length * typed, lostOrDoubled: 0 };
}

async function checkRealKeys({
  page,
  call,
  browserId,
  composer,
  inspectorPort,
  artifactDir,
  label,
  clicks,
}) {
  const keys = path.join(artifactDir, "mac-keys");
  if (!fs.existsSync(keys)) {
    execFileSync("swiftc", ["-O", path.join(supportDir, "mac-keys.swift"), "-o", keys]);
  }
  const { stdout: sourceBefore } = await run(keys, ["source"]);
  const app = await mainProcess(inspectorPort);
  try {
    const pid = await app.evaluate("process.pid");
    const front = () =>
      app.evaluate(
        "(() => { const { app, BrowserWindow } = process.mainModule.require('electron'); const [win] = BrowserWindow.getAllWindows(); if (!win.isFocused()) { win.show(); app.focus({ steal: true }); win.focus(); } return win.isFocused(); })()",
      );
    const switchSource = async (id) => {
      await run(keys, ["source", id]);
      // An app in front takes over another process's choice when it comes to the front again.
      await app.evaluate("process.mainModule.require('electron').app.hide()");
      await delay(400);
      await front();
      await delay(600);
      assert(await front(), "The test app is not in front");
    };
    const sawOf = await watchComposer(page, composer);
    const shared = { call, browserId, composer, keys, pid, sawOf };
    const report = {};
    await switchSource("com.apple.keylayout.ABC");
    report.latin = await typeWhileClicking({
      ...shared,
      script: LATIN,
      clicks,
      label: `${label} Latin`,
    });
    await switchSource("com.apple.inputmethod.Korean.2SetKorean");
    report.hangul = await typeWhileClicking({
      ...shared,
      script: HANGUL,
      clicks,
      label: `${label} Hangul`,
    });

    // A syllable left open: no press may end it, however long the person pauses.
    await composer.fill("");
    await composer.click();
    await delay(1_200);
    const before = await sawOf();
    await run(keys, [String(pid), "30", "gksrm"]);
    const ref = await refOf(call, browserId, "button", "Plain");
    for (let index = 0; index < 3; index += 1) {
      const result = await call("browser_click", { browserId, ref });
      assert(
        /page-made click because the owner was typing/.test(result.effect),
        `${label}: a click during a composition was real: ${JSON.stringify(result)}`,
      );
    }
    const during = await sawOf();
    assertEqual(
      [during.compositions - during.ended, during.blur - before.blur],
      [1, 0],
      `${label}: the composition is still open`,
    );
    await run(keys, [String(pid), "30", "f "]);
    await delay(300);
    assertEqual(
      (await composerState(composer)).value,
      "한글 ",
      `${label}: the open syllable was kept`,
    );
    await composer.fill("");
    return report;
  } finally {
    app.close();
    await run(keys, ["source", sourceBefore.trim()]);
  }
}

export async function runRealClickRegression(input) {
  const { page, client, call, serverId, targetUrl, workspaceDir, typingAgent } = input;
  const { browserWorkspaceId, callerAgentId } = input;
  const url = new URL("/real-clicks", targetUrl).toString();
  const workspaceRow = (id) => page.getByTestId(`sidebar-workspace-row-${serverId}:${id}`);
  const deck = (id) => page.getByTestId(`workspace-deck-entry-${serverId}:${id}`);
  const composerIn = (id) =>
    deck(id).getByRole("textbox", { name: "Message agent..." }).filter({ visible: true }).first();
  const report = {};
  const withKeys = process.env.PASEO_DESKTOP_BROWSER_REAL_KEYS === "1";
  const clicks = Number(process.env.PASEO_DESKTOP_BROWSER_REAL_CLICKS ?? 200);

  const check = async (label, browserId, composer) => {
    await composer.click();
    await composer.fill("half a sentence");
    await composer.evaluate((element) => element.setSelectionRange(2, 6));
    // Playwright's keys count as the person's; the first real click waits for them to be old.
    await delay(1_100);
    await checkFixtures({ call, client, browserId, composer, label, workspaceDir });
    await checkPopover({ page, call, browserId, composer, label });
    report[label] = { fixtures: "passed" };
    if (withKeys) {
      report[label].keys = await checkRealKeys({ ...input, browserId, composer, label, clicks });
    }
    await composer.fill("");
  };

  const parked = await call("browser_new_tab", { url });
  await workspaceRow(typingAgent.workspaceId).click();
  await deck(typingAgent.workspaceId)
    .getByTestId(`workspace-tab-agent_${typingAgent.agentId}`)
    .click();
  await check("parked", parked.browserId, composerIn(typingAgent.workspaceId));
  await call("browser_close_tab", { browserId: parked.browserId });

  await workspaceRow(browserWorkspaceId).click();
  const split = await call("browser_new_tab", { url });
  const browserDeck = deck(browserWorkspaceId);
  await browserDeck.getByTestId("workspace-tabs-split-right").first().click();
  await browserDeck.getByTestId(`workspace-tab-browser_${split.browserId}`).first().click();
  await page.keyboard.press("Meta+Shift+Alt+ArrowRight");
  await browserDeck.getByTestId(`workspace-tab-agent_${callerAgentId}`).first().click();
  await page.waitForFunction(
    (id) =>
      document.querySelector(`[data-paseo-browser-surface="${id}"]`)?.style.pointerEvents ===
      "auto",
    split.browserId,
    { timeout: 10_000 },
  );
  await check("split", split.browserId, composerIn(browserWorkspaceId));
  await call("browser_close_tab", { browserId: split.browserId });
  return report;
}
