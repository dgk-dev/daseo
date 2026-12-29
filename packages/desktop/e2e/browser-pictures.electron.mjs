// Daseo delta 190: a picture shows the whole tab whatever the size of the app window, and taking one
// changes nothing on the person's screen; a page that never answers is loaded again without taking
// another page along; no chooser or picker of an agent's click opens.
import { setTimeout as delay } from "node:timers/promises";
import { connectMainProcess } from "./support/main-process.mjs";

const HTML = { "content-type": "text/html; charset=utf-8" };
const BLOCK = 50;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/** Every block's colour is worked out from its own place, so a wrong pixel gives itself away. */
const blockColour = (column, row) => {
  const bits = Math.imul(column * 7919 + row * 104729 + 13, 2654435761) >>> 13;
  return [bits & 1, (bits >> 1) & 1, (bits >> 2) & 1];
};

function mosaicPage(height) {
  return `<!doctype html><title>Mosaic</title><style>html,body{margin:0}body{height:${height}px;position:relative;overflow-x:hidden}canvas{position:absolute;left:0}::-webkit-scrollbar{display:none}</style><body><script>
const colour = ${blockColour};
for (let top = 0; top < ${height}; top += 2000) {
  const canvas = document.createElement('canvas');
  canvas.width = 2600; canvas.height = Math.min(2000, ${height} - top); canvas.style.top = top + 'px';
  const paint = canvas.getContext('2d');
  for (let row = 0; row * ${BLOCK} < canvas.height; row += 1) for (let column = 0; column < 52; column += 1) {
    paint.fillStyle = 'rgb(' + colour(column, top / ${BLOCK} + row).map((bit) => bit * 255) + ')';
    paint.fillRect(column * ${BLOCK}, row * ${BLOCK}, ${BLOCK}, ${BLOCK});
  }
  document.body.append(canvas);
}</script>`;
}

/**
 * The mosaic with something pinned to the window over it. `head` stands above the mosaic, `foot` at
 * the end of the page; the picture must have each once and every block of the mosaic besides.
 */
const PINNED = {
  // Fixed only once scrolled, and without a placeholder: the page below it moves up by its height.
  header: {
    head: 100,
    script: `addEventListener('scroll', () => setTimeout(() => head.classList.toggle('stuck', scrollY > 20), 40))`,
  },
  sticky: { head: 100, script: `head.classList.add('sticky')` },
  shadow: {
    head: 100,
    script: `const root = head.attachShadow({ mode: 'open' }); root.innerHTML = '<style>div{height:100px;background:rgb(128,128,128);width:100%}.stuck{position:fixed;top:0;left:0;z-index:9}</style><div></div>'; head.style.height = '100px'; addEventListener('scroll', () => root.querySelector('div').classList.toggle('stuck', scrollY > 20))`,
  },
  bar: {
    foot: 100,
    script: `document.body.style.height = '4100px'; addEventListener('scroll', () => { if (scrollY > 20) document.body.insertAdjacentHTML('beforeend', '<div id="bar"></div>') }, { once: true })`,
  },
};
const pinnedPage = (kind) =>
  mosaicPage(4000)
    .replace(
      "canvas{position:absolute",
      "#head{height:100px}#head,#bar{background:rgb(128,128,128);transition:all .3s}.stuck{position:fixed;top:0;left:0;right:0;z-index:9}.sticky{position:sticky;top:0;z-index:9}#bar{position:fixed;bottom:0;left:0;right:0;height:100px}#mosaic{position:relative;height:4000px}canvas{position:absolute",
    )
    .replace("position:relative;overflow-x", "overflow-x")
    .replace("height:4000px;", "")
    .replace(
      "<body>",
      `<body>${PINNED[kind].head ? '<div id="head"></div>' : ""}<div id="mosaic"></div>`,
    )
    .replace("document.body.append(canvas)", "document.getElementById('mosaic').append(canvas)")
    .replace(
      "</script>",
      `const head = document.getElementById('head');${PINNED[kind].script}</script>`,
    );

const PAGES = {
  "/pictures-stuck": `<!doctype html><title>Stuck</title><h1>Stuck page</h1><button onclick="while (true) {}">Hang</button>`,
  "/pictures-focus": `<!doctype html><title>Focus</title><textarea id="note" aria-label="Note"></textarea><div id="box" tabindex="0" role="button">box</div><script>window.keys = []; document.getElementById("box").addEventListener("keydown", (event) => window.keys.push(event.key));</script>`,
  // A popup with its opener lives in the opener's process.
  "/pictures-opener": `<!doctype html><title>Opener</title><h1>Opener page</h1><button onclick="window.child = window.open('/pictures-form', 'child', 'width=400,height=300')">Open child</button><button onclick="const end = performance.now() + 5000; while (performance.now() < end) {}">Busy</button><button onclick="while (true) {}">Hang</button>`,
  "/pictures-form": `<!doctype html><title>Form</title><h1>Form</h1><textarea id="text"></textarea>`,
  "/pictures-choosers": `<!doctype html><title>Choosers</title><input type="file" aria-label="Attachment"><input type="date" aria-label="Day"><a href="/pictures-form" target="_blank">New tab</a>`,
};

/** Answers this regression's pages; tells whether it did. */
export function answerPicturePage(requestUrl, _request, response) {
  const pinned = requestUrl.searchParams.get("pinned");
  const height = Number(requestUrl.searchParams.get("height"));
  const mosaic = pinned ? pinnedPage(pinned) : mosaicPage(height);
  const page = requestUrl.pathname === "/pictures-mosaic" ? mosaic : PAGES[requestUrl.pathname];
  if (!page) return false;
  response.writeHead(200, HTML);
  response.end(page);
  return true;
}

/** What is wrong with a picture of the mosaic, null for nothing. Runs in the test app's main process. */
function findPictureFault({ png, size, block, colour, head, foot }) {
  const image = process.mainModule.require("electron").nativeImage.createFromBuffer(png);
  const { width, height } = image.getSize();
  if (width !== size.width || height !== size.height) {
    return `${width}x${height} instead of ${size.width}x${size.height}`;
  }
  const pixels = image.toBitmap();
  for (let y = block / 2; y < height; y += block) {
    for (let x = block / 2; x < width; x += block) {
      const at = (y * width + x) * 4;
      if (y < head || y >= height - foot) {
        if (Math.abs(pixels[at] - 128) > 3) return `the pinned bar is not at ${x},${y}`;
        continue;
      }
      // A bitmap is in the order blue, green, red.
      const shown = [2, 1, 0].map((channel) => (pixels[at + channel] > 127 ? 1 : 0));
      const wanted = colour(Math.floor(x / block), Math.floor((y - head) / block));
      if (shown.join() !== wanted.join()) {
        return `it shows another part of the page at ${x},${y}`;
      }
    }
  }
  return null;
}

async function checkPicture(main, result, size, label, { head = 0, foot = 0 } = {}) {
  const image = result.content.find((part) => part.type === "image");
  assert(image, `${label}: no picture: ${JSON.stringify(result.content).slice(0, 400)}`);
  const fault = await main.evaluate(
    `(${findPictureFault})({ png: Buffer.from(${JSON.stringify(image.data)}, "base64"), size: ${JSON.stringify(size)}, block: ${BLOCK}, colour: ${blockColour}, head: ${head}, foot: ${foot} })`,
  );
  assert(fault === null, `${label}: ${fault}`);
}

/**
 * Compares picture after picture of the app window with the first one while `task` runs. What moves
 * by itself (a running agent's spinner) is learnt for two seconds before and does not count.
 */
async function watchAppWindow(main, task) {
  await main.evaluate(`(() => {
    const { BrowserWindow } = process.mainModule.require('electron');
    const [win] = BrowserWindow.getAllWindows();
    const watch = globalThis.__watch = { frames: 0, changed: 0, pixels: 0, learning: true, running: true };
    const take = async () => {
      const bitmap = (await win.webContents.capturePage()).toBitmap();
      return new Uint32Array(bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.length));
    };
    watch.done = (async () => {
      const first = await take();
      const moves = new Uint8Array(first.length);
      while (watch.running) {
        const learning = watch.learning;
        const frame = await take();
        let changed = 0;
        for (let index = 0; index < first.length; index += 1) {
          if (frame[index] === first[index] || moves[index]) continue;
          if (learning) moves[index] = 1;
          else changed += 1;
        }
        if (learning) continue;
        watch.frames += 1;
        watch.pixels = Math.max(watch.pixels, changed);
        if (changed > 0) watch.changed += 1;
      }
      watch.moving = moves.reduce((sum, value) => sum + value, 0);
    })();
    return true;
  })()`);
  await delay(2_000);
  await main.evaluate("(globalThis.__watch.learning = false, true)");
  await delay(300);
  await task();
  await delay(300);
  return JSON.parse(
    await main.evaluate(`(async () => {
      const watch = globalThis.__watch;
      watch.running = false;
      await watch.done;
      const { frames, changed, pixels, moving } = watch;
      return JSON.stringify({ frames, changed, pixels, moving });
    })()`),
  );
}

/** Something pinned to the window is in a full page once, covers none of it, and is left as it was. */
async function checkPinned({ main, call, url, picture }) {
  const { browserId } = await call("browser_new_tab", { url: url("/pictures-form") });
  const state = async () =>
    (
      await call("browser_evaluate", {
        browserId,
        function: `() => JSON.stringify([scrollY, ...Array.from(document.querySelectorAll('#head, #bar'), (element) => element.outerHTML).filter((html) => html !== '<div id="bar"></div>'), document.querySelectorAll('style').length])`,
      })
    ).resultJson;
  for (const [kind, { head = 0, foot = 0 }] of Object.entries(PINNED)) {
    await call("browser_navigate", { browserId, url: url(`/pictures-mosaic?pinned=${kind}`) });
    for (const [width, height] of [
      [1280, 1500],
      [390, 844],
    ]) {
      await call("browser_resize", { browserId, width, height });
      await call("browser_evaluate", {
        browserId,
        // The bar comes with the first scroll, which is to be the capture's own.
        function: `() => { scrollTo(0, ${kind === "bar" ? 0 : 700}); return new Promise((done) => setTimeout(() => done(true), 500)); }`,
      });
      const before = await state();
      await checkPicture(
        main,
        await picture({ browserId, fullPage: true }),
        { width, height: 4000 + head + foot },
        `pinned ${kind} ${width}x${height}`,
        { head, foot },
      );
      await delay(500);
      const after = await state();
      assert(after === before, `pinned ${kind}: the page is not as before: ${before} -> ${after}`);
    }
  }
  await call("browser_close_tab", { browserId });
  return Object.keys(PINNED);
}

async function findRef(call, browserId, name) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { matches } = await call("browser_find", { browserId, name });
    const ref = matches.find((match) => match.ref)?.ref;
    if (ref) return ref;
    assert(Date.now() < deadline, `Nothing named "${name}": ${JSON.stringify(matches)}`);
    await delay(100);
  }
}

/** Ends a page's process the way the memory saver discards a tab. */
async function discardPage(main, path) {
  const discarded = await main.evaluate(`(async () => {
    const { webContents } = process.mainModule.require('electron');
    const page = webContents.getAllWebContents().find((other) => other.getURL().endsWith(${JSON.stringify(path)}));
    if (!page) return false;
    const gone = new Promise((done) => page.once('render-process-gone', done));
    page.forcefullyCrashRenderer();
    await gone;
    return page.mainFrame.detached;
  })()`);
  assert(discarded === true, `The page ${path} was not discarded`);
}

/**
 * A discarded tab is open meanwhile, as nearly always in the app: Electron throws on its frames,
 * which kept every stuck page dead in 0.5.208.
 */
async function checkStuckPage({ main, client, call, text, url }) {
  const idle = await call("browser_new_tab", { url: url("/pictures-focus") });
  await call("browser_wait", { browserId: idle.browserId, load: "load" });
  await discardPage(main, "/pictures-focus");
  const kept = await call("browser_new_tab", { url: url("/pictures-form") });
  await call("browser_wait", { browserId: kept.browserId, selector: "#text" });
  await call("browser_evaluate", {
    browserId: kept.browserId,
    function: "() => { document.getElementById('text').value = 'unsaved'; return true; }",
  });
  const stuck = await call("browser_new_tab", { url: url("/pictures-stuck") });
  const { browserId } = stuck;
  await client.callTool({
    name: "browser_click",
    args: { browserId, ref: await findRef(call, browserId, "Hang") },
  });
  const reload = await text("browser_reload", { browserId });
  const sameProcess = reload.includes("Its process also runs");
  if (!sameProcess) {
    assert(reload.includes("its process was ended"), `Reload of a stuck page: ${reload}`);
    const snapshot = await text("browser_snapshot", { browserId });
    assert(snapshot.includes("Stuck page"), `The stuck page did not come back: ${snapshot}`);
  }
  const held = await call("browser_evaluate", {
    browserId: kept.browserId,
    function: "() => document.getElementById('text').value",
  });
  assert(held.resultJson === '"unsaved"', `The other tab lost its text: ${held.resultJson}`);
  await call("browser_close_tab", { browserId });
  await call("browser_close_tab", { browserId: kept.browserId });
  await call("browser_close_tab", { browserId: idle.browserId });
  return sameProcess ? "refused: shared process" : "restarted";
}

/** A page that shares its process: a busy one still reloads, a dead one fails, the other lives on. */
async function checkSharedProcess({ main, call, text, url }) {
  // While its opener's script runs, the popup cannot be asked: one process has one script thread.
  const childProcess = () =>
    main.evaluate(`(() => {
      const { webContents } = process.mainModule.require('electron');
      const child = webContents.getAllWebContents().find((page) => page.getURL().endsWith('/pictures-form'));
      return child && !child.isCrashed() ? child.getOSProcessId() : null;
    })()`);
  const { browserId } = await call("browser_new_tab", { url: url("/pictures-opener") });
  const click = async (name) =>
    text("browser_click", { browserId, ref: await findRef(call, browserId, name) });
  const child = /popup ([\w-]{36})/.exec(await click("Open child"))?.[1];
  assert(child, "The opener opened no popup");
  await call("browser_wait", { browserId: child, selector: "#text" });
  await call("browser_evaluate", {
    browserId: child,
    function: "() => { document.getElementById('text').value = 'typed'; return true; }",
  });
  await click("Busy");
  const busy = await text("browser_reload", { browserId });
  assert(busy.startsWith("Browser reload complete"), `Reload of a busy page: ${busy}`);
  const held = await call("browser_evaluate", {
    browserId: child,
    function: "() => document.getElementById('text').value",
  });
  assert(held.resultJson === '"typed"', `The popup lost its text: ${held.resultJson}`);
  const before = await childProcess();
  await click("Hang");
  const dead = await text("browser_reload", { browserId });
  assert(dead.includes(`Its process also runs tab ${child}`), `Reload of a dead page: ${dead}`);
  assert(before && (await childProcess()) === before, "The popup's process was ended");
  await call("browser_close_tab", { browserId });
  return { busy: "reloaded", dead: "refused" };
}

/** Text without a ref: the field that had the focus before must not get it. */
async function checkTextWithoutRef({ call, text, url }) {
  const { browserId } = await call("browser_new_tab", { url: url("/pictures-focus") });
  await text("browser_type", {
    browserId,
    ref: await findRef(call, browserId, "Note"),
    text: "one",
  });
  const run = async (source) =>
    JSON.parse((await call("browser_evaluate", { browserId, function: source })).resultJson);
  await run("() => { document.getElementById('box').focus(); return true; }");
  const keys = await text("browser_type", { browserId, text: "zz" });
  assert(keys.startsWith("Sent the text as key presses"), `Keys to a box: ${keys}`);
  for (const [tool, args] of [
    ["browser_type", { text: "한" }],
    ["browser_keypress", { key: "ㅁ" }],
  ]) {
    const refused = await text(tool, { browserId, ...args });
    assert(refused.includes("takes no text, and no key types"), `${tool}: ${refused}`);
  }
  const held = await run("() => [document.getElementById('note').value, window.keys.join('')]");
  assert(held[0] === "one" && held[1] === "zz", `After text without a ref: ${held}`);
  await call("browser_close_tab", { browserId });
}

async function checkChoosers({ call, text, url }) {
  const { browserId } = await call("browser_new_tab", { url: url("/pictures-choosers") });
  const refOf = (name) => findRef(call, browserId, name);
  const file = await text("browser_click", { browserId, ref: await refOf("Attachment") });
  assert(file.includes("use browser_upload") || file.includes("Use browser_upload"), file);
  const day = await text("browser_click", { browserId, ref: await refOf("Day") });
  assert(day.includes("date picker was kept closed"), day);
  const opened = await text("browser_click", { browserId, ref: await refOf("New tab") });
  const newTab = /opened new tab ([\w-]{36})/.exec(opened)?.[1];
  assert(newTab, `The click does not name the new tab: ${opened}`);
  const snapshot = await text("browser_snapshot", { browserId: newTab });
  assert(snapshot.includes('heading "Form"'), `The named tab is not the new page: ${snapshot}`);
  await call("browser_close_tab", { browserId: newTab });
  await call("browser_close_tab", { browserId });
}

export async function runPictureRegression(input) {
  const main = await connectMainProcess(input.inspectorPort);
  try {
    return await checkEverything({ ...input, main });
  } finally {
    main.close();
  }
}

async function checkEverything(input) {
  const { main, page, client, call, targetUrl, serverId, browserWorkspaceId } = input;
  const url = (path) => new URL(path, targetUrl).toString();
  const picture = (args) => client.callTool({ name: "browser_screenshot", args });
  const text = async (name, args) => (await client.callTool({ name, args })).content[0].text;
  const { browserId } = await call("browser_new_tab", { url: url("/pictures-mosaic?height=4000") });
  await call("browser_wait", { browserId, load: "load" });
  const report = { parked: [] };
  for (const [width, height] of [
    [1280, 800],
    [1280, 1500],
    [2560, 1440],
    [390, 844],
  ]) {
    await call("browser_resize", { browserId, width, height });
    await checkPicture(
      main,
      await picture({ browserId }),
      { width, height },
      `parked ${width}x${height}`,
    );
    await checkPicture(
      main,
      await picture({ browserId, fullPage: true }),
      { width, height: 4000 },
      `parked ${width}x${height} full page`,
    );
    report.parked.push(`${width}x${height}`);
  }

  // The same tab open in a pane: whole as well, and the app window stays as it is meanwhile.
  await call("browser_resize", { browserId, width: 2560, height: 1440 });
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${browserWorkspaceId}`).click();
  await page
    .getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`)
    .getByTestId(`workspace-tab-browser_${browserId}`)
    .first()
    .click();
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`[data-paseo-browser-surface="${id}"]`)
        ?.getAttribute("aria-hidden") === "false",
    browserId,
    { timeout: 10_000 },
  );
  await page.mouse.move(5, 5);
  await delay(1_000);
  report.open = await watchAppWindow(main, async () => {
    await checkPicture(
      main,
      await picture({ browserId }),
      { width: 2560, height: 1440 },
      "open 2560x1440",
    );
  });
  assert(
    report.open.frames > 5 && report.open.changed === 0,
    `A picture of the open tab changed the app window: ${JSON.stringify(report.open)}`,
  );
  await call("browser_close_tab", { browserId });

  const tall = await call("browser_new_tab", { url: url("/pictures-mosaic?height=30000") });
  await call("browser_wait", { browserId: tall.browserId, load: "load" });
  const cut = await picture({ browserId: tall.browserId, fullPage: true });
  await checkPicture(main, cut, { width: 1280, height: 26_214 }, "a page too tall for one picture");
  assert(
    cut.content[0].text.includes("The page is 30000 px tall, the picture shows the first 26214"),
    cut.content[0].text,
  );
  await call("browser_close_tab", { browserId: tall.browserId });

  report.pinned = await checkPinned({ main, call, url, picture });
  report.stuck = await checkStuckPage({ main, client, call, text, url });
  report.shared = await checkSharedProcess({ main, call, text, url });
  await checkChoosers({ call, text, url });
  await checkTextWithoutRef({ call, text, url });
  return report;
}
