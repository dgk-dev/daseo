#!/usr/bin/env node

import { spawn } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { experimental_createMCPClient } from "ai";
import { WebSocket } from "ws";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { chromium } from "playwright";
import { runAppearanceFontSizeRegression } from "./appearance-font-size.electron.mjs";
import { answerPicturePage, runPictureRegression } from "./browser-pictures.electron.mjs";
import { answerRealClickPage, runRealClickRegression } from "./browser-real-clicks.electron.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, "..");
const rootDir = path.resolve(desktopDir, "../..");
const devRunner = path.join(desktopDir, "scripts", "dev-runner.mjs");
const workspaceIds = [
  "desktop-browser-original",
  "desktop-browser-evict-one",
  "desktop-browser-evict-two",
  "desktop-browser-evict-three",
];
const timeoutMs = 90_000;
// Delta 33: the desktop runs with shortened tab lifecycle steps so the lifecycle regression can
// watch a background tab throttle and freeze in seconds.
const LIFECYCLE_THROTTLE_MS = 4_000;
const LIFECYCLE_FREEZE_MS = 8_000;
const LIFECYCLE_BACKGROUND_RGB = { r: 42, g: 157, b: 143 };
// Delta 98: the agent-tab auto-close runs on (not rehearsal) in this run. It sweeps every 40 s, so
// that a tab closed sooner after its agent's archive was closed for the archive (delta 175), and
// keeps a marked tab 20 s (six hours in production) after its archived creator last used it.
const AUTO_CLOSE_SWEEP_MS = 40_000;
const AUTO_CLOSE_ARCHIVED_GRACE_MS = 20_000;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function reservePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close((error) => {
        if (error) return reject(error);
        if (!address || typeof address === "string") {
          return reject(new Error("Failed to reserve a local port"));
        }
        resolve(address.port);
      });
    });
  });
}

async function waitForPort(port, label, processInfo) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      processInfo &&
      (processInfo.child.exitCode !== null || processInfo.child.signalCode !== null)
    ) {
      throw new Error(
        `${label} process exited before opening its port; see ${processInfo.logPath}`,
      );
    }
    const connected = await new Promise((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      socket.setTimeout(500);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("error", () => resolve(false));
    });
    if (connected) return;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label} on port ${port}`);
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/** Where the mcp-config-agent of this run writes the MCP servers the daemon gave it. */
function agentMcpConfigPath(paseoHome) {
  return path.join(paseoHome, "e2e-agent-mcp-servers.json");
}

function seedPaseoHome(paseoHome, listen, workspaceRoot) {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const projects = workspaceIds.map((workspaceId, index) => {
    const cwd = path.join(workspaceRoot, `workspace-${index + 1}`);
    fs.mkdirSync(cwd, { recursive: true });
    return {
      projectId: `project-${workspaceId}`,
      rootPath: cwd,
      kind: "non_git",
      displayName: `Desktop browser project ${index + 1}`,
      customName: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt: null,
    };
  });
  const workspaces = workspaceIds.map((workspaceId, index) => ({
    workspaceId,
    projectId: projects[index].projectId,
    cwd: projects[index].rootPath,
    kind: "directory",
    displayName: `Desktop browser workspace ${index + 1}`,
    title: `Desktop browser workspace ${index + 1}`,
    branch: null,
    baseBranch: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    archivedAt: null,
    pinnedAt: null,
  }));

  writeJson(path.join(paseoHome, "config.json"), {
    version: 1,
    daemon: {
      listen,
      relay: { enabled: false },
      mcp: { enabled: true, injectIntoAgents: true },
      browserTools: { enabled: true },
      cors: { allowedOrigins: ["*"] },
    },
    agents: {
      providers: {
        "mcp-config": {
          extends: "acp",
          label: "MCP config",
          command: [process.execPath, path.join(scriptDir, "support", "mcp-config-agent.mjs")],
          env: { PASEO_E2E_MCP_CONFIG_PATH: agentMcpConfigPath(paseoHome) },
        },
      },
    },
  });
  writeJson(path.join(paseoHome, "projects", "projects.json"), projects);
  writeJson(path.join(paseoHome, "projects", "workspaces.json"), workspaces);
}

function spawnLogged(name, command, args, options, logDir) {
  const logPath = path.join(logDir, `${name}.log`);
  const log = fs.createWriteStream(logPath, { flags: "a" });
  const child = spawn(command, args, {
    ...options,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let openStreams = 2;
  const closeLogStream = () => {
    openStreams -= 1;
    if (openStreams === 0) log.end();
  };
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.stdout.once("end", closeLogStream);
  child.stderr.once("end", closeLogStream);
  return { child, logPath };
}

function stopProcess(child) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    // The process may exit between the liveness check and signal delivery.
  }
}

/**
 * Waits until Electron lists the app's page. Playwright 1.66 attached before the window exists
 * never reports the page that opens later (seen with Electron 45.8.2, 2026-12-22).
 */
async function waitForAppTarget(cdpPort, expoPort) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).catch(() => null);
    const targets = response?.ok ? await response.json() : [];
    if (targets.some((target) => target.url.includes(`localhost:${expoPort}`))) return;
    await delay(250);
  }
  throw new Error("Electron never opened the app's page");
}

async function waitForAppPage(browser, expoPort) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const context of browser.contexts()) {
      for (const page of context.pages()) {
        if (page.url().includes(`localhost:${expoPort}`)) return page;
      }
    }
    await delay(250);
  }
  const seen = browser.contexts().flatMap((context) => context.pages().map((page) => page.url()));
  throw new Error(
    `Timed out waiting for the real Electron app renderer; pages seen: ${JSON.stringify(seen)}`,
  );
}

async function waitForDesktopStatus(page) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const status = await page.evaluate(async () => {
        if (typeof window.paseoDesktop?.invoke !== "function") return null;
        return await window.paseoDesktop.invoke("desktop_daemon_status");
      });
      if (typeof status?.serverId === "string") return status;
    } catch (error) {
      // Metro may replace the renderer execution context during its initial load.
      lastError = error;
    }
    await delay(250);
  }
  throw new Error(
    `Timed out waiting for the Electron desktop bridge${lastError ? `: ${String(lastError)}` : ""}`,
  );
}

const HTML = { "content-type": "text/html; charset=utf-8" };

/**
 * Daseo delta 176: pages that change what is entered, and answers that bring no page. Tells whether
 * it answered.
 */
function answerTruthPage(requestUrl, request, response) {
  if (requestUrl.pathname === "/no-content") {
    response.writeHead(204);
    response.end();
    return true;
  }
  if (requestUrl.pathname === "/file") {
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename=daseo-browser-e2e-${process.pid}.bin`,
    });
    response.end("x");
    return true;
  }
  if (requestUrl.pathname === "/links") {
    response.writeHead(200, HTML);
    response.end(`<!doctype html>
      <html>
        <head><title>Links</title></head>
        <body>
          <h1>Links page</h1>
          <a href="/order?page=late&after=7000">Late page</a>
          <a href="/no-content">No content</a>
          <a href="/no-content?after=7000">Late no content</a>
          <a href="/file">File</a>
          <a href="http://127.0.0.1:${requestUrl.searchParams.get("refusedPort")}/">Refused</a>
        </body>
      </html>`);
    return true;
  }
  if (requestUrl.pathname === "/changing-form") {
    response.writeHead(200, HTML);
    response.end(`<!doctype html>
      <html>
        <head><title>Changing form</title></head>
        <body>
          <form onsubmit="event.preventDefault(); window.__submits = (window.__submits ?? 0) + 1">
            <label>File <input id="file" type="file"></label>
            <label>Phone <input id="phone" oninput="this.value = this.value.replace(/\\D/g, '').replace(/^(\\d{3})(\\d{4})(\\d+)$/, '$1-$2-$3')"></label>
            <label>Amount <input id="amount" oninput="this.value = this.value.replace(/\\B(?=(\\d{3})+$)/g, ',')"></label>
            <label>Menu <select id="menu" onchange="this.value = 'x'">
              <option value="x">Ex</option><option value="y">Why</option>
            </select></label>
            <button>Send</button>
          </form>
        </body>
      </html>`);
    return true;
  }
  return (
    answerPicturePage(requestUrl, request, response) ||
    answerRealClickPage(requestUrl, request, response)
  );
}

async function startTargetPage() {
  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    // Delta 176: `after` brings a page later than the 5 s a click waits for it. Every other request
    // is answered at once: the popup checks read a page right after it opened.
    const after = Number(requestUrl.searchParams.get("after") ?? 0);
    if (after > 0) await delay(after);
    if (answerTruthPage(requestUrl, request, response)) return;
    response.writeHead(200, HTML);
    if (requestUrl.pathname === "/popup") {
      const label = requestUrl.searchParams.get("label") ?? "Popup";
      response.end(`<!doctype html>
        <html>
          <head><title>${label}</title></head>
          <body>
            <h1 id="popup-title">${label}</h1>
            <button id="notify-opener" onclick="window.opener.postMessage('popup-ready:${label}', '*')">Notify opener</button>
            <button id="alert-popup" onclick="window.alert('popup-alert')">Show alert</button>
            <button id="schedule-confirm" onclick="setTimeout(() => window.confirm('delayed-confirm'), 100)">Schedule confirm</button>
            <button id="open-nested" onclick="window.__nestedPopup = window.open('/popup?label=Nested', 'nested-popup', 'width=420,height=320')">Open nested</button>
            <button id="close-popup" onclick="window.close()">Close popup</button>
            <script>console.info('popup-console:${label}')</script>
          </body>
        </html>`);
      return;
    }
    // Delta 107: an OAuth-shaped round trip. The opener (127.0.0.1) opens the identity page on
    // another site (localhost, same port), which sends the popup back to the opener's site; the
    // callback reports from requestAnimationFrame, the way CapSolver's Google sign-in does.
    if (requestUrl.pathname === "/oauth-opener") {
      response.end(`<!doctype html>
        <html>
          <head><title>OAuth opener</title></head>
          <body>
            <button id="oauth-sign-in" onclick="window.__oauthStart()">Sign in with popup</button>
            <script>
              window.__oauth = { openedAt: null, messageAt: null, closedAt: null, message: null };
              window.addEventListener('message', (event) => {
                if (event.data?.type !== 'oauth-callback') return;
                window.__oauth.messageAt = Date.now();
                window.__oauth.message = event.data;
              });
              window.__oauthStart = () => {
                const idp = new URL('/oauth-idp', location.href);
                idp.hostname = 'localhost';
                const popup = window.open(idp.toString(), 'oauth-popup', 'width=500,height=600');
                window.__oauth.openedAt = Date.now();
                const watch = setInterval(() => {
                  if (!popup.closed) return;
                  window.__oauth.closedAt = Date.now();
                  clearInterval(watch);
                }, 50);
              };
            </script>
          </body>
        </html>`);
      return;
    }
    // Delta 175: pages whose content tells which page a read saw. The slow answer keeps the old
    // page up for a while after the click or navigate that leaves it.
    if (requestUrl.pathname === "/order") {
      const name = requestUrl.searchParams.get("page") ?? "home";
      await delay(80);
      response.end(`<!doctype html>
        <html>
          <head><title>Order ${name}</title></head>
          <body><h1>Order ${name}</h1><a href="/order?page=details">Details</a></body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/order-form") {
      const frame = new URL("/order-frame", `http://localhost:${server.address().port}`);
      response.end(`<!doctype html>
        <html>
          <head><title>Order form</title></head>
          <body>
            <form onsubmit="event.preventDefault(); window.__submits = (window.__submits ?? 0) + 1">
              <label>Country <select id="country">
                <option value="">Choose</option>
                <option value="KR">South Korea</option>
                <option value="US">United States</option>
              </select></label>
              <label>Email <input id="email"></label>
              <label>API key <input id="key" value="prefilled-secret"></label>
              <button>Send</button>
            </form>
            <iframe title="Pay" src="${frame}" width="400" height="120"></iframe>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/order-frame") {
      response.end(`<!doctype html>
        <html><body><label>Bank <select id="bank">
          <option value="1">First Bank</option><option value="2">Second Bank</option>
        </select></label></body></html>`);
      return;
    }
    if (requestUrl.pathname === "/oauth-idp") {
      response.end(`<!doctype html>
        <html>
          <head><title>Identity provider</title></head>
          <body>
            <p>Identity provider</p>
            <script>
              setTimeout(() => {
                const callback = new URL('/oauth-callback', location.href);
                callback.hostname = '127.0.0.1';
                location.href = callback.toString();
              }, 300);
            </script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/oauth-callback") {
      response.end(`<!doctype html>
        <html>
          <head><title>OAuth callback</title></head>
          <body>
            <p>Signing in</p>
            <script>
              requestAnimationFrame(() => {
                window.opener.postMessage({ type: 'oauth-callback', token: 'raf-callback' }, '*');
                window.close();
              });
            </script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/frames-popup") {
      response.end(`<!doctype html>
        <html>
          <head><title>Frames popup</title></head>
          <body>
            <p>Frames popup</p>
            <script>
              // The longest gap between two animation frames proves whether the page stopped
              // rendering while nobody used it.
              window.__frames = 0;
              window.__lastFrameAt = performance.now();
              window.__maxFrameGapMs = 0;
              const frame = (now) => {
                window.__frames++;
                window.__maxFrameGapMs = Math.max(window.__maxFrameGapMs, now - window.__lastFrameAt);
                window.__lastFrameAt = now;
                requestAnimationFrame(frame);
              };
              requestAnimationFrame(frame);
            </script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/dialog-fixture") {
      response.end(`<!doctype html>
        <html>
          <head><title>Dialog fixture</title></head>
          <body>
            <h1>Dialog fixture</h1>
            <script>setTimeout(() => { window.__answer = window.confirm('Human confirm?'); }, 1500)</script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/focus-attempt") {
      response.end(`<!doctype html>
        <html>
          <head><title>Background focus attempt</title></head>
          <body>
            <label for="background-autofocus">Background autofocus</label>
            <input id="background-autofocus" autofocus />
            <script>
              window.focus();
              setTimeout(() => document.querySelector('#background-autofocus').focus(), 250);
            </script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/lifecycle") {
      response.end(`<!doctype html>
        <html>
          <head><title>Lifecycle target</title></head>
          <body style="margin:0;min-height:100vh;background:rgb(42,157,143)">
            <button id="lifecycle-target" onclick="window.__clicks++">Lifecycle target</button>
            <script>
              window.__clicks = 0;
              window.__frozen = 0;
              document.addEventListener('freeze', () => window.__frozen++);
              // A frozen page runs no timers: the longest gap between ticks is the proof.
              window.__lastTickAt = Date.now();
              window.__maxTickGapMs = 0;
              setInterval(() => {
                const now = Date.now();
                window.__maxTickGapMs = Math.max(window.__maxTickGapMs, now - window.__lastTickAt);
                window.__lastTickAt = now;
              }, 50);
            </script>
          </body>
        </html>`);
      return;
    }
    if (requestUrl.pathname === "/post-popup") {
      let body = "";
      for await (const chunk of request) body += chunk;
      response.end(`<!doctype html>
        <html>
          <head><title>POST popup</title></head>
          <body><h1>POST popup</h1><p id="post-body">${body}</p><button id="close-popup" onclick="window.close()">Close popup</button></body>
        </html>`);
      return;
    }
    response.end(`<!doctype html>
      <html>
        <head><title>Desktop browser target</title></head>
        <body>
          <button id="bridge-target" onclick="this.textContent = 'Clicked'">Bridge target</button>
          <label for="typing-target">Typing target</label>
          <input id="typing-target" />
          <button id="open-human-popup" onclick="window.__humanPopup = window.open('/popup?label=Human', 'human-popup', 'width=520,height=420')">Open human popup</button>
          <form id="post-popup-form" action="/post-popup" method="post" target="post-popup">
            <input name="token" value="safe-value" />
            <button id="open-post-popup" type="submit">Open POST popup</button>
          </form>
          <p id="opener-message">No popup message</p>
          <script>
            window.addEventListener('message', (event) => {
              document.querySelector('#opener-message').textContent = event.data;
            });
          </script>
        </body>
      </html>`);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert(address && typeof address !== "string", "Target page did not bind a TCP port");
  return { server, url: `http://127.0.0.1:${address.port}/` };
}

async function closeServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

function mcpPayload(result, command) {
  const payload = result.structuredContent;
  assert(
    payload && typeof payload === "object",
    `${command} returned no structured payload: ${JSON.stringify(result)}`,
  );
  assert(payload.ok === true, `${command} failed: ${JSON.stringify(payload)}`);
  return payload.result;
}

async function callBrowserTool(client, name, args = {}) {
  return mcpPayload(await client.callTool({ name, args }), name);
}

async function waitForGuestSelector(client, browserId) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const evaluated = await callBrowserTool(client, "browser_evaluate", {
      browserId,
      function: "() => Boolean(globalThis.__paseoSelector)",
    });
    if (JSON.parse(evaluated.resultJson) === true) {
      return true;
    }
    await delay(50);
  }
  return false;
}

async function createCallerAgent(
  daemonPort,
  workspaceId = workspaceIds[0],
  { provider = "mock/ten-second-stream", settings = { modeId: "load-test" } } = {},
) {
  const transport = new StreamableHTTPClientTransport(
    new URL(`http://127.0.0.1:${daemonPort}/mcp/agents`),
  );
  const client = await experimental_createMCPClient({ transport });
  try {
    const response = await client.callTool({
      name: "create_agent",
      args: {
        relationship: { kind: "detached" },
        workspace: { kind: "existing", workspaceId },
        title: `Browser desktop browser E2E caller ${workspaceId}`,
        provider,
        settings,
        initialPrompt: "Remain available while the browser bridge regression runs.",
        background: true,
      },
    });
    const result = response.structuredContent;
    assert(
      result && typeof result === "object",
      `create_agent returned no structured payload: ${JSON.stringify(response)}`,
    );
    assert(typeof result.agentId === "string", "create_agent returned no caller agent id");
    assert(
      result.workspaceId === workspaceId,
      `MCP caller attached to unexpected workspace ${result.workspaceId}`,
    );
    return result.agentId;
  } finally {
    await client.close();
  }
}

async function readGuest(page, browserId) {
  return await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement) || typeof webview.getWebContentsId !== "function") {
      return null;
    }
    return {
      webContentsId: webview.getWebContentsId(),
      parentId: webview.parentElement?.id ?? null,
      width: Math.round(webview.getBoundingClientRect().width),
      height: Math.round(webview.getBoundingClientRect().height),
    };
  }, browserId);
}

async function readPresentation(page, browserId) {
  return await page.evaluate((id) => {
    const surface = document.querySelector(`[data-paseo-browser-surface="${id}"]`);
    const clip = document.querySelector(`[data-testid="browser-webview-clip-${id}"]`);
    if (!(surface instanceof HTMLElement) || !(clip instanceof HTMLElement)) return null;
    const surfaceRect = surface.getBoundingClientRect();
    const clipRect = clip.getBoundingClientRect();
    const webview = surface.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement)) return null;
    const webviewRect = webview.getBoundingClientRect();
    const outsidePoint = {
      x: Math.max(0, Math.round(clipRect.left - 1)),
      y: Math.round(clipRect.top + clipRect.height / 2),
    };
    const outsideTarget = document.elementFromPoint(outsidePoint.x, outsidePoint.y);
    return {
      surface: {
        left: Math.round(surfaceRect.left),
        top: Math.round(surfaceRect.top),
        right: Math.round(surfaceRect.right),
        bottom: Math.round(surfaceRect.bottom),
      },
      clip: {
        left: Math.round(clipRect.left),
        top: Math.round(clipRect.top),
        right: Math.round(clipRect.right),
        bottom: Math.round(clipRect.bottom),
      },
      webview: {
        left: Math.round(webviewRect.left),
        top: Math.round(webviewRect.top),
      },
      capturesOutsideInput: surface.contains(outsideTarget),
    };
  }, browserId);
}

async function readViewport(client, browserId) {
  const evaluated = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => ({ width: window.innerWidth, height: window.innerHeight })",
  });
  return JSON.parse(evaluated.resultJson);
}

async function clickGuestElement(page, client, browserId, selector) {
  const evaluated = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: `() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!(element instanceof HTMLElement)) return null;
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }`,
  });
  const elementRect = JSON.parse(evaluated.resultJson);
  assert(elementRect, `Guest element ${selector} was unavailable`);
  const webviewRect = await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement)) return null;
    const rect = webview.getBoundingClientRect();
    return { x: rect.x, y: rect.y };
  }, browserId);
  assert(webviewRect, `Browser webview ${browserId} was unavailable`);
  // A webview just moved into its pane gets no input until the host has drawn a frame with it
  // there: without these two frames the click was lost in about half of the rounds (2026-12-22).
  await page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await page.mouse.click(
    webviewRect.x + elementRect.x + elementRect.width / 2,
    webviewRect.y + elementRect.y + elementRect.height / 2,
  );
}

async function clickGuestElementAsHuman(page, browserId, selector) {
  const target = await page.evaluate(
    async ({ id, selectorValue }) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      if (!(webview instanceof HTMLElement) || typeof webview.executeJavaScript !== "function") {
        return null;
      }
      const elementRect = await webview.executeJavaScript(`(() => {
        const element = document.querySelector(${JSON.stringify(selectorValue)});
        if (!(element instanceof HTMLElement)) return null;
        const rect = element.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      })()`);
      const webviewRect = webview.getBoundingClientRect();
      return elementRect
        ? {
            x: webviewRect.x + elementRect.x + elementRect.width / 2,
            y: webviewRect.y + elementRect.y + elementRect.height / 2,
          }
        : null;
    },
    { id: browserId, selectorValue: selector },
  );
  assert(target, `Guest element ${selector} was unavailable for human input`);
  await page.mouse.click(target.x, target.y);
}

async function waitForPopupTabs(client, rootBrowserId, expectedCount) {
  const deadline = Date.now() + 5_000;
  let lastTabs = [];
  while (Date.now() < deadline) {
    const listed = await callBrowserTool(client, "browser_list_tabs");
    lastTabs = listed.tabs;
    const popups = listed.tabs.filter(
      (tab) => tab.kind === "popup" && tab.rootBrowserId === rootBrowserId,
    );
    if (popups.length === expectedCount) return { listed, popups };
    await delay(50);
  }
  throw new Error(
    `Timed out waiting for ${expectedCount} popup targets under ${rootBrowserId}: ${JSON.stringify(lastTabs)}`,
  );
}

async function readPopupTargets(page, rootBrowserId) {
  return await page.evaluate(
    (id) => window.paseoDesktop?.browser?.listPopupTargets?.(id) ?? null,
    rootBrowserId,
  );
}

async function waitForPopupVisibility(page, rootBrowserId, popupBrowserId, expectedVisible) {
  const deadline = Date.now() + 5_000;
  let lastSnapshot = null;
  while (Date.now() < deadline) {
    lastSnapshot = await readPopupTargets(page, rootBrowserId);
    const popup = lastSnapshot?.targets?.find((target) => target.browserId === popupBrowserId);
    if (popup?.isVisible === expectedVisible) return popup;
    await delay(50);
  }
  throw new Error(
    `Timed out waiting for popup ${popupBrowserId} visibility=${expectedVisible}: ${JSON.stringify(lastSnapshot)}`,
  );
}

async function selectDeviceSize(page, label) {
  await page.locator('[aria-label="Device size"]').click();
  const item = page.getByText(label, { exact: true });
  await item.waitFor({ state: "visible", timeout: timeoutMs });
  const rect = await item.boundingBox();
  assert(rect, `Device size menu item ${label} had no bounds`);
  const clip = {
    x: Math.max(0, rect.x),
    y: Math.max(0, rect.y),
    width: rect.width,
    height: rect.height,
  };
  const openPixels = await page.screenshot({ clip });
  await page.keyboard.press("Escape");
  await item.waitFor({ state: "hidden", timeout: timeoutMs });
  const closedPixels = await page.screenshot({ clip });

  await page.locator('[aria-label="Device size"]').click();
  await item.waitFor({ state: "visible", timeout: timeoutMs });
  const clickRect = await item.boundingBox();
  assert(clickRect, `Device size menu item ${label} lost its bounds after reopening`);
  await page.mouse.click(clickRect.x + clickRect.width / 2, clickRect.y + clickRect.height / 2);
  await page.keyboard.press("Escape");
  return !openPixels.equals(closedPixels);
}

function recordViewportMismatch(failures, label, actual, expected) {
  if (actual.width === expected.width && actual.height === expected.height) {
    return;
  }
  failures.push(
    `${label}: expected ${expected.width}x${expected.height}, received ${actual.width}x${actual.height}`,
  );
}

async function capturePopupStreamFrame(page, popupBrowserId, workspaceId) {
  return await page.evaluate(
    async ({ targetBrowserId, targetWorkspaceId }) => {
      const browser = window.paseoDesktop?.browser;
      if (!browser?.executeAutomationCommand || !browser.onStreamFrame) return null;
      let dispose = () => {};
      const framePromise = new Promise((resolve) => {
        dispose = browser.onStreamFrame((frame) => {
          if (frame?.browserId !== targetBrowserId) return;
          resolve({
            width: frame.width,
            height: frame.height,
            dataLength: frame.dataBase64.length,
          });
        });
      });
      const started = await browser.executeAutomationCommand({
        type: "browser.automation.execute.request",
        requestId: "popup-stream-start",
        workspaceId: targetWorkspaceId,
        command: { command: "stream_start", args: { browserId: targetBrowserId, quality: 40 } },
      });
      const frame = started?.ok
        ? await Promise.race([
            framePromise,
            new Promise((resolve) => setTimeout(() => resolve(null), 5_000)),
          ])
        : null;
      await browser.executeAutomationCommand({
        type: "browser.automation.execute.request",
        requestId: "popup-stream-stop",
        workspaceId: targetWorkspaceId,
        command: { command: "stream_stop", args: { browserId: targetBrowserId } },
      });
      dispose();
      return frame;
    },
    { targetBrowserId: popupBrowserId, targetWorkspaceId: workspaceId },
  );
}

async function readLifecycleFixture(client, browserId) {
  const evaluated = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: `() => {
      const state = {
        frozen: window.__frozen ?? null,
        clicks: window.__clicks ?? null,
        maxTickGapMs: window.__maxTickGapMs ?? null,
      };
      window.__maxTickGapMs = 0;
      return state;
    }`,
  });
  return JSON.parse(evaluated.resultJson);
}

async function readPngCenterPixel(page, dataBase64) {
  return await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const [r, g, b] = context.getImageData(
      Math.floor(image.width / 2),
      Math.floor(image.height / 2),
      1,
      1,
    ).data;
    return { r, g, b, width: image.width, height: image.height };
  }, dataBase64);
}

async function timed(task) {
  const startedAt = Date.now();
  const result = await task();
  return { result, ms: Date.now() - startedAt };
}

// Delta 33: an agent's background tab throttles, then freezes; each command, capture, and phone
// stream wakes it first. The page counts its own freeze events, so a pass proves it was frozen.
// Playwright auto-attaches to every new guest and turns on DevTools focus emulation, which
// Chromium implements as a visible capture: a captured page is never hidden, so CDP cannot freeze
// it, and one session cannot release another session's emulation. Here the main process's
// lifecycle log proves each tab reached frozen and each command woke it; the capture harness
// tab-lifecycle group, which has no Playwright, proves the page itself stops while frozen.
function countLifecycleLogEntries(artifactDir, browserId, state) {
  const log = fs.readFileSync(path.join(artifactDir, "desktop.log"), "utf8");
  return log
    .split(`[browser-lifecycle] ${state}`)
    .slice(1)
    .filter((chunk) => chunk.slice(0, 200).includes(browserId)).length;
}

async function waitForLifecycleFreeze(artifactDir, browserId, previousCount) {
  const deadline = Date.now() + LIFECYCLE_FREEZE_MS + 10_000;
  while (countLifecycleLogEntries(artifactDir, browserId, "frozen") <= previousCount) {
    assert(Date.now() < deadline, `Background tab ${browserId} never reached frozen`);
    await delay(200);
  }
  return previousCount + 1;
}

async function runTabLifecycleRegression({ page, client, workspaceId, targetUrl, artifactDir }) {
  const created = await callBrowserTool(client, "browser_new_tab", {
    url: `${targetUrl}lifecycle`,
  });
  const browserId = created.browserId;
  const deadline = Date.now() + timeoutMs;
  while ((await readLifecycleFixture(client, browserId)).clicks !== 0) {
    assert(Date.now() < deadline, "Lifecycle fixture never loaded");
    await delay(100);
  }
  const snapshot = await callBrowserTool(client, "browser_snapshot", { browserId });
  const ref = snapshot.snapshot.match(/button "Lifecycle target" \[(?:[^\]]* )?ref=(@e\d+)\]/)?.[1];
  assert(ref, `Lifecycle fixture button missing from snapshot: ${snapshot.snapshot}`);

  const warmClick = await timed(() => callBrowserTool(client, "browser_click", { browserId, ref }));
  let freezes = await waitForLifecycleFreeze(artifactDir, browserId, 0);
  const frozenClick = await timed(() =>
    callBrowserTool(client, "browser_click", { browserId, ref }),
  );
  const afterClick = await readLifecycleFixture(client, browserId);
  assert(afterClick.clicks === 2, `Click on a woken tab was lost: ${JSON.stringify(afterClick)}`);
  assert(
    frozenClick.ms - warmClick.ms < 500,
    `Waking a frozen tab added ${frozenClick.ms - warmClick.ms}ms to browser_click`,
  );

  freezes = await waitForLifecycleFreeze(artifactDir, browserId, freezes);
  // The tool returns the PNG as MCP image content; the structured payload carries only metadata.
  const screenshot = await timed(() =>
    client.callTool({ name: "browser_screenshot", args: { browserId } }),
  );
  mcpPayload(screenshot.result, "browser_screenshot");
  const png = screenshot.result.content?.find((item) => item.type === "image")?.data;
  assert(typeof png === "string" && png.length > 0, "browser_screenshot returned no image");
  const pixel = await readPngCenterPixel(page, png);
  assert(
    Math.abs(pixel.r - LIFECYCLE_BACKGROUND_RGB.r) <= 24 &&
      Math.abs(pixel.g - LIFECYCLE_BACKGROUND_RGB.g) <= 24 &&
      Math.abs(pixel.b - LIFECYCLE_BACKGROUND_RGB.b) <= 24,
    `Screenshot of a woken tab is not the page: ${JSON.stringify(pixel)}`,
  );

  freezes = await waitForLifecycleFreeze(artifactDir, browserId, freezes);
  const stream = await timed(() => capturePopupStreamFrame(page, browserId, workspaceId));
  assert(
    stream.result && stream.result.dataLength > 0,
    "Phone stream of a woken tab sent no frame",
  );

  return {
    browserId,
    warmClickMs: warmClick.ms,
    frozenClickMs: frozenClick.ms,
    screenshotMs: screenshot.ms,
    screenshotCenterPixel: pixel,
    streamFirstFrameMs: stream.ms,
    streamFrame: stream.result,
    freezes,
  };
}

async function ensureHumanPopupPresented({ page, originalDeck, rootBrowserId, popupBrowserId }) {
  // CDP mouse injection does not focus the native BrowserWindow on every CI host, so the popup may
  // not present itself. The activation decision itself is covered by the manager unit test; this
  // path still proves that a physically created popup can be presented without an OS child window.
  // The button toggles, and says "Return to page" once a popup is presented: its label is read and
  // the click made in one step in the page, so a popup presented meanwhile is not put away.
  await originalDeck
    .getByRole("button", { name: /^(Show pop-ups \(1\)|Return to page)$/ })
    .evaluate((button) => {
      if (button.getAttribute("aria-label") !== "Return to page") button.click();
    });
  await waitForPopupVisibility(page, rootBrowserId, popupBrowserId, true);
}

// Delta 93: a confirm the page opens right after the agent's click waits for the agent, and a tool
// that needs the page says so at once instead of timing out; browser_handle_dialog answers it.
async function answerHeldPopupConfirm(client, popupBrowserId, afterDelayedDialog) {
  const payload = afterDelayedDialog.structuredContent;
  assert(
    payload?.ok === false &&
      payload?.openDialog?.type === "confirm" &&
      payload?.openDialog?.message === "delayed-confirm",
    `Background popup confirm was not held for the agent: ${JSON.stringify(payload)}`,
  );
  const answered = await callBrowserTool(client, "browser_handle_dialog", {
    browserId: popupBrowserId,
    accept: false,
  });
  assert(
    answered.answered?.message === "delayed-confirm" && answered.answered?.action === "dismissed",
    `browser_handle_dialog did not answer the popup confirm: ${JSON.stringify(answered)}`,
  );
}

async function runPopupRegression({
  page,
  client,
  browserId,
  originalDeck,
  serverId,
  targetUrl,
  artifactDir,
}) {
  const agentOpen = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function:
      "() => Boolean(window.__agentPopup = window.open('/popup?label=Agent', 'agent-popup', 'width=520,height=420'))",
  });
  assert(JSON.parse(agentOpen.resultJson) === true, "Agent popup did not return a WindowProxy");

  let popupState = await waitForPopupTabs(client, browserId, 1);
  const agentPopup = popupState.popups[0];
  assert(agentPopup, "Agent popup was not registered");
  assert(agentPopup.openerBrowserId === browserId, "Agent popup lost its direct opener");
  assert(agentPopup.isActive === false, "Agent popup stole the user's active browser target");
  await waitForPopupVisibility(page, browserId, agentPopup.browserId, false);
  await originalDeck
    .getByRole("button", { name: "Show pop-ups (1)" })
    .waitFor({ state: "visible", timeout: 5_000 });

  const popupSnapshot = await callBrowserTool(client, "browser_snapshot", {
    browserId: agentPopup.browserId,
  });
  const notifyRef = popupSnapshot.snapshot.match(
    /button "Notify opener" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(notifyRef, `Popup snapshot did not expose its controls: ${popupSnapshot.snapshot}`);
  const popupHitTest = await callBrowserTool(client, "browser_evaluate", {
    browserId: agentPopup.browserId,
    function: `() => {
      const element = document.querySelector('#notify-opener');
      const rect = element?.getBoundingClientRect();
      const point = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
      const hit = point ? document.elementFromPoint(point.x, point.y) : null;
      return {
        hidden: document.hidden,
        visibilityState: document.visibilityState,
        innerWidth,
        innerHeight,
        rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
        hitId: hit?.id ?? null,
      };
    }`,
  });
  const hiddenPopupHitTest = JSON.parse(popupHitTest.resultJson);
  assert(
    hiddenPopupHitTest.innerWidth === 520 && hiddenPopupHitTest.innerHeight === 420,
    `Background popup lost its viewport: ${popupHitTest.resultJson}`,
  );
  assert(
    hiddenPopupHitTest.hitId === "notify-opener",
    `Background popup lost DOM hit testing: ${popupHitTest.resultJson}`,
  );
  const popupScreenshot = await callBrowserTool(client, "browser_screenshot", {
    browserId: agentPopup.browserId,
  });
  assert(
    popupScreenshot.width === 520 && popupScreenshot.height === 420,
    `Background popup screenshot lost its viewport: ${JSON.stringify(popupScreenshot)}`,
  );
  const popupStreamFrame = await capturePopupStreamFrame(
    page,
    agentPopup.browserId,
    "desktop-browser-original",
  );
  assert(
    popupStreamFrame?.width === 520 &&
      popupStreamFrame?.height === 420 &&
      popupStreamFrame?.dataLength > 0,
    `Background popup stream produced no real frame: ${JSON.stringify(popupStreamFrame)}`,
  );
  await callBrowserTool(client, "browser_resize", {
    browserId: agentPopup.browserId,
    width: 640,
    height: 480,
  });
  const resizedPopupViewport = await callBrowserTool(client, "browser_evaluate", {
    browserId: agentPopup.browserId,
    function: "() => ({ width: innerWidth, height: innerHeight })",
  });
  assert(
    resizedPopupViewport.resultJson === '{"width":640,"height":480}',
    `Background popup resize did not reach Chromium: ${resizedPopupViewport.resultJson}`,
  );
  await callBrowserTool(client, "browser_click", {
    browserId: agentPopup.browserId,
    ref: notifyRef,
  });
  const alertSnapshot = await callBrowserTool(client, "browser_snapshot", {
    browserId: agentPopup.browserId,
  });
  const alertRef = alertSnapshot.snapshot.match(
    /button "Show alert" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(alertRef, `Popup snapshot did not expose its alert control: ${alertSnapshot.snapshot}`);
  const alertResponse = await client.callTool({
    name: "browser_click",
    args: { browserId: agentPopup.browserId, ref: alertRef },
  });
  assert(
    alertResponse.structuredContent?.dialogs?.some(
      (dialog) =>
        dialog.type === "alert" && dialog.message === "popup-alert" && dialog.action === "accepted",
    ),
    `Popup alert was not captured and handled: ${JSON.stringify(alertResponse.structuredContent)}`,
  );
  const delayedSnapshot = await callBrowserTool(client, "browser_snapshot", {
    browserId: agentPopup.browserId,
  });
  const delayedRef = delayedSnapshot.snapshot.match(
    /button "Schedule confirm" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(
    delayedRef,
    `Popup snapshot did not expose delayed dialog control: ${delayedSnapshot.snapshot}`,
  );
  await callBrowserTool(client, "browser_click", {
    browserId: agentPopup.browserId,
    ref: delayedRef,
  });
  await delay(200);
  const afterDelayedDialog = await client.callTool({
    name: "browser_snapshot",
    args: { browserId: agentPopup.browserId },
  });
  await answerHeldPopupConfirm(client, agentPopup.browserId, afterDelayedDialog);
  await callBrowserTool(client, "browser_wait", {
    browserId,
    text: "popup-ready:Agent",
    timeoutMs: 5_000,
  });
  const popupLogs = await callBrowserTool(client, "browser_logs", {
    browserId: agentPopup.browserId,
  });
  assert(
    popupLogs.console.some((entry) => entry.message.includes("popup-console:Agent")),
    "Popup console logs were not available to the agent",
  );

  await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function:
      "() => Boolean(window.__agentPopup === window.open('/popup?label=Reused', 'agent-popup', 'width=600,height=440'))",
  });
  await callBrowserTool(client, "browser_wait", {
    browserId: agentPopup.browserId,
    url: "label=Reused",
    timeoutMs: 5_000,
  });
  popupState = await waitForPopupTabs(client, browserId, 1);
  assert(
    popupState.popups[0]?.browserId === agentPopup.browserId,
    "Named popup reuse created a second target",
  );

  await callBrowserTool(client, "browser_evaluate", {
    browserId: agentPopup.browserId,
    function:
      "() => Boolean(window.__nestedPopup = window.open('/popup?label=Nested', 'nested-popup', 'width=420,height=320'))",
  });
  popupState = await waitForPopupTabs(client, browserId, 2);
  const nestedPopup = popupState.popups.find(
    (target) => target.openerBrowserId === agentPopup.browserId,
  );
  assert(nestedPopup, "Nested popup did not retain its direct popup opener");

  await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => { document.querySelector('#post-popup-form').requestSubmit(); return true; }",
  });
  popupState = await waitForPopupTabs(client, browserId, 3);
  const postPopup = popupState.popups.find((target) => target.title === "POST popup");
  assert(postPopup, `POST popup was not registered: ${JSON.stringify(popupState.popups)}`);
  const postSnapshot = await callBrowserTool(client, "browser_snapshot", {
    browserId: postPopup.browserId,
  });
  assert(
    postSnapshot.snapshot.includes("token=safe-value"),
    `POST body was not preserved in the adopted popup: ${postSnapshot.snapshot}`,
  );

  await originalDeck.getByRole("button", { name: "Show pop-ups (3)" }).click();
  await waitForPopupVisibility(page, browserId, postPopup.browserId, true);
  await page.screenshot({ path: path.join(artifactDir, "popup-presented.png") });
  const urlInput = originalDeck.getByRole("textbox", { name: "Browser URL" });
  assert(
    (await urlInput.inputValue()).includes("/post-popup"),
    "Selecting the popup did not update the browser URL bar",
  );
  popupState = await waitForPopupTabs(client, browserId, 3);
  assert(
    popupState.popups.find((target) => target.browserId === postPopup.browserId)?.isActive === true,
    "Visible popup was not the active browser target",
  );

  // Keep the popup selected while switching workspaces. Main may receive the
  // pane presentation before the foreground report; the desired presentation
  // must be replayed automatically when this workspace wins again.
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[1]}`).click();
  await waitForPopupVisibility(page, browserId, postPopup.browserId, false);
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceIds[0]}`).click();
  await originalDeck.waitFor({ state: "visible", timeout: timeoutMs });
  await waitForPopupVisibility(page, browserId, postPopup.browserId, true);

  // A non-workspace route is an explicit no-owner state, not unknown/fail-open.
  await page.getByTestId("sidebar-settings").click();
  await page.getByTestId("settings-sidebar").waitFor({ state: "visible", timeout: timeoutMs });
  await waitForPopupVisibility(page, browserId, postPopup.browserId, false);
  await page.getByTestId("settings-back-to-workspace").click();
  await originalDeck.waitFor({ state: "visible", timeout: timeoutMs });
  await waitForPopupVisibility(page, browserId, postPopup.browserId, true);

  await page.evaluate(() => {
    const input = document.createElement("input");
    input.id = "visible-popup-focus-sentinel";
    input.value = "keep-visible-popup-focus";
    input.style.position = "fixed";
    input.style.left = "8px";
    input.style.bottom = "40px";
    input.style.zIndex = "100000";
    document.body.appendChild(input);
    input.focus();
  });
  await callBrowserTool(client, "browser_navigate", {
    browserId: postPopup.browserId,
    url: new URL("/popup?label=Navigated", targetUrl).toString(),
  });
  await callBrowserTool(client, "browser_wait", {
    browserId: postPopup.browserId,
    text: "Navigated",
    timeoutMs: 5_000,
  });
  assert(
    await page.evaluate(() => document.activeElement?.id === "visible-popup-focus-sentinel"),
    "Visible popup navigation stole focus from the user's host input",
  );
  await page.evaluate(() => document.querySelector("#visible-popup-focus-sentinel")?.remove());

  await page.getByTestId("sidebar-command-center-search").click();
  await page.getByTestId("command-center-panel").waitFor({ state: "visible", timeout: 5_000 });
  await waitForPopupVisibility(page, browserId, postPopup.browserId, false);
  await page.keyboard.press("Escape");
  await page.getByTestId("command-center-panel").waitFor({ state: "hidden", timeout: 5_000 });
  await waitForPopupVisibility(page, browserId, postPopup.browserId, true);

  await originalDeck.getByRole("button", { name: "Previous pop-up" }).click();
  await waitForPopupVisibility(page, browserId, nestedPopup.browserId, true);
  await callBrowserTool(client, "browser_evaluate", {
    browserId: nestedPopup.browserId,
    function: "() => { setTimeout(() => window.close(), 0); return true; }",
  });
  await waitForPopupTabs(client, browserId, 2);
  const nestedClosed = await callBrowserTool(client, "browser_evaluate", {
    browserId: agentPopup.browserId,
    function: "() => window.__nestedPopup?.closed ?? null",
  });
  assert(
    JSON.parse(nestedClosed.resultJson) === true,
    "window.close did not close the nested target",
  );

  await originalDeck.getByRole("button", { name: "Show pop-ups (2)" }).click();
  await waitForPopupVisibility(page, browserId, postPopup.browserId, true);
  await originalDeck.getByRole("button", { name: "Close pop-up" }).click();
  await waitForPopupTabs(client, browserId, 1);

  await callBrowserTool(client, "browser_close_tab", { browserId: agentPopup.browserId });
  await waitForPopupTabs(client, browserId, 0);
  const namedClosed = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => window.__agentPopup?.closed ?? null",
  });
  assert(JSON.parse(namedClosed.resultJson) === true, "Agent close did not close the WindowProxy");

  await delay(1_100);
  await page.bringToFront();
  await page.evaluate((id) => window.paseoDesktop?.browser?.focus?.(id), browserId);
  await clickGuestElementAsHuman(page, browserId, "#open-human-popup");
  popupState = await waitForPopupTabs(client, browserId, 1);
  const humanPopup = popupState.popups[0];
  assert(humanPopup, "Human popup was not registered");
  await ensureHumanPopupPresented({
    page,
    originalDeck,
    rootBrowserId: browserId,
    popupBrowserId: humanPopup.browserId,
  });
  await originalDeck.getByRole("button", { name: "Return to page" }).click();
  await waitForPopupVisibility(page, browserId, humanPopup.browserId, false);
  await callBrowserTool(client, "browser_close_tab", { browserId: humanPopup.browserId });
  await waitForPopupTabs(client, browserId, 0);

  await page.evaluate(async (id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement) || typeof webview.executeJavaScript !== "function") {
      throw new Error("Browser webview unavailable for delayed popup");
    }
    await webview.executeJavaScript(
      "setTimeout(() => window.open('/popup?label=Background', 'background-popup', 'width=480,height=360'), 300); true",
    );
  }, browserId);
  await urlInput.click();
  await urlInput.fill("focus-continuity-sentinel");
  popupState = await waitForPopupTabs(client, browserId, 1);
  const backgroundPopup = popupState.popups[0];
  assert(backgroundPopup, "Delayed background popup was not registered");
  await waitForPopupVisibility(page, browserId, backgroundPopup.browserId, false);
  assert(
    (await urlInput.inputValue()) === "focus-continuity-sentinel",
    "Background popup interrupted the host URL input",
  );
  assert(
    await urlInput.evaluate((input) => input === document.activeElement),
    "Background popup stole DOM focus",
  );
  await callBrowserTool(client, "browser_close_tab", { browserId: backgroundPopup.browserId });
  await waitForPopupTabs(client, browserId, 0);
  await urlInput.fill(targetUrl);

  return {
    opener: "passed",
    post: "passed",
    namedReuse: "passed",
    nested: "passed",
    close: "passed",
    agentControl: "passed",
    humanPresentation: "passed",
    backgroundFocus: "passed",
    overlayContainment: "passed",
  };
}

async function runRegression({
  page,
  client,
  backgroundClient,
  serverId,
  targetUrl,
  callerAgentId,
  artifactDir,
}) {
  const failures = [];
  const originalWorkspaceId = workspaceIds[0];
  const originalWorkspaceRow = page.getByTestId(
    `sidebar-workspace-row-${serverId}:${originalWorkspaceId}`,
  );
  await originalWorkspaceRow.waitFor({ state: "visible", timeout: timeoutMs });
  await originalWorkspaceRow.click();

  await page.evaluate(() => {
    if (document.getElementById("overlay-root")) return;
    const overlayRoot = document.createElement("div");
    overlayRoot.id = "overlay-root";
    overlayRoot.style.position = "fixed";
    overlayRoot.style.inset = "0";
    overlayRoot.style.pointerEvents = "none";
    document.body.appendChild(overlayRoot);
  });

  const created = await callBrowserTool(client, "browser_new_tab", { url: targetUrl });
  const browserId = created.browserId;
  assert(typeof browserId === "string", "browser_new_tab returned no browserId");

  const originalDeck = page.getByTestId(`workspace-deck-entry-${serverId}:${originalWorkspaceId}`);
  await originalDeck.getByTestId(`workspace-tab-browser_${browserId}`).click();
  await page.waitForFunction(
    (id) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      return webview && webview.parentElement?.id !== "paseo-browser-resident-webviews";
    },
    browserId,
    { timeout: timeoutMs },
  );
  const firstGuest = await readGuest(page, browserId);
  assert(firstGuest, "Original browser guest was not attached to its workspace pane");
  recordViewportMismatch(
    failures,
    "Responsive viewport follows the visible browser pane",
    await readViewport(client, browserId),
    { width: firstGuest.width, height: firstGuest.height },
  );

  await clickGuestElement(page, client, browserId, "#typing-target");
  const activeGuestElement = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => document.activeElement?.id ?? null",
  });
  assert(
    JSON.parse(activeGuestElement.resultJson) === "typing-target",
    "Physical browser click did not focus the guest input",
  );
  const focusedGuest = await page.evaluate(
    (id) => window.paseoDesktop?.browser?.focus?.(id),
    browserId,
  );
  assert(focusedGuest === true, "Electron did not focus the registered browser guest");

  await page.evaluate(() => {
    document.querySelector("#cross-session-focus-sentinel")?.remove();
    const input = document.createElement("input");
    input.id = "cross-session-focus-sentinel";
    input.value = "keep-user-focus";
    input.style.position = "fixed";
    input.style.left = "8px";
    input.style.bottom = "8px";
    input.style.zIndex = "100000";
    document.body.appendChild(input);
    input.focus();
  });
  const backgroundInputSnapshot = await callBrowserTool(client, "browser_snapshot", { browserId });
  const backgroundInputRef = backgroundInputSnapshot.snapshot.match(
    /textbox "Typing target" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(backgroundInputRef, "Browser snapshot did not expose the background typing target");
  await callBrowserTool(client, "browser_fill", {
    browserId,
    ref: backgroundInputRef,
    value: "agent-background-input",
  });
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "Background browser input stole focus from the user's host input",
  );
  await callBrowserTool(client, "browser_navigate", {
    browserId,
    url: new URL("/focus-attempt", targetUrl).toString(),
  });
  await page.waitForTimeout(500);
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "Browser navigation stole focus from the user's host input",
  );
  await callBrowserTool(client, "browser_navigate", { browserId, url: targetUrl });
  await callBrowserTool(client, "browser_wait", {
    browserId,
    text: "Bridge target",
    timeoutMs: 5_000,
  });
  await page.evaluate(() => {
    const input = document.querySelector("#cross-session-focus-sentinel");
    if (input instanceof HTMLInputElement) {
      input.value = "keep-cross-workspace-focus";
      input.focus();
    }
  });
  const backgroundCreated = await callBrowserTool(backgroundClient, "browser_new_tab", {
    url: new URL("/focus-attempt", targetUrl).toString(),
  });
  await page.waitForTimeout(500);
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "A browser tab created by another workspace stole the user's host input focus",
  );
  const backgroundSnapshot = await callBrowserTool(backgroundClient, "browser_snapshot", {
    browserId: backgroundCreated.browserId,
  });
  const crossWorkspaceInputRef = backgroundSnapshot.snapshot.match(
    /textbox "Background autofocus" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(crossWorkspaceInputRef, "Background workspace snapshot missed the typing target");
  await callBrowserTool(backgroundClient, "browser_fill", {
    browserId: backgroundCreated.browserId,
    ref: crossWorkspaceInputRef,
    value: "other-session-input",
  });
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "Browser fill from another workspace stole the user's host input focus",
  );
  await callBrowserTool(backgroundClient, "browser_click", {
    browserId: backgroundCreated.browserId,
    ref: crossWorkspaceInputRef,
  });
  assert(
    await page.evaluate(
      () =>
        document.activeElement?.id === "cross-session-focus-sentinel" &&
        document.querySelector("#cross-session-focus-sentinel")?.value ===
          "keep-cross-workspace-focus",
    ),
    "Browser click from another workspace interrupted the user's host input",
  );
  await callBrowserTool(backgroundClient, "browser_type", {
    browserId: backgroundCreated.browserId,
    ref: crossWorkspaceInputRef,
    text: "-typed-in-browser",
  });
  assert(
    await page.evaluate(
      () =>
        document.activeElement?.id === "cross-session-focus-sentinel" &&
        document.querySelector("#cross-session-focus-sentinel")?.value ===
          "keep-cross-workspace-focus",
    ),
    "Browser typing from another workspace crossed into the user's host input",
  );
  await callBrowserTool(backgroundClient, "browser_evaluate", {
    browserId: backgroundCreated.browserId,
    function:
      "() => { setTimeout(() => window.open('/popup?label=BackgroundWorkspace', 'background-workspace-popup', 'width=480,height=360'), 1200); return true; }",
  });
  const backgroundPopupState = await waitForPopupTabs(
    backgroundClient,
    backgroundCreated.browserId,
    1,
  );
  const backgroundPopup = backgroundPopupState.popups[0];
  assert(backgroundPopup, "Background workspace popup was not registered");
  assert(
    backgroundPopup.isActive === false,
    "A popup from another workspace became the agent's active target",
  );
  await waitForPopupVisibility(page, backgroundCreated.browserId, backgroundPopup.browserId, false);
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "A popup from another workspace stole the user's host input focus",
  );
  const backgroundPopupSnapshot = await callBrowserTool(backgroundClient, "browser_snapshot", {
    browserId: backgroundPopup.browserId,
  });
  const backgroundPopupRef = backgroundPopupSnapshot.snapshot.match(
    /button "Notify opener" \[(?:[^\]]* )?ref=(@e\d+)\]/,
  )?.[1];
  assert(backgroundPopupRef, "Background workspace popup snapshot missed its action");
  await callBrowserTool(backgroundClient, "browser_click", {
    browserId: backgroundPopup.browserId,
    ref: backgroundPopupRef,
  });
  assert(
    await page.evaluate(() => document.activeElement?.id === "cross-session-focus-sentinel"),
    "Popup input from another workspace stole the user's host input focus",
  );
  await callBrowserTool(backgroundClient, "browser_close_tab", {
    browserId: backgroundPopup.browserId,
  });
  await callBrowserTool(backgroundClient, "browser_close_tab", {
    browserId: backgroundCreated.browserId,
  });
  await page.evaluate(() => document.querySelector("#cross-session-focus-sentinel")?.remove());

  const popupReport = await runPopupRegression({
    page,
    client,
    browserId,
    originalDeck,
    serverId,
    targetUrl,
    artifactDir,
  });

  const deviceSizeMenuPainted = await selectDeviceSize(page, "iPhone SE · 375×667");
  assert(deviceSizeMenuPainted, "Device size menu did not paint above the browser surface");
  recordViewportMismatch(
    failures,
    "device size menu paints and receives input above the browser surface",
    await readViewport(client, browserId),
    { width: 375, height: 667 },
  );

  await callBrowserTool(client, "browser_wait", {
    browserId,
    text: "Bridge target",
    timeoutMs: 5_000,
  });
  const requestedViewport = { width: 640, height: 480 };
  await callBrowserTool(client, "browser_resize", { browserId, ...requestedViewport });
  recordViewportMismatch(
    failures,
    "browser_resize updates the visible shared viewport",
    await readViewport(client, browserId),
    requestedViewport,
  );

  const oversizedViewport = { width: 2560, height: 1440 };
  await callBrowserTool(client, "browser_resize", { browserId, ...oversizedViewport });
  recordViewportMismatch(
    failures,
    "oversized preset preserves the requested guest viewport",
    await readViewport(client, browserId),
    oversizedViewport,
  );
  await page.waitForFunction(
    ({ id, width, height }) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      return (
        webview instanceof HTMLElement &&
        Math.round(webview.getBoundingClientRect().width) === width &&
        Math.round(webview.getBoundingClientRect().height) === height
      );
    },
    { id: browserId, ...oversizedViewport },
    { timeout: timeoutMs },
  );
  const presentation = await readPresentation(page, browserId);
  assert(presentation, "Oversized browser presentation geometry was unavailable");
  if (
    presentation.surface.left < presentation.clip.left ||
    presentation.surface.top < presentation.clip.top ||
    presentation.surface.right > presentation.clip.right ||
    presentation.surface.bottom > presentation.clip.bottom
  ) {
    failures.push(
      `oversized browser surface stays inside its pane: ${JSON.stringify(presentation)}`,
    );
  }
  if (presentation.capturesOutsideInput) {
    failures.push("oversized browser surface captures input outside its pane");
  }
  await callBrowserTool(client, "browser_resize", { browserId, ...oversizedViewport });
  const repeatedResizePresentation = await readPresentation(page, browserId);
  assert(repeatedResizePresentation, "Repeated resize presentation geometry was unavailable");
  if (
    repeatedResizePresentation.webview.left !== presentation.webview.left ||
    repeatedResizePresentation.webview.top !== presentation.webview.top
  ) {
    failures.push(
      `repeating an oversized resize preserves the guest offset: before ${JSON.stringify(presentation.webview)}, after ${JSON.stringify(repeatedResizePresentation.webview)}`,
    );
  }
  await callBrowserTool(client, "browser_resize", { browserId, ...requestedViewport });

  await selectDeviceSize(page, "Responsive");
  const responsiveViewport = await readViewport(client, browserId);

  await originalDeck.getByTestId(`workspace-tab-agent_${callerAgentId}`).click();
  await page.waitForTimeout(500);
  try {
    await callBrowserTool(client, "browser_screenshot", { browserId });
  } catch (error) {
    failures.push(`inactive browser remains captureable: ${String(error)}`);
  }
  recordViewportMismatch(
    failures,
    "inactive responsive browser returns to the resident viewport (delta 143)",
    await readViewport(client, browserId),
    { width: 1280, height: 800 },
  );
  const focusContinuitySentinel = "preserve-browser-document-across-focus";
  await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: `() => {
      globalThis.__paseoFocusContinuity = ${JSON.stringify(focusContinuitySentinel)};
      globalThis.__paseoViewportTransitions = [{ width: innerWidth, height: innerHeight }];
      addEventListener('resize', () => {
        globalThis.__paseoViewportTransitions.push({ width: innerWidth, height: innerHeight });
      });
      return globalThis.__paseoFocusContinuity;
    }`,
  });
  await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!webview) throw new Error(`Browser webview ${id} was unavailable`);
    const events = [];
    globalThis.__paseoBrowserReactivationEvents = events;
    for (const name of [
      "did-start-loading",
      "did-navigate-in-page",
      "load-commit",
      "did-stop-loading",
    ]) {
      webview.addEventListener(name, (event) => {
        events.push({
          name,
          url: event.url ?? null,
          isMainFrame: event.isMainFrame ?? null,
        });
      });
    }
  }, browserId);

  await originalDeck.getByTestId(`workspace-tab-browser_${browserId}`).click();
  await page.waitForFunction(
    ({ id, webContentsId }) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      return (
        webview?.parentElement?.getAttribute("data-paseo-browser-surface") === id &&
        webview.parentElement.style.pointerEvents === "auto" &&
        webview.getWebContentsId() === webContentsId
      );
    },
    { id: browserId, webContentsId: firstGuest.webContentsId },
    { timeout: timeoutMs },
  );
  await page.waitForTimeout(1_500);
  const reactivationEvents = await page.evaluate(
    () => globalThis.__paseoBrowserReactivationEvents ?? [],
  );
  const unexpectedReactivationCommits = reactivationEvents.filter(
    (event) => event.name === "did-navigate-in-page" || event.name === "load-commit",
  );
  assert(
    unexpectedReactivationCommits.length === 0,
    `responsive browser reactivation committed the current document: ${JSON.stringify(unexpectedReactivationCommits)}`,
  );
  const viewportTransitionsResult = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => globalThis.__paseoViewportTransitions ?? []",
  });
  const viewportTransitions = JSON.parse(viewportTransitionsResult.resultJson);
  const collapsedViewport = viewportTransitions.find(
    (viewport) => viewport.width <= 1 || viewport.height <= 1,
  );
  assert(
    collapsedViewport === undefined,
    `responsive browser reactivation collapsed the guest viewport: ${JSON.stringify(viewportTransitions)}`,
  );
  const continuityResult = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => globalThis.__paseoFocusContinuity ?? null",
  });
  const continuityValue = JSON.parse(continuityResult.resultJson);
  if (continuityValue !== focusContinuitySentinel) {
    failures.push(
      `focusing the browser tab preserves the current document: expected ${JSON.stringify(focusContinuitySentinel)}, received ${JSON.stringify(continuityValue)}`,
    );
  }

  for (const workspaceId of workspaceIds.slice(1)) {
    await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceId}`).click();
    await page
      .getByTestId(`workspace-deck-entry-${serverId}:${workspaceId}`)
      .waitFor({ state: "visible" });
  }

  await page.waitForFunction(
    ({ id, previousWebContentsId }) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      return (
        webview?.parentElement?.getAttribute("data-paseo-browser-surface") === id &&
        webview.parentElement.style.width === "1px" &&
        typeof webview.getWebContentsId === "function" &&
        webview.getWebContentsId() === previousWebContentsId
      );
    },
    { id: browserId, previousWebContentsId: firstGuest.webContentsId },
    { timeout: timeoutMs },
  );
  const parkedGuest = await readGuest(page, browserId);
  assert(parkedGuest, "Browser guest was not parked after workspace eviction");

  const listed = await callBrowserTool(client, "browser_list_tabs");
  assert(
    listed.tabs.some((tab) => tab.browserId === browserId),
    "browser_list_tabs lost the original tab after workspace eviction",
  );

  const snapshot = await callBrowserTool(client, "browser_snapshot", { browserId });
  const ref = snapshot.snapshot.match(/button "Bridge target" \[(?:[^\]]* )?ref=(@e\d+)\]/)?.[1];
  assert(ref, `browser_snapshot did not expose the target button: ${snapshot.snapshot}`);

  const clicked = await callBrowserTool(client, "browser_click", { browserId, ref });
  assert(
    clicked.browserId === browserId && clicked.ref === ref,
    "browser_click targeted another tab",
  );
  await callBrowserTool(client, "browser_wait", {
    browserId,
    text: "Clicked",
    timeoutMs: 5_000,
  });

  await originalWorkspaceRow.click();
  await originalDeck.getByTestId(`workspace-tab-browser_${browserId}`).click();
  await page.waitForFunction(
    ({ id, webContentsId }) => {
      const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
      return (
        webview?.parentElement?.getAttribute("data-paseo-browser-surface") === id &&
        webview.parentElement.style.pointerEvents === "auto" &&
        webview.getWebContentsId() === webContentsId
      );
    },
    { id: browserId, webContentsId: firstGuest.webContentsId },
    { timeout: timeoutMs },
  );
  recordViewportMismatch(
    failures,
    "browser viewport survives workspace eviction and reattachment",
    await readViewport(client, browserId),
    responsiveViewport,
  );

  const annotateButton = originalDeck.getByRole("button", { name: "Annotate element" });
  await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement)) throw new Error(`Browser webview ${id} was unavailable`);
    globalThis.__paseoOriginalIsLoadingDescriptor = Object.getOwnPropertyDescriptor(
      webview,
      "isLoading",
    );
    Object.defineProperty(webview, "isLoading", {
      configurable: true,
      value: () => true,
    });
  }, browserId);
  await annotateButton.click();
  await page.waitForTimeout(100);
  assert(
    !(await originalDeck.getByRole("button", { name: "Cancel element selector" }).isVisible()),
    "Element selector started while the guest reported a genuine load",
  );
  const selectorDuringLoad = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => Boolean(globalThis.__paseoSelector)",
  });
  assert(
    JSON.parse(selectorDuringLoad.resultJson) === false,
    "Selector injected while the guest reported a genuine load",
  );
  assert(
    await page.getByText("Wait for the page to finish loading").isVisible(),
    "Element selector loading failure was not visible",
  );
  await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement)) throw new Error(`Browser webview ${id} was unavailable`);
    const descriptor = globalThis.__paseoOriginalIsLoadingDescriptor;
    if (descriptor) Object.defineProperty(webview, "isLoading", descriptor);
    else delete webview.isLoading;
    delete globalThis.__paseoOriginalIsLoadingDescriptor;
  }, browserId);

  const readyStateResult = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => document.readyState",
  });
  assert(
    JSON.parse(readyStateResult.resultJson) === "complete",
    "Local browser document did not finish loading",
  );
  // Reproduce the report's mismatch: the guest is complete, but the pane's
  // last loading signal says it is not ready.
  await page.evaluate((id) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${id}"]`);
    if (!(webview instanceof HTMLElement)) {
      throw new Error(`Browser webview ${id} was unavailable`);
    }
    webview.dispatchEvent(new Event("did-start-loading"));
  }, browserId);

  await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: `() => {
      globalThis.__paseoSelectorTargetActivated = false;
      globalThis.__paseoSelectorCaptureActivated = false;
      const target = document.querySelector("#bridge-target");
      target.addEventListener("click", () => {
        globalThis.__paseoSelectorTargetActivated = true;
      });
      document.addEventListener("click", () => {
        globalThis.__paseoSelectorCaptureActivated = true;
      }, true);
      const overlay = document.createElement("div");
      overlay.id = "selector-pointer-events-overlay";
      overlay.style.position = "fixed";
      overlay.style.inset = "0";
      overlay.style.pointerEvents = "none";
      document.body.appendChild(overlay);
      return true;
    }`,
  });

  await annotateButton.click();
  assert(
    await waitForGuestSelector(client, browserId),
    "Loaded local browser did not become ready for element annotation",
  );
  await page.screenshot({ path: path.join(artifactDir, "local-page-annotate-selector.png") });
  await clickGuestElement(page, client, browserId, "#bridge-target");
  const annotationInput = page.getByRole("textbox", {
    name: "Message to the agent about this element…",
  });
  await annotationInput.waitFor({ state: "attached", timeout: 5_000 });
  const annotationPresentation = await annotationInput.evaluate((input) => {
    const rect = input.getBoundingClientRect();
    const centerTarget = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      visible:
        rect.width > 0 &&
        rect.height > 0 &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight &&
        getComputedStyle(input).visibility !== "hidden",
      targetTag: centerTarget instanceof Element ? centerTarget.tagName : null,
      targetInsideInput: input === centerTarget || input.contains(centerTarget),
    };
  });
  assert(
    annotationPresentation.visible,
    `Browser annotation input has no visible bounds: ${JSON.stringify(annotationPresentation)}`,
  );
  assert(
    annotationPresentation.targetInsideInput,
    `Browser surface covers the annotation input: ${JSON.stringify(annotationPresentation)}`,
  );
  const selectorSideEffects = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: `() => ({
      target: Boolean(globalThis.__paseoSelectorTargetActivated),
      capture: Boolean(globalThis.__paseoSelectorCaptureActivated)
    })`,
  });
  assert(
    selectorSideEffects.resultJson === '{"target":false,"capture":false}',
    `Element selector leaked page actions: ${selectorSideEffects.resultJson}`,
  );
  await annotationInput.fill("Visible annotation");
  const attachButton = page.getByRole("button", { name: "Attach" });
  await attachButton.waitFor({ state: "visible", timeout: 5_000 });
  await page.waitForFunction(
    (button) => button?.getAttribute("aria-busy") !== "true" && !button?.hasAttribute("disabled"),
    await attachButton.elementHandle(),
    { timeout: 5_000 },
  );
  await attachButton.click();
  await annotationInput.waitFor({ state: "detached", timeout: 5_000 });

  await delay(10_000);
  const screenshotButton = originalDeck.getByRole("button", { name: "Screenshot element" });
  await screenshotButton.click();
  assert(
    await waitForGuestSelector(client, browserId),
    "Loaded local browser did not become ready for element screenshots",
  );
  await delay(20_500);
  const selectorAfterPriorTimeout = await callBrowserTool(client, "browser_evaluate", {
    browserId,
    function: "() => Boolean(globalThis.__paseoSelector)",
  });
  if (JSON.parse(selectorAfterPriorTimeout.resultJson) !== true) {
    failures.push("a previous selector timeout does not destroy the current selector session");
  }
  await page.screenshot({ path: path.join(artifactDir, "local-page-screenshot-selector.png") });
  await originalDeck.getByRole("button", { name: "Cancel element selector" }).click();

  if (failures.length > 0) {
    throw new Error(`Browser viewport regressions:\n- ${failures.join("\n- ")}`);
  }

  return {
    browserId,
    originalWebContentsId: firstGuest.webContentsId,
    finalWebContentsId: parkedGuest.webContentsId,
    viewport: "passed",
    guestFocus: "passed",
    crossSessionFocus: "passed",
    overlayPlane: "passed",
    inactiveCapture: "passed",
    list: "passed",
    snapshot: "passed",
    click: "passed",
    localPageSelectors: "passed",
    popupTargets: popupReport,
  };
}

// Delta 93: a dialog on a tab a person uses shows only inside that tab's pane. Another workspace
// shows nothing of it, and its composer keeps focus and takes typing while the dialog waits.
async function readPageDialogCard(page) {
  return await page.evaluate(() => {
    const card = document.querySelector('[data-testid="browser-page-dialog"]');
    if (!(card instanceof HTMLElement)) return null;
    const rect = card.getBoundingClientRect();
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const hit = document.elementFromPoint(center.x, center.y);
    return {
      rect: {
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        right: Math.round(rect.right),
        bottom: Math.round(rect.bottom),
      },
      visibleAtCenter: hit !== null && card.contains(hit),
      text: card.innerText,
    };
  });
}

async function readClipRect(page, browserId) {
  return await page.evaluate((id) => {
    const clip = document.querySelector(`[data-testid="browser-webview-clip-${id}"]`);
    if (!(clip instanceof HTMLElement)) return null;
    const rect = clip.getBoundingClientRect();
    return {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
    };
  }, browserId);
}

async function runPageDialogSurfaceRegression({ page, serverId, targetUrl, artifactDir }) {
  const fixtureUrl = new URL("/dialog-fixture", targetUrl).toString();
  const [workspaceA, workspaceB] = workspaceIds;
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceA}`).click();
  const deckA = page.getByTestId(`workspace-deck-entry-${serverId}:${workspaceA}`);
  await deckA.waitFor({ state: "visible", timeout: timeoutMs });

  // A person opens a browser tab and types the address: no agent touches this tab.
  await deckA.getByTestId("workspace-header-menu-trigger").click();
  await page.getByTestId("workspace-header-new-browser").click();
  const urlInput = deckA.getByRole("textbox", { name: "Browser URL" }).last();
  await urlInput.click();
  await urlInput.fill(fixtureUrl);
  await urlInput.press("Enter");
  const browserId = await page.waitForFunction(
    (url) => {
      for (const webview of document.querySelectorAll("[data-paseo-browser-id]")) {
        if (typeof webview.getURL === "function" && webview.getURL() === url) {
          return webview.getAttribute("data-paseo-browser-id");
        }
      }
      return null;
    },
    fixtureUrl,
    { timeout: timeoutMs },
  );
  const id = await browserId.jsonValue();

  await page.getByTestId("browser-page-dialog").waitFor({ state: "attached", timeout: 10_000 });
  await page.waitForFunction(
    () => {
      const card = document.querySelector('[data-testid="browser-page-dialog"]');
      if (!(card instanceof HTMLElement)) return false;
      const rect = card.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit !== null && card.contains(hit);
    },
    null,
    { timeout: 10_000 },
  );
  const shown = await readPageDialogCard(page);
  const clip = await readClipRect(page, id);
  await page.screenshot({ path: path.join(artifactDir, "page-dialog-in-pane.png") });
  assert(shown?.text.includes("Human confirm?"), `Dialog card text: ${JSON.stringify(shown)}`);
  assert(
    clip &&
      shown.rect.left >= clip.left &&
      shown.rect.right <= clip.right &&
      shown.rect.top >= clip.top &&
      shown.rect.bottom <= clip.bottom,
    `Dialog card is not inside its tab's pane: ${JSON.stringify({ card: shown, clip })}`,
  );

  // Another workspace: nothing of the dialog, and its composer keeps focus and takes typing.
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceB}`).click();
  const deckB = page.getByTestId(`workspace-deck-entry-${serverId}:${workspaceB}`);
  await deckB.waitFor({ state: "visible", timeout: timeoutMs });
  const composer = page.locator("textarea[data-composer-input]").filter({ visible: true }).first();
  await composer.waitFor({ state: "visible", timeout: timeoutMs });
  await composer.click();
  const typed = "typing while a page dialog waits elsewhere";
  await page.keyboard.type(typed);
  await delay(500);
  const away = await readPageDialogCard(page);
  const composerState = await composer.evaluate((input) => ({
    value: input.value,
    focused: document.activeElement === input,
  }));
  await page.screenshot({ path: path.join(artifactDir, "page-dialog-other-workspace.png") });
  assert(
    !away?.visibleAtCenter,
    `Dialog card shows over another workspace: ${JSON.stringify(away)}`,
  );
  assert(
    composerState.focused && composerState.value.includes(typed),
    `Composer lost focus or typing while a page dialog waited: ${JSON.stringify(composerState)}`,
  );
  await composer.fill("");

  // Back to the tab: the card is there again, and answering it reaches the page.
  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceA}`).click();
  await deckA.waitFor({ state: "visible", timeout: timeoutMs });
  await page.waitForFunction(
    () => {
      const card = document.querySelector('[data-testid="browser-page-dialog"]');
      if (!(card instanceof HTMLElement)) return false;
      const rect = card.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit !== null && card.contains(hit);
    },
    null,
    { timeout: 10_000 },
  );
  await page.getByTestId("browser-page-dialog").getByRole("button", { name: "OK" }).click();
  await page.getByTestId("browser-page-dialog").waitFor({ state: "detached", timeout: 10_000 });
  const answer = await page.evaluate(async (browserIdValue) => {
    const webview = document.querySelector(`[data-paseo-browser-id="${browserIdValue}"]`);
    return webview && typeof webview.executeJavaScript === "function"
      ? await webview.executeJavaScript("window.__answer")
      : null;
  }, id);
  assert(answer === true, `The page did not get the person's OK: ${JSON.stringify(answer)}`);
  return { browserId: id, card: shown.rect, clip, composer: composerState, answer };
}

// Delta 98: an agent opens two tabs, a person shows one of them, and the agent is archived. Only
// the tab no person saw is closed; it lands in the workspace's recently closed list and reopens at
// its URL from the new-tab menu. Every other agent in this run stays active and under 24 hours
// idle, so none of their tabs qualify.
/** The text a tool answers with, whether it succeeded or not. */
async function browserToolText(client, name, args) {
  const result = await client.callTool({ name, args });
  return result.content.map((part) => part.text ?? "").join("\n");
}

function refInSnapshot(text, line) {
  const ref = new RegExp(`${line}[^\\n]*ref=(@(?:f\\d+)?e\\d+)`).exec(text)?.[1];
  assert(ref, `No ref for ${line} in:\n${text}`);
  return ref;
}

/** Connects as an agent the daemon started does: with the URL and token it handed that agent. */
async function connectAsAgentItself(daemonPort, paseoHome) {
  await createCallerAgent(daemonPort, workspaceIds[0], {
    provider: "mcp-config/none",
    settings: {},
  });
  const configPath = agentMcpConfigPath(paseoHome);
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(configPath)) {
    assert(Date.now() < deadline, "The daemon gave its agent no MCP servers");
    await delay(100);
  }
  const server = JSON.parse(fs.readFileSync(configPath, "utf8")).find((entry) => entry.url);
  assert(server, "The daemon gave its agent no HTTP MCP server");
  return experimental_createMCPClient({
    transport: new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: {
        headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
      },
    }),
  });
}

/** Delta 176: an agent is never told something worked, or shown an old page as the new one. */
async function runBrowserTruthRegression({ client, agentItself, targetUrl }) {
  const { browserId } = await callBrowserTool(client, "browser_new_tab", {
    url: `${targetUrl}changing-form`,
  });
  const tab = { browserId };
  await callBrowserTool(client, "browser_wait", { ...tab, load: "load" });
  const report = {};
  const submits = () => evaluateJson(client, browserId, "() => window.__submits ?? 0");
  let page = await browserToolText(client, "browser_snapshot", tab);
  const send = { ...tab, ref: refInSnapshot(page, 'button "Send"') };

  // A call the input schema refuses counts as failed for the calls behind it.
  const [upload, submit] = await Promise.all([
    client.callTool({
      name: "browser_upload",
      args: { ...tab, ref: refInSnapshot(page, 'textbox "File"') },
    }),
    browserToolText(client, "browser_click", send),
  ]);
  report.refusedUpload = upload.content[0].text;
  report.submitBehindIt = submit;
  assert(upload.isError === true, `The upload was not refused: ${JSON.stringify(upload)}`);
  assert(submit.startsWith("Not executed:"), `The submit ran: ${submit}`);
  assert((await submits()) === 0, "A submit behind a refused upload went through");
  await callBrowserTool(client, "browser_click", send);
  assert((await submits()) === 1, "The next turn's submit did not run once");

  // The page puts the choice back; the agent itself is told what the field shows.
  const menu = { ...tab, ref: refInSnapshot(page, 'combobox "Menu'), value: "Why" };
  report.selectPutBack = await browserToolText(agentItself, "browser_select", menu);
  assert(
    report.selectPutBack.includes('the page changed the field afterwards: it now shows "Ex"'),
    `The undone choice is not told: ${report.selectPutBack}`,
  );
  const hiddenSelect = await browserToolText(client, "browser_select", menu);
  assert(
    hiddenSelect.includes("the page changed the field afterwards.") &&
      !hiddenSelect.includes('"Ex"'),
    `The undone choice shows a value to a credential tool: ${hiddenSelect}`,
  );

  // The page formats what is typed: shown to the agent itself, never to anyone else.
  const phone = { ...tab, ref: refInSnapshot(page, 'textbox "Phone"') };
  const amount = { ...tab, ref: refInSnapshot(page, 'textbox "Amount"') };
  const formatted = {};
  for (const [name, writer] of Object.entries({ agentItself, client })) {
    await callBrowserTool(writer, "browser_fill", { ...phone, value: "01012345678" });
    await callBrowserTool(writer, "browser_fill", { ...amount, value: "" });
    await callBrowserTool(writer, "browser_type", { ...amount, text: "1000" });
    page = await browserToolText(writer, "browser_snapshot", tab);
    formatted[name] = page.split("\n").filter((line) => /textbox "(Phone|Amount)"/.test(line));
  }
  report.formatted = formatted;
  assert(
    formatted.agentItself[0]?.includes('value="010-1234-5678"') &&
      formatted.agentItself[1]?.includes('value="1,000"'),
    `Formatted values are not shown to the agent: ${JSON.stringify(formatted)}`,
  );
  assert(
    formatted.client.length === 2 &&
      formatted.client.every((line) => line.includes("filled=true") && !line.includes("value=")),
    `A credential tool's formatted value is shown: ${JSON.stringify(formatted)}`,
  );

  // How a navigation a click started ended, and what the read behind it saw.
  const linksUrl = `${targetUrl}links?refusedPort=${await reservePort()}`;
  const clickLink = async (name) => {
    await callBrowserTool(client, "browser_navigate", { ...tab, url: linksUrl });
    const links = await browserToolText(client, "browser_snapshot", tab);
    const [click, read] = await Promise.all([
      browserToolText(client, "browser_click", {
        ...tab,
        ref: refInSnapshot(links, `link "${name}"`),
      }),
      browserToolText(client, "browser_read", tab),
    ]);
    return { click, readOldPage: read.includes("Links page") };
  };
  const PREVIOUS = "the tab still shows the previous page";
  const load = { ...tab, load: "load", timeoutMs: 30_000 };
  report.late = await clickLink("Late page");
  assert(
    report.late.click.includes(`has not arrived after 5 s; ${PREVIOUS}`) && report.late.readOldPage,
    `A pending navigation is not told: ${JSON.stringify(report.late)}`,
  );
  await callBrowserTool(client, "browser_wait", load);
  page = await browserToolText(client, "browser_read", tab);
  assert(page.includes("Order late"), `The advised wait ended on the previous page:\n${page}`);

  report.lateNoContent = await clickLink("Late no content");
  report.waitWithoutPage = await browserToolText(client, "browser_wait", load);
  assert(
    report.waitWithoutPage.includes(`ended without a new page`),
    `The advised wait reported a load that never came: ${report.waitWithoutPage}`,
  );
  for (const name of ["No content", "File"]) {
    const ended = await clickLink(name);
    report[name] = ended;
    assert(
      ended.click.includes("ended without a new page (a download or an empty answer)") &&
        ended.readOldPage,
      `A navigation without a page is not told (${name}): ${JSON.stringify(ended)}`,
    );
  }
  const download = await callBrowserTool(client, "browser_wait", { ...tab, download: true });
  fs.rmSync(download.download.path);
  report.refused = await clickLink("Refused");
  assert(
    report.refused.click.includes("ERR_CONNECTION_REFUSED") && !report.refused.readOldPage,
    `A failed navigation is not told: ${JSON.stringify(report.refused)}`,
  );

  // The tab is closed while a command runs on it.
  await callBrowserTool(client, "browser_navigate", { ...tab, url: linksUrl });
  const waiting = client.callTool({
    name: "browser_wait",
    args: { ...tab, text: "Never", timeoutMs: 20_000 },
  });
  await delay(400);
  await callBrowserTool(client, "browser_close_tab", tab);
  const closed = await waiting;
  report.closedDuringWait = closed.structuredContent.error;
  assert(
    report.closedDuringWait?.code === "browser_tab_not_found" &&
      closed.content[0].text.startsWith("The tab was closed while this command ran."),
    `A wait on a closed tab answered: ${JSON.stringify(closed)}`,
  );
  return report;
}

/** Delta 175: calls of one turn run in issued order, choices are truthful, values stay private. */
async function runBrowserCallOrderRegression({ client, daemonPort, workspaceId, targetUrl }) {
  const rounds = 20;
  const { browserId } = await callBrowserTool(client, "browser_new_tab", {
    url: `${targetUrl}order?page=home`,
  });
  const tab = { browserId };
  const report = { rounds, staleAfterNavigate: 0, staleAfterClick: 0, stale: [] };
  // How long each call took tells a read that ran first from one that saw an old page.
  const timedText = async (name, args) => {
    const startedAt = performance.now();
    const text = await browserToolText(client, name, args);
    return { text, ms: Math.round(performance.now() - startedAt) };
  };
  const noteStale = (first, second) =>
    report.stale.push({
      ms: [first.ms, second.ms],
      first: first.text.slice(0, 160),
      second: second.text.slice(0, 160),
    });

  for (let round = 0; round < rounds; round += 1) {
    const page = `n${round}`;
    const [navigated, snapshot] = await Promise.all([
      timedText("browser_navigate", { ...tab, url: `${targetUrl}order?page=${page}` }),
      timedText("browser_snapshot", tab),
    ]);
    if (!snapshot.text.includes(`Order ${page}`)) {
      report.staleAfterNavigate += 1;
      noteStale(navigated, snapshot);
    }
    const ref = refInSnapshot(
      await browserToolText(client, "browser_snapshot", tab),
      'link "Details"',
    );
    const [clicked, read] = await Promise.all([
      timedText("browser_click", { ...tab, ref }),
      timedText("browser_read", tab),
    ]);
    if (!read.text.includes("Order details")) {
      report.staleAfterClick += 1;
      noteStale(clicked, read);
    }
  }
  assert(
    report.staleAfterNavigate === 0 && report.staleAfterClick === 0,
    `Same-turn reads saw the old page: ${JSON.stringify(report)}`,
  );

  // A snapshot sent the moment a tab opens never throws.
  report.snapshotRightAfterOpen = 0;
  for (let round = 0; round < rounds; round += 1) {
    const opened = await callBrowserTool(client, "browser_new_tab", {
      url: `${targetUrl}order?page=fresh${round}`,
    });
    const [snapshot, found] = await Promise.all([
      client.callTool({ name: "browser_snapshot", args: { browserId: opened.browserId } }),
      client.callTool({
        name: "browser_find",
        args: { browserId: opened.browserId, role: "heading" },
      }),
    ]);
    if (snapshot.structuredContent?.ok && found.structuredContent?.ok) {
      report.snapshotRightAfterOpen += 1;
    }
    await callBrowserTool(client, "browser_close_tab", { browserId: opened.browserId });
  }
  assert(report.snapshotRightAfterOpen === rounds, `Snapshot failed: ${JSON.stringify(report)}`);

  await callBrowserTool(client, "browser_navigate", { ...tab, url: `${targetUrl}order-form` });
  await callBrowserTool(client, "browser_wait", { ...tab, settled: true });
  let page = await browserToolText(client, "browser_snapshot", tab);
  const country = refInSnapshot(page, 'combobox "Country');
  const send = refInSnapshot(page, 'button "Send"');
  const bank = refInSnapshot(page, 'combobox "Bank');
  const key = refInSnapshot(page, 'textbox "API key"');
  const email = refInSnapshot(page, 'textbox "Email"');
  assert(!page.includes("prefilled-secret"), `A prefilled value is shown:\n${page}`);
  const formState = () =>
    evaluateJson(
      client,
      browserId,
      "() => ({ country: document.querySelector('#country').value, submits: window.__submits ?? 0 })",
    );

  await callBrowserTool(client, "browser_select", { ...tab, ref: country, value: "south korea" });
  assert((await formState()).country === "KR", "Selecting by label did not choose the option");
  const [refused, submit] = await Promise.all([
    browserToolText(client, "browser_select", { ...tab, ref: country, value: "Nonsense" }),
    browserToolText(client, "browser_click", { ...tab, ref: send }),
  ]);
  report.refusedSelect = refused;
  report.droppedSubmit = submit;
  assert(refused.includes('"United States" value="US"'), `The options are not listed: ${refused}`);
  assert(submit.startsWith("Not executed:"), `The submit ran: ${submit}`);
  let state = await formState();
  assert(state.country === "KR" && state.submits === 0, `Form changed: ${JSON.stringify(state)}`);
  // Stragglers of the same turn, and then the next turn.
  for (const ms of [1, 10, 30]) {
    const failing = browserToolText(client, "browser_select", { ...tab, ref: country, value: "?" });
    await delay(ms);
    const late = await browserToolText(client, "browser_click", { ...tab, ref: send });
    await failing;
    assert(late.startsWith("Not executed:"), `A submit ${ms} ms later ran: ${late}`);
  }
  await callBrowserTool(client, "browser_click", { ...tab, ref: send });
  state = await formState();
  assert(state.submits === 1, `The next turn's submit did not run once: ${JSON.stringify(state)}`);

  // Inside a cross-origin iframe.
  await callBrowserTool(client, "browser_select", { ...tab, ref: bank, value: "Second Bank" });
  const bankRefused = await browserToolText(client, "browser_select", {
    ...tab,
    ref: bank,
    value: "Third Bank",
  });
  assert(bankRefused.includes('"First Bank" value="1"'), `Bank options missing: ${bankRefused}`);

  // This client is not an agent's own connection, like the credential tools: what it writes is
  // never shown.
  await callBrowserTool(client, "browser_fill", { ...tab, ref: key, value: "stored-secret" });
  await callBrowserTool(client, "browser_type", { ...tab, ref: email, text: "typed-secret" });
  page = await browserToolText(client, "browser_snapshot", tab);
  assert(
    !page.includes("stored-secret") && !page.includes("typed-secret"),
    `A credential tool's value is shown:\n${page}`,
  );
  assert(/textbox "API key" \[filled=true/.test(page), `The key is not marked filled:\n${page}`);
  report.formSnapshot = page.split("\n").filter((line) => /textbox|combobox/.test(line));

  // The phone's input reaches a tab while an agent's wait is pending on it.
  const phone = new DaemonClient({
    url: `ws://127.0.0.1:${daemonPort}/ws`,
    clientId: `phone-${Date.now()}`,
    clientType: "cli",
    webSocketFactory: (url, options) => new WebSocket(url, { headers: options?.headers }),
  });
  await phone.connect();
  try {
    await evaluateJson(
      client,
      browserId,
      "() => { document.querySelector('#email').focus(); return true; }",
    );
    const waiting = browserToolText(client, "browser_wait", {
      ...tab,
      text: "Never",
      timeoutMs: 4000,
    });
    await delay(200);
    const startedAt = Date.now();
    const typed = await phone.sendBrowserRemoteInput({
      browserId,
      workspaceId,
      input: { kind: "text", text: "p" },
    });
    report.phoneInputMs = Date.now() - startedAt;
    assert(typed.ok, `Phone input failed: ${JSON.stringify(typed)}`);
    assert(report.phoneInputMs < 2_000, `Phone input waited: ${report.phoneInputMs}ms`);
    await waiting;
  } finally {
    await phone.close();
  }
  await callBrowserTool(client, "browser_close_tab", tab);
  return report;
}

function autoCloseLogLines(artifactDir, action) {
  const log = fs.readFileSync(path.join(artifactDir, "desktop.log"), "utf8");
  return log.split(`[browser-auto-close] ${action}`).slice(1);
}

async function runAgentTabAutoCloseRegression({
  page,
  serverId,
  daemonPort,
  targetUrl,
  artifactDir,
}) {
  const workspaceId = workspaceIds[0];
  const agentId = await createCallerAgent(daemonPort, workspaceId);
  const transport = new StreamableHTTPClientTransport(
    new URL(
      `http://127.0.0.1:${daemonPort}/mcp/agents?callerAgentId=${encodeURIComponent(agentId)}`,
    ),
  );
  const agentClient = await experimental_createMCPClient({ transport });
  let shown;
  let unseen;
  let kept;
  try {
    shown = (await callBrowserTool(agentClient, "browser_new_tab", { url: `${targetUrl}shown` }))
      .browserId;
    unseen = (await callBrowserTool(agentClient, "browser_new_tab", { url: `${targetUrl}unseen` }))
      .browserId;
    // The agent's own typing must not keep its tab (delta 175).
    await callBrowserTool(agentClient, "browser_wait", { browserId: unseen, load: "load" });
    const unseenSnapshot = await browserToolText(agentClient, "browser_snapshot", {
      browserId: unseen,
    });
    await callBrowserTool(agentClient, "browser_type", {
      browserId: unseen,
      ref: refInSnapshot(unseenSnapshot, 'textbox "Typing target"'),
      text: "typed by the agent",
    });
    kept = (
      await callBrowserTool(agentClient, "browser_new_tab", {
        url: `${targetUrl}kept`,
        keepOpen: "Report for the user",
      })
    ).browserId;
  } finally {
    await agentClient.close();
  }

  await page.getByTestId(`sidebar-workspace-row-${serverId}:${workspaceId}`).click();
  const deck = page.getByTestId(`workspace-deck-entry-${serverId}:${workspaceId}`);
  await deck.waitFor({ state: "visible", timeout: timeoutMs });
  // A person looks at one tab, then moves on to the agent's tab.
  await deck.getByTestId(`workspace-tab-browser_${shown}`).click();
  await page.waitForFunction(
    (id) => document.querySelector(`[data-testid="browser-webview-clip-${id}"]`) !== null,
    shown,
    { timeout: timeoutMs },
  );
  await delay(500);
  await deck.getByTestId(`workspace-tab-agent_${agentId}`).click();

  const root = await experimental_createMCPClient({
    transport: new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${daemonPort}/mcp/agents`),
    ),
  });
  try {
    const archived = await root.callTool({ name: "archive_agent", args: { agentId } });
    assert(
      archived.structuredContent?.success === true,
      `archive_agent failed: ${JSON.stringify(archived)}`,
    );
  } finally {
    await root.close();
  }

  // Delta 175: the unmarked tab closes soon after the archive; the marked one keeps its grace.
  const archivedAt = Date.now();
  const isClosed = (browserId) =>
    autoCloseLogLines(artifactDir, "closed").some((chunk) =>
      chunk.slice(0, 400).includes(browserId),
    );
  while (!isClosed(unseen)) {
    assert(Date.now() - archivedAt < 60_000, `The unseen agent tab ${unseen} was never closed`);
    await delay(250);
  }
  const closedAfterMs = Date.now() - archivedAt;
  assert(!isClosed(kept), `The marked tab ${kept} closed with the unmarked one`);
  while (!isClosed(kept)) {
    assert(
      Date.now() - archivedAt < AUTO_CLOSE_ARCHIVED_GRACE_MS + 60_000,
      `The marked tab ${kept} outlived its grace`,
    );
    await delay(250);
  }
  const keptClosedAfterMs = Date.now() - archivedAt;
  // A few more sweeps: the shown tab must stay.
  await delay(AUTO_CLOSE_SWEEP_MS + 2_000);
  const closedLines = autoCloseLogLines(artifactDir, "closed");
  assert(
    !closedLines.some((chunk) => chunk.slice(0, 400).includes(shown)),
    `A tab a person had on screen was closed: ${shown}`,
  );
  assert(
    (await deck.getByTestId(`workspace-tab-browser_${unseen}`).count()) === 0,
    "The closed tab is still in the workspace tab row",
  );
  assert(
    (await deck.getByTestId(`workspace-tab-browser_${shown}`).count()) === 1,
    "The tab a person saw is gone from the workspace tab row",
  );

  // Reopen it from the new-tab menu's recently closed section.
  const browserTabsBefore = await deck.locator('[data-testid^="workspace-tab-browser_"]').count();
  await deck.getByTestId("workspace-new-tab-menu-trigger").first().click();
  await page.getByTestId(`workspace-new-tab-menu-reopen-${unseen}`).click();
  await page.waitForFunction(
    (url) => {
      for (const webview of document.querySelectorAll("[data-paseo-browser-id]")) {
        if (typeof webview.getURL === "function" && webview.getURL() === url) return true;
      }
      return false;
    },
    `${targetUrl}unseen`,
    { timeout: timeoutMs },
  );
  const browserTabsAfter = await deck.locator('[data-testid^="workspace-tab-browser_"]').count();
  assert(
    browserTabsAfter === browserTabsBefore + 1,
    `Reopening added ${browserTabsAfter - browserTabsBefore} tabs`,
  );
  return {
    agentId,
    shown,
    unseen,
    kept,
    closedAfterMs,
    keptClosedAfterMs,
    closedLines: closedLines.length,
    browserTabsAfter,
  };
}

// One plain CDP session on the app renderer only. Playwright attaches to every new page with
// DevTools focus emulation, a visible capture that would keep a parked popup painting by itself,
// so the delta 107 phase runs after Playwright has disconnected and reads the host through this.
async function openHostCdpSession(cdpPort, expoPort) {
  const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
  const host = targets.find(
    (target) => target.type === "page" && target.url.includes(`localhost:${expoPort}`),
  );
  assert(host?.webSocketDebuggerUrl, `App renderer CDP target missing: ${JSON.stringify(targets)}`);
  const socket = new WebSocket(host.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
    else waiter.resolve(message.result);
  });
  const evaluate = async (expression) => {
    nextId += 1;
    const id = nextId;
    const result = await new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(
        JSON.stringify({
          id,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }),
      );
    });
    return result.result?.value;
  };
  return { evaluate, close: () => socket.close() };
}

async function evaluateJson(client, browserId, fn) {
  const evaluated = await callBrowserTool(client, "browser_evaluate", { browserId, function: fn });
  return JSON.parse(evaluated.resultJson);
}

const COUNT_FRAMES_FOR_2S = `() => new Promise((resolve) => {
  let frames = 0;
  const frame = () => { frames++; requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
  setTimeout(() => resolve({ frames, visibility: document.visibilityState }), 2000);
})`;

/** An agent clicks "Sign in"; the parked popup's rAF callback must reach the opener and close it. */
async function runOAuthRoundTrip(client, targetUrl, label) {
  const created = await callBrowserTool(client, "browser_new_tab", {
    url: new URL("/oauth-opener", targetUrl).toString(),
  });
  const openerId = created.browserId;
  // browser_new_tab answers before the first page loads (delta 123).
  await callBrowserTool(client, "browser_wait", {
    browserId: openerId,
    text: "Sign in with popup",
  });
  const button = await callBrowserTool(client, "browser_find", {
    browserId: openerId,
    role: "button",
    name: "Sign in with popup",
  });
  const ref = button.matches?.[0]?.ref;
  assert(ref, `${label}: sign-in button missing: ${JSON.stringify(button)}`);
  await callBrowserTool(client, "browser_click", { browserId: openerId, ref });
  const deadline = Date.now() + 5_000;
  let state;
  while (Date.now() < deadline) {
    state = await evaluateJson(client, openerId, "() => window.__oauth");
    if (state.closedAt !== null && state.messageAt !== null) break;
    await delay(100);
  }
  const messageMs = state.messageAt === null ? null : state.messageAt - state.openedAt;
  const closedMs = state.closedAt === null ? null : state.closedAt - state.openedAt;
  assert(
    messageMs !== null && messageMs <= 2_000 && state.message?.token === "raf-callback",
    `${label}: the parked popup's requestAnimationFrame callback never reached its opener: ${JSON.stringify(state)}`,
  );
  assert(
    closedMs !== null && closedMs <= 2_000,
    `${label}: the parked popup did not close itself within 2 s: ${JSON.stringify(state)}`,
  );
  const openerFrames = await evaluateJson(client, openerId, COUNT_FRAMES_FOR_2S);
  await callBrowserTool(client, "browser_close_tab", { browserId: openerId });
  return { messageMs, closedMs, openerFrames };
}

// Delta 107: a popup Daseo parks (agent-opened, or in a workspace that is not in front) renders
// like a background page that is being captured, keeps the user's focus where it was, and stops
// rendering once the tab lifecycle lets it idle.
async function runParkedPopupFrameRegression({
  cdpPort,
  expoPort,
  client,
  backgroundClient,
  targetUrl,
  artifactDir,
}) {
  const host = await openHostCdpSession(cdpPort, expoPort);
  try {
    await host.evaluate(`(() => {
      const input = document.createElement("input");
      input.id = "parked-popup-focus-sentinel";
      input.value = "keep-parked-popup-focus";
      input.style.position = "fixed";
      input.style.left = "8px";
      input.style.bottom = "40px";
      input.style.zIndex = "100000";
      document.body.appendChild(input);
      input.focus();
      return document.activeElement === input;
    })()`);
    const hostFocusKept = async () =>
      await host.evaluate(
        `document.activeElement?.id === "parked-popup-focus-sentinel" && document.activeElement.value === "keep-parked-popup-focus"`,
      );

    const foreground = await runOAuthRoundTrip(client, targetUrl, "Foreground workspace");
    assert(await hostFocusKept(), "A parked sign-in popup took the user's host input focus");
    const background = await runOAuthRoundTrip(backgroundClient, targetUrl, "Background workspace");
    assert(await hostFocusKept(), "A background workspace sign-in popup took host focus");
    // The opener is a root agent tab in a workspace that is not in front: it renders as well.
    assert(
      background.openerFrames.frames > 30,
      `A background workspace agent tab rendered no frames: ${JSON.stringify(background.openerFrames)}`,
    );

    const opener = await callBrowserTool(client, "browser_new_tab", { url: targetUrl });
    await callBrowserTool(client, "browser_evaluate", {
      browserId: opener.browserId,
      function:
        "() => Boolean(window.__framesPopup = window.open('/frames-popup', 'frames-popup', 'width=480,height=360'))",
    });
    const { popups } = await waitForPopupTabs(client, opener.browserId, 1);
    const framesPopup = popups[0];
    assert(framesPopup?.isActive === false, "The frames popup was presented instead of parked");
    const parkedFrames = await evaluateJson(client, framesPopup.browserId, COUNT_FRAMES_FOR_2S);
    assert(
      parkedFrames.frames > 60 && parkedFrames.visibility === "visible",
      `A parked popup rendered too few frames in 2 s: ${JSON.stringify(parkedFrames)}`,
    );
    assert(await hostFocusKept(), "Rendering a parked popup took host focus");

    // Left alone, it throttles and then freezes on the shortened lifecycle of this run; its own
    // longest frame gap shows it stopped rendering, and the next command wakes it again.
    await evaluateJson(
      client,
      framesPopup.browserId,
      "() => { window.__maxFrameGapMs = 0; return true; }",
    );
    const freezes = await waitForLifecycleFreeze(artifactDir, framesPopup.browserId, 0);
    await delay(1_500);
    const idle = await evaluateJson(
      client,
      framesPopup.browserId,
      // The gap still open when the wake lands counts too: no frame may have run since.
      "() => ({ maxFrameGapMs: Math.round(Math.max(window.__maxFrameGapMs, performance.now() - window.__lastFrameAt)) })",
    );
    assert(
      idle.maxFrameGapMs >= 1_000,
      `An idle parked popup kept rendering after the lifecycle froze it: ${JSON.stringify(idle)}`,
    );
    const wokenFrames = await evaluateJson(client, framesPopup.browserId, COUNT_FRAMES_FOR_2S);
    assert(
      wokenFrames.frames > 60,
      `A woken parked popup did not render again: ${JSON.stringify(wokenFrames)}`,
    );
    assert(await hostFocusKept(), "Waking a parked popup took host focus");

    await callBrowserTool(client, "browser_close_tab", { browserId: framesPopup.browserId });
    await callBrowserTool(client, "browser_close_tab", { browserId: opener.browserId });
    await host.evaluate(`document.querySelector("#parked-popup-focus-sentinel")?.remove(); true`);
    return {
      foreground: { messageMs: foreground.messageMs, closedMs: foreground.closedMs },
      background: {
        messageMs: background.messageMs,
        closedMs: background.closedMs,
        openerFrames2s: background.openerFrames.frames,
      },
      parkedFrames2s: parkedFrames.frames,
      idleMaxFrameGapMs: idle.maxFrameGapMs,
      freezes,
      wokenFrames2s: wokenFrames.frames,
    };
  } finally {
    host.close();
  }
}

async function main() {
  const artifactDir =
    process.env.PASEO_DESKTOP_BROWSER_E2E_ARTIFACT_DIR ??
    fs.mkdtempSync(path.join(os.tmpdir(), "paseo-desktop-browser-e2e-artifacts-"));
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-desktop-browser-e2e-"));
  fs.mkdirSync(artifactDir, { recursive: true });
  const paseoHome = path.join(runtimeDir, "paseo-home");
  const userData = path.join(runtimeDir, "electron-user-data");
  const workspaceRoot = path.join(runtimeDir, "workspaces");
  fs.mkdirSync(paseoHome, { recursive: true });
  // Delta 98: agent-tab auto-close on for this run (it ships in rehearsal).
  writeJson(path.join(userData, "desktop-settings.json"), {
    version: 1,
    settings: { browser: { autoCloseAgentTabs: "on" } },
  });

  const [daemonPort, expoPort, cdpPort, inspectorPort] = await Promise.all([
    reservePort(),
    reservePort(),
    reservePort(),
    reservePort(),
  ]);
  const listen = `127.0.0.1:${daemonPort}`;
  seedPaseoHome(paseoHome, listen, workspaceRoot);
  const target = await startTargetPage();
  const children = [];
  let browser = null;
  let client = null;
  let backgroundClient = null;

  try {
    const commonEnv = {
      ...process.env,
      PASEO_HOME: paseoHome,
      PASEO_LISTEN: listen,
      PASEO_DAEMON_ENDPOINT: `localhost:${daemonPort}`,
      PASEO_CORS_ORIGINS: "*",
      PASEO_LOCAL_SPEECH_AUTO_DOWNLOAD: "0",
      PASEO_DICTATION_ENABLED: "0",
      PASEO_VOICE_MODE_ENABLED: "0",
      FORCE_COLOR: "0",
      NO_COLOR: "1",
    };
    const daemon = spawnLogged(
      "daemon",
      process.execPath,
      ["--import", "tsx", path.join(rootDir, "packages/server/scripts/dev-runner.ts")],
      { cwd: rootDir, env: { ...commonEnv, PASEO_NODE_ENV: "development" } },
      artifactDir,
    );
    children.push(daemon.child);
    await waitForPort(daemonPort, "daemon", daemon);

    const desktopArgs = [
      process.execPath,
      devRunner,
      `--inspect=127.0.0.1:${inspectorPort}`,
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    ];
    const desktopCommand = process.platform === "linux" ? "xvfb-run" : desktopArgs.shift();
    const desktopCommandArgs =
      process.platform === "linux"
        ? ["-a", "--server-args=-screen 0 1280x800x24", ...desktopArgs]
        : desktopArgs;
    const desktop = spawnLogged(
      "desktop",
      desktopCommand,
      desktopCommandArgs,
      {
        cwd: rootDir,
        env: {
          ...commonEnv,
          EXPO_PORT: String(expoPort),
          EXPO_DEV_URL: `http://localhost:${expoPort}`,
          PASEO_ELECTRON_REMOTE_DEBUGGING_PORT: String(cdpPort),
          PASEO_ELECTRON_USER_DATA_DIR: userData,
          PASEO_ELECTRON_FLAGS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}`,
          PASEO_BROWSER_TAB_LIFECYCLE_MS: `${LIFECYCLE_THROTTLE_MS},${LIFECYCLE_FREEZE_MS}`,
          PASEO_BROWSER_AUTO_CLOSE_SWEEP_MS: `${AUTO_CLOSE_SWEEP_MS},${AUTO_CLOSE_ARCHIVED_GRACE_MS}`,
        },
      },
      artifactDir,
    );
    children.push(desktop.child);
    await waitForPort(cdpPort, "Electron CDP", desktop);
    await waitForAppTarget(cdpPort, expoPort);

    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    for (const context of browser.contexts()) {
      const observeElectronHandledDialog = (targetPage) => {
        // Daseo's page-dialog owner answers every page dialog (delta 93). A Playwright page with
        // no dialog listener auto-dismisses dialogs over its own DevTools session, behind that
        // owner's back; an observer that does nothing turns that off.
        targetPage.on("dialog", () => {});
      };
      context.on("page", observeElectronHandledDialog);
      for (const targetPage of context.pages()) observeElectronHandledDialog(targetPage);
    }
    const page = await waitForAppPage(browser, expoPort);
    const status = await waitForDesktopStatus(page);

    const serveFile = process.env.PASEO_DESKTOP_BROWSER_E2E_SERVE_FILE;
    if (!serveFile) await runAppearanceFontSizeRegression(page);

    const callerAgentId = await createCallerAgent(daemonPort);
    const transport = new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${daemonPort}/mcp/agents?callerAgentId=${encodeURIComponent(callerAgentId)}`,
      ),
    );
    client = await experimental_createMCPClient({ transport });
    const backgroundCallerAgentId = await createCallerAgent(daemonPort, workspaceIds[1]);
    const backgroundTransport = new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${daemonPort}/mcp/agents?callerAgentId=${encodeURIComponent(backgroundCallerAgentId)}`,
      ),
    );
    backgroundClient = await experimental_createMCPClient({ transport: backgroundTransport });
    const checkRealClicks = async () =>
      runRealClickRegression({
        page,
        client,
        call: (name, args) => callBrowserTool(client, name, args),
        serverId: status.serverId,
        targetUrl: target.url,
        artifactDir,
        inspectorPort,
        browserWorkspaceId: workspaceIds[0],
        callerAgentId,
        typingAgent: { workspaceId: workspaceIds[1], agentId: backgroundCallerAgentId },
        workspaceDir: path.join(workspaceRoot, "workspace-1"),
      });
    // The app and its daemon alone, for a driver of one's own: it writes where they are to this file
    // and runs until the file is deleted.
    if (serveFile) {
      writeJson(serveFile, {
        mcpUrl: `http://127.0.0.1:${daemonPort}/mcp/agents?callerAgentId=${encodeURIComponent(callerAgentId)}`,
        otherAgentMcpUrl: `http://127.0.0.1:${daemonPort}/mcp/agents?callerAgentId=${encodeURIComponent(await createCallerAgent(daemonPort))}`,
        cdpPort,
        inspectorPort,
        expoPort,
        serverId: status.serverId,
        workspaceDir: path.join(workspaceRoot, "workspace-1"),
        artifactDir,
        desktopPid: desktop.child.pid,
      });
      // Playwright's sessions hold every page it attached to as visibly captured.
      await browser.close();
      browser = null;
      while (fs.existsSync(serveFile)) await delay(500);
      return;
    }
    const checkPictures = async () =>
      runPictureRegression({
        page,
        client,
        call: (name, args) => callBrowserTool(client, name, args),
        serverId: status.serverId,
        targetUrl: target.url,
        inspectorPort,
        browserWorkspaceId: workspaceIds[0],
      });
    // One part alone, for work on it: PASEO_DESKTOP_BROWSER_E2E_ONLY=pictures or real-clicks.
    if (process.env.PASEO_DESKTOP_BROWSER_E2E_ONLY === "pictures") {
      const pictures = await checkPictures();
      writeJson(path.join(artifactDir, "result.json"), { pictures });
      console.log(`Picture regression passed: ${JSON.stringify(pictures)}`);
      return;
    }
    if (process.env.PASEO_DESKTOP_BROWSER_E2E_ONLY === "real-clicks") {
      const realClicks = await checkRealClicks();
      writeJson(path.join(artifactDir, "result.json"), { realClicks });
      console.log(`Real click regression passed: ${JSON.stringify(realClicks)}`);
      return;
    }
    const report = await runRegression({
      page,
      client,
      backgroundClient,
      serverId: status.serverId,
      targetUrl: target.url,
      callerAgentId,
      artifactDir,
    });
    report.callOrder = await runBrowserCallOrderRegression({
      client,
      daemonPort,
      workspaceId: workspaceIds[0],
      targetUrl: target.url,
    });
    report.pictures = await checkPictures();
    console.log(`Picture regression passed: ${JSON.stringify(report.pictures)}`);
    report.realClicks = await checkRealClicks();
    console.log(`Real click regression passed: ${JSON.stringify(report.realClicks)}`);
    console.log(`Browser call order regression passed: ${JSON.stringify(report.callOrder)}`);
    const agentItself = await connectAsAgentItself(daemonPort, paseoHome);
    try {
      report.truth = await runBrowserTruthRegression({
        client,
        agentItself,
        targetUrl: target.url,
      });
    } finally {
      await agentItself.close();
    }
    console.log(`Browser truth regression passed: ${JSON.stringify(report.truth)}`);
    report.lifecycle = await runTabLifecycleRegression({
      artifactDir,
      page,
      client,
      workspaceId: workspaceIds[0],
      targetUrl: target.url,
    });
    console.log(`Browser tab lifecycle regression passed: ${JSON.stringify(report.lifecycle)}`);
    report.pageDialog = await runPageDialogSurfaceRegression({
      page,
      serverId: status.serverId,
      targetUrl: target.url,
      artifactDir,
    });
    console.log(`Page dialog surface regression passed: ${JSON.stringify(report.pageDialog)}`);
    report.agentTabAutoClose = await runAgentTabAutoCloseRegression({
      page,
      serverId: status.serverId,
      daemonPort,
      targetUrl: target.url,
      artifactDir,
    });
    console.log(
      `Agent tab auto-close regression passed: ${JSON.stringify(report.agentTabAutoClose)}`,
    );
    // Playwright's sessions hold every page it attached to as visibly captured; drop them first.
    await browser.close();
    browser = null;
    report.parkedPopupFrames = await runParkedPopupFrameRegression({
      cdpPort,
      expoPort,
      client,
      backgroundClient,
      targetUrl: target.url,
      artifactDir,
    });
    console.log(
      `Parked popup frame regression passed: ${JSON.stringify(report.parkedPopupFrames)}`,
    );
    writeJson(path.join(artifactDir, "result.json"), report);
    console.log(
      `Browser desktop browser E2E passed: WebContents ${report.originalWebContentsId} remained ${report.finalWebContentsId}; viewport, inactive capture, cross-session focus continuity, list, snapshot, click, local-page selectors passed.`,
    );
  } catch (error) {
    console.error(`Browser desktop browser E2E failed. Artifacts: ${artifactDir}`);
    console.error(error);
    throw error;
  } finally {
    await backgroundClient?.close().catch(() => undefined);
    await client?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    for (const child of children.toReversed()) stopProcess(child);
    await closeServer(target.server);
    await delay(1_000);
    try {
      fs.rmSync(runtimeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      console.warn(`Failed to remove isolated E2E state ${runtimeDir}`, error);
    }
  }
}

await main();
