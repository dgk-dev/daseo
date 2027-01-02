# Daseo

**Daseo** (= _Do all, seek eternal only_ · initials **dgk** + Paseo) is David-Daniel Kang's
personal fork of [Paseo](https://github.com/getpaseo/paseo), built and shipped as his own
Mac app and Android APK. Logo: **DΛ**.

This file is the fork's source of truth. Daseo is an independent product, not a tracking
fork: since 2026-09-06 it no longer merges upstream `main` wholesale. When asked to "apply
Paseo updates to Daseo", review upstream commits individually and adopt only those that
solve a real Daseo problem without a trade-off (see "Upstream adoption policy" below), keep
every delta listed below working, ship every release as a Mac and Android pair (see "Product
version policy"), and update this file if the delta set or the adoption log changes.

## Identity

|              | Paseo (upstream)                 | Daseo (this fork)                                                       |
| ------------ | -------------------------------- | ----------------------------------------------------------------------- |
| Repo         | `getpaseo/paseo`                 | `dgk-dev/daseo`, branch `main`                                          |
| Mac app      | Paseo.app (App Store / releases) | `/Applications/Daseo.app`, stable locally signed Daseo SemVer build     |
| Android      | `sh.paseo` (Play)                | `sh.paseo.dgk` ("Daseo"), matching product SemVer, parallel-installable |
| Display name | Paseo                            | Daseo (display only)                                                    |

Every product name a person reads says Daseo: app i18n values in all locales, hard-coded
app, CLI, and desktop messages, help text, toasts, and the macOS About panel. Cheap names a
person or agent types follow: the CLI is `daseo` (help, usage, and hints say `daseo ...`), and
`paseo` stays a working alias because stored schedule prompts, pi-local scripts, and runbooks
call it; the installer puts both in `~/.local/bin`, and an older install that has only `paseo`
gains `daseo` on the next app start. The bundled skills are `daseo`, `daseo-help`,
`daseo-plugin`, `daseo-advisor`, `daseo-committee`, and `daseo-handoff`; the skills sync
installs them and retires the six old `paseo*` directories that carry its own
`.paseo-managed-files.json`, keeping any file a person added or edited. **Deliberately
unchanged** to stay upstream-compatible and preserve state: internal identifiers
(`productName`, `app.name`, `CFBundleName`, Electron userData path, `~/.paseo`, `PASEO_*`, Mac
bundle IDs, launchd labels, "Paseo Helper" bundles, URL scheme `paseo://`, `paseo.json`,
`@getpaseo/*` package names, code symbols and file names, i18n keys, storage keys, the `paseo`
MCP server and `paseo_*` tool names, `<paseo-system>`, protocol names), links and references to upstream Paseo and its Hub service, and the design-system
structure. Daseo UI text may stay English. The Android personal variant is the deliberate
exception: it uses `sh.paseo.dgk` for parallel install.

## Fork deltas (must survive upstream merges)

1. **Remote browser streaming to mobile** — daemon `BrowserStreamHub` fans CDP screencast
   frames (binary opcode `0x20`) from the Electron browser host to mobile watchers over the
   relay; tap/two-axis-scroll/text/key/navigate inputs map back through trusted CDP. CDP ACKs
   cap the producer at the mobile-requested frame interval, server backpressure preserves only
   the latest frame, and static/navigation fallback captures prevent a blank or stale first
   paint. Each pane has an independent viewer ID and workspace-scoped control path; hidden or
   backgrounded panes unsubscribe, frame sequence rejects stale delivery, and failed startup
   uses bounded backoff before exposing a manual Retry control while retaining the last frame.
   The phone draws frames with expo-image so the shown frame stays until the next is decoded
   (delta 90). Feature flag `serverInfo.features.browserRemoteStream`. Key files:
   `packages/protocol/src/binary-frames/browser-stream.ts`,
   `packages/server/src/server/browser-tools/stream-hub.ts`,
   `packages/desktop/src/features/browser-automation/{screencast,stream-input}.ts`,
   `packages/app/src/desktop/browser/pane/index.tsx`, `remote-stream-watch.ts`,
   `remote-stream-frame.tsx`, and `remote-stream-retry.ts` (native viewer).
2. **Bidirectional browser workspace sync** — `browser.remote.open/list/close` RPCs let
   phones open real desktop tabs, continuously discover tabs created by Mac UI or agent
   browser tools, refresh URL/title/navigation/loading state, and close the authoritative
   Mac tab. The desktop workspace layout—not only currently mounted webviews—is the tab-list
   SSOT; listing answers from the persisted layout and browser store without starting any guest,
   and the first command aimed at a tab with no guest creates that one guest and waits for its
   registration (delta 33).
   Newly discovered browsers sit directly after the current mobile tab in host order. Desktop
   active-browser state seeds an otherwise empty mobile selection, but subsequent mobile tab
   choices remain local so background refresh cannot pull an open agent back to a browser. Mobile
   viewers reconcile on focus and every two seconds; transient disconnects or host hydration
   preserve local viewers. Workspace
   header ⋯ menu, tabs-row ∨ menu, and pinned globe launcher expose `New browser` when the feature
   flag is on. Key files: `packages/app/src/screens/workspace/workspace-screen.tsx`,
   `packages/app/src/desktop/browser/automation/handler.ts`, `resident-webviews.ts`, and
   `remote-tabs-sync.ts`.
3. **Rebranding** — display text, the `daseo` command (with the `paseo` alias), and the
   bundled skill names say Daseo while state-bearing identifiers stay Paseo (the rule and its
   lists are in Identity above); a new user-facing string, i18n value, or CLI hint names Daseo
   or `daseo`, and an upstream merge that adds "Paseo" or a `paseo ...` hint to one is renamed
   in the merge. The rule covers what agents read, because they repeat the name to the user:
   MCP and browser tool descriptions, injected prompts, and daemon and CLI messages say Daseo,
   and a chat tool row that shows the raw `mcp__paseo` proxy name displays `mcp__daseo`
   (`packages/protocol/src/tool-call-display.ts`; stored names stay; shipped in 0.5.172, Android
   APK from 7874500f and Mac from fe563780, the Mac activating at the idle swap). Process titles such as
   `Paseo Voice` stay because daemon recovery and crash reports match them. The command names live in
   `packages/desktop/src/integrations/cli-install/links.ts`, the desktop shim is
   `packages/desktop/bin/daseo` with `paseo` forwarding to it, the npm package maps both names
   to the same entry, and the skill rename map
   is `packages/desktop/src/integrations/skills/renamed-skills.ts`. The sole DΛ
   geometry source is
   `packages/app/assets/brand/daseo-mark.svg`; `npm run brand:generate` deterministically owns
   the generated React Native path module plus native, PWA/status, notification, splash, macOS,
   Linux, and Windows image derivatives. `npm run brand:check`, the pre-commit hook, and desktop
   build reject manual drift. Android personal variant name "Daseo" (`packages/app/app.config.js`),
   Mac window-title display
   name (`packages/desktop/src/main.ts`), quiet theme-derived project fallback icons in
   `packages/app/src/components/project-icon-view.tsx` that reserve color for operational
   status, square graphite user prompt panels in `packages/app/src/components/message.tsx`, and
   a Composer with a compact monochrome stop control in `packages/app/src/composer/` (a top rule
   only since delta 53)
   that preserves shared layout, touch targets, and readability. Packaging uses the safe post-build Info.plist patch at
   `packages/desktop/scripts/daseo-app-package.mjs` plus the outer `Daseo.app` rename. The patch
   keeps `CFBundleName=Paseo`; Electron uses that internal product name to locate the
   unchanged `Paseo Helper.app` bundles.
4. **Daseo theme** — monotone graphite dark variant registered in
   `packages/app/src/styles/theme.ts` (`darkDaseoTheme`) and selectable in appearance
   settings on desktop and mobile.
5. **Provider-neutral completed-turn disclosure** — completed turns show the user prompt and
   every provider-authored `final_answer`, while thought/tool/todo/activity/compaction and explicit
   `commentary` fold behind one expandable "Worked for …" row. The optional phase follows Codex's
   official `commentary | final_answer` contract through Pi/Codex live events, history, coalescing,
   protocol validation, canonical projection, replica cache, and rendering. Providers that never
   sign a phase (Claude through the Pi bridge) get `final_answer` derived from Pi's `stop`
   reason on the completed message, so an answer the model finished on its own stays visible
   when a queued follow-up (background fetch notification, steer) wakes it again in the same
   turn; `toolUse` narration stays phase-less and folds. Fully phase-less streams retain the
   legacy final-suffix fallback. Expansion restores the original stream items and order
   losslessly. Claude, Codex/ChatGPT, Grok-through-Pi, OpenCode, and other providers share the same
   UI contract; `blockGroupId` is used when available but never required. Active,
   partial/detached, permission-blocked, failed, and canceled turns stay open, while error and
   failed/canceled tool rows remain visible. Terminal outcomes survive canonical hydration, and
   provider message identity preserves manual expansion across renderer-row changes. A summary row
   never hides more of the answer than it leaves visible: a folded assistant answer that is
   substantive on its own and longer than everything still on screen is revealed. The answer is
   weighed as one logical message (its `blockGroupId` rows, or adjacent rows), because live
   streaming promotes each markdown block to its own row and every paragraph of a long answer can
   sit under the threshold; hydrated history merges them back. That guard exists
   because phase metadata is only as good as its source — codex gets commentary/final_answer from
   the model, while pi derives it from stopReason, so an answer written just before one last tool
   call is untagged and would otherwise fold behind a two-line sign-off. The projection
   also spans the settled/live buffer boundary. Key files: `packages/protocol/src/agent-types.ts`,
   `packages/server/src/server/agent/providers/{codex-app-server-agent,pi/agent}.ts`,
   `packages/app/src/agent-stream/collapsed-work.ts`, `view.tsx`, `collapsed-work-row.tsx`, and
   `packages/app/src/types/stream.ts`.
   Since delta 183 a message sent into the turn starts a part of its own, with its own row.
6. **Independent Android push notifications** — the personal Android variant gets a native
   FCM device token instead of depending on upstream's Expo project; the Mac daemon sends
   agent-finished and permission-request notifications through FCM HTTP v1. Key files:
   `packages/app/src/push-notifications/internal/subscriptions.ts`,
   `packages/server/src/server/push/fcm-service.ts`, and `packages/app/app.config.js`.
   Runtime credentials are intentionally outside git: Android config at
   `packages/app/.secrets/google-services.personal.json`; sender service account at
   `~/.paseo/daseo-fcm-service-account.json` (mode 0600). Firebase project: `daseo-push`.
7. **Model/abort robustness patches** — replacement-model catalog probe skip, aborted-turn
   cancellation normalization (`packages/server/src/server/agent/provider-registry.ts`,
   `providers/pi/agent.ts`), send-gate fix and native combobox placement
   (`packages/app/src/provider-selection/provider-selection.ts`,
   `components/ui/combobox.tsx`).
8. **Fold- and CJK-safe mobile UX** — unfolded Fold/tablet sidebar controls stay above the
   Android navigation inset (`packages/app/src/components/left-sidebar.tsx`), and so does the New
   workspace intro form's composer: it carries the bottom safe-area inset on its
   keyboard-translated column on every width, like the workspace composer
   (`panels/agent-panel.tsx`, `composer/draft/workspace-tab.tsx`); it used to add the inset only
   below the `md` breakpoint, so the unfolded Fold 7 (about 874 dp wide) put its send row under the
   navigation bar (`packages/app/src/screens/new-workspace-screen.tsx`). Markdown
   headings use token-proportional line heights plus full-width wrapping containers and a CJK
   keep-all leaf policy, so multi-line Korean and large-font text measures its complete height
   instead of clipping (`packages/app/src/styles/markdown-styles.ts` and
   `components/markdown/heading-style.ts`).
9. **Project-scoped empty workspace auto-create** — `/new` launched from a project creates an
   empty local workspace immediately, allowing browser/terminal use before an agent starts. The
   callers are the sidebar project rows, the global New workspace action with an active workspace,
   and Add project (directory search, new directory, GitHub clone), so a newly added project opens
   with one empty workspace in the normal composer instead of the intro form (owner, 2026-11-29);
   an untouched empty workspace is still deleted on leave. Global with no active workspace,
   worktree preference, fork, unsupported-daemon, and failure paths retain the intro fallback. Archiving
   the active workspace never enters this creation path: Daseo selects an existing workspace in
   the same project or leaves the main pane empty when none remains. Key files:
   `packages/app/src/screens/new-workspace-auto-create.ts`, `new-workspace-screen.tsx`, and
   `packages/app/src/utils/workspace-archive-navigation.ts`.
10. **MCP era-negotiation compatibility** — MCP 2.x Pi clients probe with the forward-dated
    `server/discover` method before falling back to the bundled MCP 1.x SDK. Daseo recognizes
    that exact probe and returns the expected legacy signal without logging it as a daemon error;
    forward-dated `initialize` requests can still negotiate the daemon's latest supported version,
    while unknown established requests remain strict. Key files:
    `packages/server/src/server/agent-mcp-protocol.ts` and `bootstrap.ts`.
11. **Relay close-race hardening** — when a superseded mobile relay socket enters `CLOSING`
    between the send readiness check and callback, its final frame is dropped as normal disconnect
    control flow instead of surfacing a false daemon `Client error`. Failures on sockets that are
    still open remain strict. Key file: `packages/server/src/server/relay-transport.ts`.
12. **Provider-native active-turn steering** — ordinary prompts sent while a supported agent is
    running join that exact turn instead of canceling and replacing it. Codex uses `turn/steer`
    with the native expected turn id, Pi uses RPC `streamingBehavior: "steer"` and waits for
    `agent_settled`, and Claude pushes a priority-`next` SDK user message. Capability negotiation
    keeps unsupported or older providers on the queue/replacement fallback without model-specific
    branches. An active-turn command is durably admitted before the daemon waits for native steering,
    so Pi compaction never holds the client RPC open. Desktop and mobile keep every durably admitted
    prompt visible even if client liveness misclassified it as non-steering, reconcile receipts with
    bounded backoff, and reject interrupted receipts after daemon restart unless canonical history
    proves delivery. Pi cannot settle a turn while native steering acknowledgement is pending, and a
    terminal event racing after provider acknowledgement cannot discard the accepted prompt. Explicit
    queued messages and terminal rejections retain their recovery controls. Steering identity survives
    optimistic UI, canonical echo, cache, history, and completed-work folding, with a subtle
    user-message marker. Key files:
    `packages/server/src/server/{session,agent/agent-prompt,agent/agent-manager}.ts`,
    `packages/server/src/server/agent/providers/{codex-app-server-agent,claude/agent,pi/agent}.ts`,
    `packages/app/src/composer/`, `packages/app/src/runtime/host-runtime.ts`, and
    `packages/app/src/types/stream.ts`.
13. **Stable local macOS signing** — Mac builds must be signed with the login-keychain identity
    `Daseo Local Code Signing`, whose stable designated requirement preserves Accessibility,
    Screen Recording, and Full Disk Access grants across local rebuilds. The private key and trust
    record stay outside git. `packages/desktop/scripts/daseo-code-sign.mjs` fails closed when the
    identity is absent; never substitute ad-hoc (`codesign --sign -`) signing because its changing
    cdhash makes macOS treat every Daseo update as a new privacy subject.
14. **Workspace-owned in-browser popups** — Electron adopts Chromium's original popup
    `WebContents` into a workspace/browser target graph instead of showing an OS child window.
    OAuth, POST, named-window reuse, direct opener relationships, recursive popups,
    `postMessage`, and `window.close()` retain browser semantics. Background and agent-created
    targets stay in non-focusable native parking windows with paintable viewports. That window
    gives no frames of its own once a view was hidden, and Electron's "throttling off" broke the
    OAuth return to the opener's site, so a parked popup renders through a DevTools focus emulation
    hold while it is awake and never has background throttling turned off (delta 107); users see them
    inside the opener browser, while agents and mobile clients can snapshot, input, debug, stream,
    resize, or close each target by its own browser id. User focus is authoritative: Chromium
    navigation autofocus is disabled for embedded targets, inactive workspaces cannot advertise an
    active browser, only a trusted pointer in the visible interactive pane may claim physical browser
    focus, and hidden retained overlays neither trap nor restore focus over a newer input. Browser
    automation treats physical focus as a main-process lease: CDP pointer presses are allowed only
    when the target is both the workspace's active browser and Electron's focused `WebContents`.
    Background clicks and drags use page-local semantic input, text uses the target
    `WebContents.insertText`, and keys use contained target input, so another workspace cannot blur
    or write into the host Composer. Popup visibility is double-gated: the renderer reports the
    foreground workspace through `setWorkspaceActiveBrowser` (`isForeground`), and the main process
    owns a per-window `unknown | none | workspace` state. Unknown remains fail-open for old renderers;
    explicit none parks every popup; a workspace owner parks all other workspaces. Denied presentation
    intent is retained and reconciled when its workspace becomes foreground, so IPC ordering cannot
    leave a selected popup blank after a workspace switch. Stale false reports cannot override a newer
    owner, and route teardown reports explicit none even when no final background render occurs. Key files:
    `packages/desktop/src/features/browser-webviews/{popup-targets,focus-policy}.ts`,
    `packages/desktop/src/features/browser-automation/{service,focus-isolated-input}.ts`,
    `packages/app/src/desktop/browser/{popup-targets,remote-popup-targets,focus-policy}.ts`, and
    `packages/desktop/e2e/browser-tabs.e2e.mjs`.
15. **Image-safe composer delivery** — Mac paste reads Electron's native clipboard image as a
    canonical PNG instead of trusting one Chromium pasteboard flavor, while browser-file fallback
    and native mobile paste remain available. The composer stays non-sendable until asynchronous
    persistence finishes; multi-image persistence rolls back atomically; unreadable, empty, or
    provider-incompatible image bytes fail the send and restore the draft instead of silently
    reaching an agent as text-only. Canonical user rows retain structured context attachments and
    image counts, so authoritative reloads keep attachment-only prompts visible; image bytes remain
    client-local and hydrate as an unavailable-preview placeholder. Desktop selection offers the four
    portable provider formats, and native pick/paste converts other raster formats to PNG. Key files:
    `packages/app/src/{attachments,composer,utils/image-attachments-from-files.ts}` and
    `packages/desktop/src/features/clipboard-image.ts`.
16. **Fork-owned update provenance** — Daseo never follows official Paseo npm or GitHub update
    channels. The Mac packaging step writes `daseo-distribution.json` with the exact source commit,
    product version, and Mac build number, removes `app-update.yml`, and the packaged runtime disables
    Electron auto-update and quit-time installation. The marker is propagated to the bundled daemon,
    which rejects live npm self-update. Daseo upgrades use the stable local signing identity, external
    artifact hashes, an idle gate, and explicit activation approval.

17. **Pi extension-turn lifecycle** — Pi extensions may wake the agent without a Paseo prompt
    (background web-fetch completions send `triggerTurn` messages) and may keep working after
    `agent_end` (auto-compaction, queued continuations). Every run, including an autonomous one,
    receives a stable provider turn id, so steering, process exit, cancellation, usage, and terminal
    events stay correlated. `agent_settled` is accepted only after the same run's `agent_end` and an
    idle runtime state; the legacy/lost-event fallback also verifies runtime idleness, compaction,
    pending messages, and a quiescence window instead of trusting a timer. Compaction end resumes the
    fallback, and unrelated custom messages cannot complete a user prompt preflight. Key file:
    `packages/server/src/server/agent/providers/pi/agent.ts`.
18. **Native-owned Composer replacement** — Android keeps the IME-friendly uncontrolled Composer,
    but application replacements use the PasteInput Fabric component's event-count-aware native
    command rather than raw `setNativeProps`. Sends, queue clears, autocomplete, restore, and draft
    hydration advance a replacement revision; an exact late pre-replacement IME event is rejected and
    retried after the native event count commits. Composer editing remains disabled until Zustand's
    global draft hydration merge finishes, preventing a cold-start persisted draft from restoring
    stale sent text. Key files: `packages/app/src/components/ui/text-input/`,
    `packages/app/src/composer/`, `packages/app/src/stores/draft-store/`, and
    `patches/@mattermost+react-native-paste-input+2.0.1.patch`.
19. **Provider-gated fast mode control** — the Composer renders a direct lightning toggle on desktop
    and mobile whenever the selected provider/model advertises `fast_mode`; enabled uses a filled
    bolt and disabled uses a slashed bolt in the same monochrome treatment, so state never depends
    on color alone. Native Codex and Claude keep their provider-owned
    implementations. Pi discovers optional model features through the generated integration bridge,
    so Pi Codex can control its request-local priority tier without exposing a false toggle for Fable,
    Grok, DeepSeek, or other models that do not support it. Key files:
    `packages/app/src/{agent-controls,composer/agent-controls}/`,
    `packages/server/src/server/agent/providers/pi/agent.ts`, and the local Pi feature host.
20. **Pi model-selection SSOT plus Daseo launch policy** — Pi runtime discovery remains the model
    capability SSOT, while `~/.pi/agent/settings.json` `enabledModels` is the single visibility,
    ordering, and per-model thinking-default source shared by standalone Pi and Daseo. A temporary
    catalog extension publishes Pi's effective `ctx.scopedModels` after global/project settings and
    trust are resolved; Daseo projects that exact scope onto runtime-discovered capability metadata,
    filters each model to provider-native effort values, removes duplicate aliases, and uses Pi's
    active runtime model as the default. Daseo no longer carries a duplicate model list, model
    default, or thinking map. Generic `selectionPolicy` remains only for product behavior
    such as ignoring sticky preferences, applying each selected model's default effort in new and
    live sessions, and starting Sol Fast off; explicit drafts, resume data, and profiles still win.
    Key files:
    `packages/server/src/server/agent/providers/pi/agent.ts`,
    `packages/app/src/provider-selection/{provider-selection-policy,resolve-agent-form}.ts`, and
    `packages/app/src/hooks/use-draft-agent-features.ts`.
21. **PC-keyboard-aware Composer focus** — macOS uses `Cmd+L` as the primary shortcut, so a PC
    keyboard's physical `Win+L` focuses the Composer when Daseo is frontmost; the local Karabiner
    lock-screen rule explicitly exempts Daseo. `Ctrl+L` remains a Mac/Windows fallback, and both
    chords are disabled while a terminal owns focus to preserve terminal clear-screen behavior.
    The legacy binding id stays stable so existing user overrides survive the migration. Key file:
    `packages/app/src/keyboard/keyboard-shortcuts.ts`.
22. **Model-scoped acknowledged features** — feature preferences are stored by model rather than as
    provider-wide flat state. Live toggles render an optimistic value, reject repeated input while
    pending, persist only after the daemon accepts the runtime mutation, and roll back to canonical
    agent state on failure. Model changes prune unavailable session features; Pi resets Sol Fast to
    its policy default before entering Claude, so no latent Fast value crosses that capability
    boundary. Key files: `packages/app/src/{create-agent-preferences,hooks}/`,
    `packages/app/src/composer/agent-controls/`, and
    `packages/server/src/server/agent/{agent-manager,providers/pi/agent}.ts`.
23. **`/btw` side questions** — `/btw <question>` in the Composer never reaches the agent: it opens
    an adaptive sheet (bottom sheet on phones, card on desktop) whose answer comes from the agent's
    current conversation, never enters its timeline, and does not interrupt a running turn. The
    thread lives in client memory per agent; Clear also clears the host's replay copy, and
    "Continue in a fork" forks the agent into a tab with the exchange pre-filled. The daemon RPC
    `agent.side_question.request/response` (gated by `serverInfo.features.sideQuestion`) reaches Pi
    through the internal `paseo_side_question` extension command, which answers in the background
    because Pi acknowledges a command only when its handler returns. The model call belongs to
    pi-local's side-question extension (`ddgk.pi.side-question-host.v1`): Claude models go to
    pi-claude-bridge's native Claude Code side question (cache-safe, no tools), every other model
    replays the last provider transcript under the same prompt-cache key. Only Pi agents answer;
    other providers report that they do not support side questions. Key files:
    `packages/app/src/side-question/`, `packages/app/src/composer/index.tsx`,
    `packages/app/src/panels/agent-panel.tsx`, `packages/server/src/server/session.ts`, and
    `packages/server/src/server/agent/providers/pi/agent.ts`.
24. **Agent browser-tool accuracy** — from a 2026-09-28 audit of 32,064 browser calls over 60 days
    against Playwright MCP, Chrome DevTools MCP, and agent-browser. `fill`/`select` write through
    the prototype's native `value` setter so React-controlled fields update framework state (a
    direct assignment reported success while React kept the old value). The actionability hit
    test accepts the element's shadow host, ancestors, and associated label (custom checkboxes and
    web components no longer time out as "covered"), refuses clamped points outside the element,
    and names the covering element (`covered by <div#overlay "Cookie banner">`). Host
    `browser_timeout` reasons reach the agent instead of a generic "browser did not respond". The
    ARIA snapshot walks open shadow roots and slots, merges adjacent text runs, and drops a lone
    text child that repeats its node's name. Console levels are named (`error`, not `3`), network
    entries carry `responseStatus`. `browser_wait` pauses on a lone `timeoutMs` and clamps it to
    30s, `browser_scroll` defaults a missing axis to 0, `browser_upload` accepts one path string,
    `browser_logs` clamps `maxEntries`. The Pi MCP config marks the `paseo` server as
    `lifecycle: "eager"` because its per-agent URL never matches pi-mcp-adapter's metadata cache,
    so the lazy default showed "configured but not connected" in 213 sessions and idled out after
    10 minutes. The merged base is `~/.pi/agent/mcp-adapter.json` since pi-mcp-adapter 3.0 (Pi
    0.99's built-in MCP, disabled here, owns `mcp.json`), with `mcp.json` as the fallback. Key files: the `packages/desktop/src/features/browser-automation/` modules
    `actionability`, `aria-snapshot-script`, `snapshot-engine`, `ipc`, and `service`;
    `packages/server/src/server/browser-tools/tools.ts` and `broker.ts`; and
    `packages/server/src/server/agent/providers/pi/agent.ts`. Second pass (0.5.35): snapshot refs
    stay attached to their element for the document's life instead of renumbering from `@e1`, so a
    ref from an older snapshot can no longer hit a same-fingerprint neighbour; `browser_evaluate`
    returns at once when a main-frame navigation destroys the page function (it used to hang 15s
    into a generic timeout) and names a slow function at 14s; `fill` on contenteditable editors
    selects the contents and replaces them with trusted input; `browser_wait` text also matches
    inside open shadow roots; `browser_upload` follows a label's control or the single file input
    inside a button or dropzone; aborted navigations report where the tab ended up; and
    `browser_screenshot` takes an optional `savePath`. Audit pass (0.5.36): adjacent text merges
    only across inline markup, never across block elements (list rows stayed one line in 0.5.35);
    an ancestor at the click point blocks only input delivered at the point (user-focused trusted
    clicks, hover, drag), because focus-isolated events go to the element itself; blocker text is
    shown only when short; contenteditable `fill("")` clears through trusted input; upload also
    finds the single file input inside a label whose control is a button; `savePath` expands `~/`
    and refuses a relative path without a cwd.
25. **Quiet runtime metrics log** — the 30-second `ws_runtime_metrics` window logs at `debug` unless
    it shows trouble: any rejected or unroutable message, 3 or more socket disconnects, a request or
    event-loop stall at the `ws_slow_request` threshold (500 ms), or the final flush at shutdown.
    Upstream logs every window at `info`, which was 93% of daemon log bytes and left about five days
    of history in 10 MB × 5 rotation; in the 2026-09-26~29 logs 1.8% of windows would stay at
    `info`. The in-memory snapshot behind the diagnostics RPC still updates every window. Key file:
    `packages/server/src/server/websocket-server.ts` (`isRuntimeMetricsWindowAnomalous`). Takes
    effect with the next release and daemon restart.
26. **Browser harness details from the Aside comparison** — the trade-off-free parts of a
    2026-09-29 comparison with Aside's browser agent, each from a live measurement:
    - (Reverted by delta 81.) The browser profile session sent a plain Chrome user agent with the
      `Paseo/<version>` and `Electron/<version>` tokens removed; that is what made Cloudflare
      Turnstile loop on 600010. The session's Accept-Language and client-hint headers (delta 65)
      are still set right after `app.whenReady()`.
    - Snapshots mark `focused=true` on the element keyboard input goes to (followed into open
      shadow roots) and `disabled=true` on disabled controls, which still get no ref, so the agent
      sees why a button has none. Key file: `aria-snapshot-script.ts`.
    - A tab-scoped request that is about to time out on a tab that is still loading says so:
      `Tab <id> has been loading <N>s (url: …). The page has not finished loading; …`. Electron's
      `executeJavaScript` waits for the load to stop, so one stuck load (a Cafe24 admin tab loading
      for over 3 minutes) timed out every tab-scoped tool with "did not respond". One second
      before its timeout the broker asks that tab's host through `list_tabs`, which now carries
      `loadingForMs` (and the URL being loaded when none has committed), and `browser_list_tabs`
      shows `loading=<N>s`. Key files: `packages/server/src/server/browser-tools/broker.ts`,
      `packages/desktop/src/features/browser-automation/load-tracker.ts`, and the optional
      `loadingForMs` in `packages/protocol/src/browser-automation/rpc-schemas.ts`.
    - Merged inline text gets a space only where the page has whitespace between the runs. The
      capture records leading/trailing whitespace per text run before trimming, and a
      whitespace-only run separates its neighbours; a page that wraps each character in a span
      (example.com) rendered as `T h i s d o m a i n` before. Key files:
      `aria-snapshot-script.ts` and `snapshot-engine.ts`, tested by running the real capture
      script in jsdom (`aria-snapshot-script.test.ts`).
27. **Same-origin iframes in snapshots and actions** — in 60 days agents reached into
    `iframe.contentDocument` 347 times through `evaluate`/`mcpScript` (Cafe24 cart drawer and
    purchase frames), because the snapshot only counted iframes. The snapshot script now walks a
    same-origin frame's document in place of the `<iframe>` element's children, under the same
    global 1500-node / 500-ref caps, and its refs live in the top window's one registry, so every
    ref tool (click, fill, type, select, hover, drag, upload, keypress, evaluate) works unchanged;
    `browser_wait` text also searches those frames. A frame the page cannot reach renders as one
    node with `cross-origin=true src=…`; one still parsing shows `loading=true`. The match between
    a frame and its element is exact because the walk goes through `contentDocument`: it is null
    exactly when page script is refused (cross-origin or sandboxed), and no name/src/frameToken
    guess is involved (Electron's per-frame `executeJavaScript` was the alternative). Frame nodes
    come from another JS realm, so the scripts use `nodeType` checks and the element's own window
    for styles and events instead of `instanceof`. Actionability returns `point` in the tab
    viewport (for trusted CDP input) and `framePoint` in the element's frame (for focus-isolated
    events), adds each frame's border, padding, and scale on the way out, hit-tests the frame
    element at every level, and treats a frame that is still sliding in as moving. A ref whose
    frame navigated or was removed is stale. Key files: the
    `packages/desktop/src/features/browser-automation/` modules `aria-snapshot-script`,
    `actionability`, `focus-isolated-input`, `snapshot-engine`, and `service`; real-Electron
    coverage in the capture harness `frames-network` group.
28. **`browser_network` request capture** — agents hooked `fetch`/`XMLHttpRequest` by hand 330
    times in 60 days to see a site's own API calls. The tool captures one tab's requests through
    the CDP Network domain: `start` enables it (clearing earlier entries), `list` returns completed
    requests oldest first with a `seq` cursor for `since` plus `urlIncludes`/`method`/
    `resourceType` filters, `stop` disables the domain. Idle tabs pay nothing. Bodies are fetched
    only when asked (`includeBodies`, `includeRequestBodies`): 64 KB per body, 256 KB of response
    bodies per list, binary and evicted bodies named instead of sent. Entries get their `seq` when
    they complete, so a cursor never skips a request that was pending during the previous list;
    the tab keeps the latest 500 (2,000 since delta 99). Request headers drop the ones the browser sets itself;
    `Cookie`, `Set-Cookie`, `Authorization`, and `Proxy-Authorization` values and password or
    one-time-code fields in JSON, form, and multipart bodies read `<redacted>`, so a login filled
    by the credential broker is not exposed through its POST. URL tokens and response bodies stay
    as they are because page script, and so `browser_evaluate`, can read them anyway. The capture
    rides the debugger session screencast, dialogs, and trusted input already share, never
    detaches it, and stops if the debugger detaches. Old apps do not advertise the `network`
    command, so the broker reports it unsupported there. Key files:
    `packages/desktop/src/features/browser-automation/network-capture.ts`, `ipc.ts`, `service.ts`;
    `packages/server/src/server/browser-tools/tools.ts`;
    `packages/protocol/src/browser-automation/rpc-schemas.ts` and `paseo-tool-call-detail.ts`.
29. **Background waits hold "finished"** — since 2026-09-30 pi-local's `wait_for` lets an agent
    register a wait (a command's exit or output lines, or a file), end its turn, and be woken later
    by an extension user message in the `<paseo-system>` envelope (the extension turn of delta 17).
    An agent that ends its turn to wait is not finished, so a delegated implementer no longer tells
    its parent "finished" while its build is still running. The Pi provider reads the count of
    waits that will still wake the agent from `wait_for`/`wait_status`/`wait_cancel` results
    (`details: { wait: true, pending }`) and from the wake envelope's first lines
    (`wait_for: <kind> <wait_id> <status> pending=<N>`, minimum over the lines), and a Pi process
    exit resets it to 0. The manager copies it to `ManagedAgent.pendingBackgroundWaits` (on the
    wire only as delta 30's `backgroundWaits`). While it is above 0, a running→idle
    transition sets no "finished" attention (so no push) and notify-on-finish stays quiet; the
    idle after the last wake turn, or the next state emission once the count is 0, delivers both.
    Errors and permission requests are unaffected, and `lifecycle` is never faked. The hold
    expires 3,660 s after the last registration (`wait_for`'s 3,600 s maximum plus a minute) with
    a `background_wait_hold_expired` warning. Key files:
    `packages/server/src/server/agent/providers/pi/agent.ts` (`readPiWaitToolSignal`,
    `readPiWaitEnvelopePending`), `agent-manager.ts` (`syncBackgroundWaits`,
    `checkAndSetAttention`), `agent-prompt.ts`, and the optional `AgentSession.backgroundWaits` in
    `agent-sdk-types.ts`. Takes effect with the next release and daemon restart.
30. **Background waits look busy, and their wake rows fold** — an agent that ended its turn to wait
    (delta 29) stays `idle`, so Daseo showed it idle, like an agent waiting for the user, and every
    wake arrived as a divider row that never folded. Now the snapshot and agent list item carry
    an optional `backgroundWaits: { pending, labels }` (labels = descriptions of the pending waits,
    newest first, at most 3; ledgered as an optional field older apps strip). The Pi provider keeps
    `wait_id → description` from `wait_for`'s create details (`description`) and drops an entry on
    `wait_cancel`'s `cancelled` ids, on a wake line that ends the wait (`exited`/`timed_out`, or a
    file wait's single `fired`; a command wait's `fired` is one matching line and keeps it), and
    when `pending` reaches 0; it never keeps more labels than `pending`. An expired hold (delta 29)
    omits the field. `deriveAgentStateBucket`/`getAgentStatusPriority` treat `idle` with
    `backgroundWaits.pending > 0` and no permission or error as `running`
    (`isAgentWaitingInBackground`); an unread "finished" does not block it, because delta 29
    sets none while waits are pending, so one seen then is stale (a subagent's interim report
    its lead already read stopped the sidebar spinner while the subagent waited on a build,
    2026-11-10), and it shows again once the waits are gone. So sidebar, tabs, workspace status, the subagent track, the
    command center, and agent sorting show it busy; lifecycle, composer, and queue semantics are
    unchanged. A wake (`<paseo-system>` whose first line is `wait_for: …`) parses as summary kind
    `wait` and renders as one compact line,
    `↳ 대기 완료 · <description> · 종료 N | 조건 일치 | 시간 초과` (info color; warning on
    timeout), still expandable to the full body. In the
    completed-turn projection it is neither a turn boundary nor visible: it folds with that turn's
    tool calls behind the summary row. It stays a real `user_message` in the canonical stream.
    Agent-finished and schedule rows are unchanged. The app shows agent state elsewhere only as
    dot, ring, and icon, so the waiting text lives in the conversation's bottom progress row: an
    idle agent with pending waits shows the spinner and `백그라운드 대기 중 · <newest label> +N`
    below the last answer's actions (`TurnFooter` `backgroundWait`). Delta 180 replaced that text. "Archive finished subagents"
    never counts or archives an idle managed subagent with pending waits, whatever its attention
    state (an old unread "finished" survives a later run). Key files: `packages/protocol/src/agent-state-bucket.ts`,
    `messages.ts` (`AgentBackgroundWaitsPayloadSchema`), `providers/pi/agent.ts`
    (`readPiWaitEnvelope`, `recordBackgroundWaits`), `agent-projections.ts`,
    `packages/app/src/agent-stream/system-notification.ts`, `system-notification-row.tsx`,
    `collapsed-work.ts`, `turn-footer.tsx`, `subagents/archive-finished.ts`. Takes effect with the
    next release and daemon restart.
31. **A wake that needs nothing never becomes the last message** — a wake can land after the
    agent's final answer (the Claude bridge injects it live only while a tool call is pending), and
    the woken turn ended on "No response requested." That line became the last message in the
    conversation, the push body, and a parent's `<agent-response>` for a held notify-on-finish
    (delta 29), in place of the real report (2026-10-01). pi-local's wake footer now asks for
    exactly `[wait noted]` when the wake needs nothing, and `wait_status` settles the completions
    it shows (`details.settled`, read like `wait_cancel`'s `cancelled`), so they do not wake at
    all. `isWaitNotedReply` and `lastAssistantRun` (`packages/protocol/src/wait-noted.ts`) skip
    that reply wherever the daemon picks the last assistant message (`agent-manager.ts`, both
    timeline stores), and `collapseCompletedWorkStream` drops it from the rendered stream, so the
    turn ends on the real answer followed by the one-line wake row. Matching is exact (backticks
    and a trailing period allowed); an answer that mentions the token renders normally. Takes
    effect with the next release and daemon restart.
    Activation also must not kill a real wait: `paseo ls --json` items carry
    `backgroundWaits` (pending count, 0 when none), and the activation script waits while any
    agent has one (90-minute cap), not on shell children of pi, which ordinary bash tool calls
    also are (`packages/cli/src/commands/agent/ls.ts`).
32. **Message times and response boundaries** — from a 2026-10-02 survey of how the open-source
    harnesses separate consecutive assistant messages and show time (Codex TUI, Claude Code
    2.1.285, OpenCode TUI and web, Gemini CLI, Pi, Goose desktop, Zed agent panel, Cline, Roo,
    Continue). Two answers in a row ran together as one block in Daseo, and the time was hidden
    behind hover. What the survey settled: a rule line is reserved for conversation events
    (compaction, interruption, a system prompt) in every GUI harness and none puts one between
    two assistant messages; a response is closed by its own metadata row (Goose: time under each
    message; OpenCode web: agent · model · duration on the last text part); the turn-end line
    shows duration and completion time together, always visible (Codex `Worked for 12s • 3:45 PM`,
    Claude Code `✻ Cooked for 2m 3s · done 3:45 PM`); per-message times are a setting named
    `showMessageTimestamps` in Claude Code (default off, "Stamp each message with its arrival
    time") and a `/timestamps` toggle in the OpenCode TUI (default hide), while the GUI harnesses
    show them always; and the time tiers (today → time, under a week → weekday + time, older →
    date + time) are the ones `formatMessageTimestamp` already had. Daseo now: (a) the turn
    footer reads `Worked for 12s · 3:45 PM` with both parts on screen, and keeps the time when the
    folded "Worked for …" row above the answer already shows the duration; (b) a completed response
    that another visible response follows in the same turn (a wait wake, a steer, a long answer
    kept visible beside its sign-off; since delta 183 also before a message sent into the turn) closes with its own row — copy this message plus its arrival
    time — which is what separates the two (`StreamLayoutItem.responseFooter`, never set between
    blocks of one streamed message or across a tool row); (c) the user prompt's row (time,
    rewind/fork, copy) is on screen once the prompt is delivered. All three rows stay visible on
    desktop, web, and native alike, with no hover or tap reveal and no setting: David-Daniel asked
    on 2026-10-04 for the row to be always on, so the 0.5.40 "Message times" toggle, whose only
    job was choosing between always-on and hover, was removed (a stored value is ignored). Key
    files: `packages/app/src/agent-stream/{layout,turn-footer,view}.ts{,x}` and
    `packages/app/src/components/message.tsx` (`AssistantTurnFooter`, `AssistantResponseBlock`,
    `UserMessage`).

33. **Idle resources step down and wake before use** — from the 2026-10-04 RAM audit of this Mac
    (24 GB, swap 5.5 GB): 38 parked tab renderers held 7.25 GB and about two cores, 13 idle Pi
    processes 3.2 GB, and the daemon heap spiked to 2.6 GB on file-link lookups. The models are
    Edge sleeping tabs and VS Code's retained webviews for tabs, Codex app-server's thread unload
    and OpenCode's instance TTL for agents; Zed's leaked ACP processes are what happens without.
    (a) **Tab lifecycle.** Each browser guest is active (shown in a pane, held by a command,
    capture, or phone stream, or used in the last 2 minutes; background throttling off as before),
    then throttled after 2 unused minutes, then frozen after 15 through CDP
    `Page.setWebLifecycleState frozen`, which stops script and rendering but keeps memory, so page
    state survives and macOS compresses it. Every automation command, capture (including element
    capture), `stream_start`, and pane presentation wakes the tab first: lifecycle `active`, then
    throttling off, because an active page left throttled keeps 1 Hz timers. A phone stream holds
    its tab until `stream_stop`. Loading, audible, downloading, and network-capturing tabs
    throttle but never freeze. A frozen page's WebSockets drop and reconnect on wake, as in any
    frozen Chrome tab. Panes report presentation from `resident-webviews.ts`, the one place guests
    are presented and parked; popups report through their native view, and for a popup "throttling
    off" is its paint hold, never Electron's flag (delta 107). Desktop setting file
    `browser.suspendIdleTabs: false` restores always-active tabs. Discarding tabs (loses state) is
    not done. (b) **Listing starts no guests** (delta 2). (c) **Bounded directory suggestions.**
    Discovery charges a read budget of 60,000 directory entries, cache hits included; a directory
    over 5,000 entries contributes no children; a search rooted at home skips `Library`,
    `Applications`, `Movies`, `Music`, and `Pictures` (browsing `~` and explicit paths still
    reach them). Each session runs one search at a time; a typeahead search supersedes the
    previous one of the same picker, while file-link (suffix) lookups are never cancelled, since
    each click names its own file. Hover prefetch waits for a 300 ms rest and skips while another
    lookup runs. The daemon logs `daemon_heap_high` when heap passes 1 GB. Home-root lookup: 2.7 s
    and 613 MB heap before, 0.65 s and 106 MB after; 8 concurrent lookups ran out of heap before
    and peak at 555 MB after. (d) **Idle agents unload.** After 60 quiet minutes
    (`~/.paseo/config.json` `agents.idleUnloadMinutes`, read at daemon start, 0 turns it off) an
    agent's provider process stops and its in-memory timeline is dropped, but only when it is idle
    with no run, has no pending background wait or permission, is not the target of an active
    schedule or heartbeat nor the child of a running orchestrator, has no child processes under its
    runtime (closing tree-kills them, which would stop a dev server it started), is not internal,
    and has a stored session to resume. The agent stays stored and shown as idle: no closed state
    is broadcast, because "Archive finished" and other client logic treat only `idle` as done. The
    next prompt or send resumes it through `ensureAgentLoaded`, the path every agent takes after a
    daemon restart, with the same timeline epoch and rows (about 1 s for Pi); opening it answers from
    storage first (delta 58). (e) pi-local's
    browser credential broker loads its MCP client on first use (about 34 MB less per Pi). Key
    files: `packages/desktop/src/features/browser-webviews/{lifecycle,index}.ts`,
    `packages/desktop/src/features/browser-automation/{ipc,service}.ts`,
    `packages/app/src/desktop/browser/{resident-webviews,automation/handler}.ts`,
    `packages/server/src/utils/directory-suggestions.ts`,
    `packages/server/src/server/session/files/directory-suggestions-scheduler.ts`,
    `packages/app/src/assistant-file-links/use-file-link.ts`, and
    `packages/server/src/server/agent/{idle-agent-unloader,agent-manager}.ts`.

34. **Read, find, richer waits, and HTTP status in browser tools** — from the 2026-10-05
    Lightpanda comparison and 30 days of browser calls (388 sessions, 5,823 calls through
    `browser_evaluate`): agents scraped page text 664 times, collected links 703 times, read
    `innerText`/`textContent` 2,750 times, searched elements by text 934 times, and wrote 203
    `setTimeout`/promise polling loops beside 1,116 `browser_wait` calls; and `browser_navigate`
    reported success on a 404 page. All four are additions to the `paseo` MCP browser tools
    (reached through the gateway, so their schemas cost no prompt tokens); existing calls
    behave as before. The engine stays Chromium.
    - `browser_read` returns the tab as Markdown. One page-injected script (Readability +
      Turndown with GFM tables, evaluated against a local `module` so nothing lands on
      `window`) works on a copy of the rendered tree: hidden (`display:none`,
      `visibility:hidden`, `hidden`, `aria-hidden`), script, and media elements are left out,
      open shadow roots and same-origin frames are inlined through `contentDocument`
      (delta 27), cross-origin frames read `[iframe: <src>]`, links are absolute, images keep
      only `![alt]`. `scope: "main"` (default) runs Readability and falls back to the whole
      page below 500 characters, saying so. Since 0.5.46 a page that declares itself a product
      (`og:type` product, or a JSON-LD Product/ProductGroup/IndividualProduct/ProductModel)
      skips Readability and reads whole (`whole page (product page)`), and any other page keeps
      Readability's pick only when it holds the text of the first visible h1 (the h1 passes
      through as a marked paragraph, because Readability deletes the heading that repeats the
      title), because on the HDEX product page Readability chose the 1,423-character "최근 본
      상품" sidebar over the heading, price table, and option lists. `page` drops page-level landmarks by the HTML-AAM
      rule (`nav`, `header`/`footer`/`aside` outside sectioning content, explicit
      banner/contentinfo/navigation/complementary roles); `ref` reads one snapshot element.
      A JSON-LD (Product, ProductGroup with variants, Offer, Article, Organization) and
      `og:`/`product:` meta summary, capped at 2,000 characters, comes before the body,
      because Readability picked an exchange-policy block as the HDEX product page's article
      and missed the price, sold-out state, and options that only JSON-LD and meta carry.
      `maxChars` defaults to 40,000 (max 120,000) and never splits a surrogate pair;
      `stats.chars` is the full length. Layout tables (nested or `role=presentation`) become
      blocks and data tables get a header row. The text block carries the page and
      `structuredContent` only the metadata. Slow reads follow evaluate's 14-second and
      navigation rules; a stuck load says the tab is still loading.
    - `browser_find` matches by ARIA role and accessible name (case-insensitive substring,
      `exact`, or `/regex/flags`) with the snapshot's own role, name, visibility, and state
      code (`ARIA_SHARED_SOURCE`). Actionable matches return the element's document-lifetime
      ref (0.5.35) and are added to the latest snapshot's refs instead of replacing them, so
      both keep resolving. Each match names its nearest landmark or dialog
      (`in navigation "상단 메뉴"`); `total` counts matches past `limit` (10, max 50).
    - `browser_wait` takes exactly one of `text`, `url`, `selector` (attached, through
      same-origin frames and open shadow roots), `script` (Playwright `waitForFunction`:
      expression or function, awaited, a throw or syntax error fails at once, inlined so an
      eval-blocking CSP does not matter), or `load` (`load`, or `networkidle`: not loading and
      no request in flight for 500 ms, counted through the tab's CDP Network domain, which
      `browser_network` capture now shares by reference so either can run without the other).
      One poll never outlives the wait's deadline. A lone `timeoutMs` still pauses. A
      networkidle match reports `matched: "networkidle"` (0.5.46; 0.5.45 said `load`).
    - `browser_navigate` reports the committed URL and the main-frame HTTP status from
      `did-navigate`: `Navigated to … (HTTP 200)`, and for 400 and above
      `…, but the server answered HTTP 404 Not Found` plus a note that the content is the
      site's error page. `back`/`forward`/`reload` now wait for the commit (up to 10 s, ending
      early when loading stops without one) and report it too. Same-document moves and old
      hosts report as before.

    The protocol changes are additive and ledgered; new wait conditions reach only the desktop
    host that ships with the daemon. Key files: the
    `packages/desktop/src/features/browser-automation/` modules `read-script`, `read`,
    `aria-snapshot-script`, `snapshot-engine`, `network-capture`, `ipc`, and `service`;
    `packages/server/src/server/browser-tools/tools.ts`;
    `packages/protocol/src/browser-automation/rpc-schemas.ts` and `paseo-tool-call-detail.ts`.

35. **Browser tools tuned for debugging** — from the 2026-10-06 comparison with Chrome DevTools
    MCP, Playwright MCP, and agent-browser against 30 days of browser calls (104 sessions):
    - `browser_evaluate` inlines the function into the injected script instead of passing it to
      `eval`, the way `browser_wait` script already did; Node checks the syntax first, since an
      inlined syntax error only comes back as a generic injection failure. Pages whose CSP lacks
      `unsafe-eval` or that require Trusted Types (Meta Business, Slack API, Stripe docs) had
      failed 64 times in 40 days. The 14-second timeout message now points at `browser_wait`
      `selector`/`script` (49 of 75 evaluates after 0.5.45 still polled in the page).
    - Every browser tool rejects parameters it does not take, naming the right one
      (`path → savePath`, `timeout → timeoutMs`) and listing its parameters. The SDK used to
      strip them: about 250 calls in 30 days, including 23 screenshots that reported success
      with no file written and 35 waits that ran the default 5 s.
    - `browser_logs` marks console messages logged before the tab's latest main-frame
      navigation `previousPage` (a reload repeats the same errors) and takes `level`
      (`debug|info|warning|error`, that level and above); its summary counts errors, earlier
      pages, and failed or 4xx/5xx requests.
    - `browser_snapshot` takes `ref` (that element's subtree) and `interactive` (elements with
      refs and the named containers around them); the whole page is still walked, so every ref
      stays live. Agents had passed `filter`/`selector`/`query`/`interactiveOnly` 55 times.
    - `browser_screenshot` takes `ref`: the element scrolled into view, its box (plus
      same-origin frame offsets) clipped to the viewport and passed to `capturePage`.
    - `browser_resize` takes `mobile`, `userAgent`, and `deviceScaleFactor`. The app sizes the
      webview and then sends the same resize to the desktop host, which applies DevTools'
      device mode over CDP: `Emulation.setDeviceMetricsOverride` (width/height 0, DPR, mobile),
      touch emulation with 5 points, and a user agent with matching client hints (Android
      Chrome by default with the browser's Chrome major; none for an iOS user agent). A resize
      without the fields clears it; the app only contacts the host for a tab it emulated. A
      HYM session had faked 18 in-app user agents in jsdom because the tab could not.
    - New `browser_styles`: `CSS.getMatchedStylesForNode` and `CSS.getComputedStyleForNode`
      inside one CDP queue slot, with `CSS.enable` reporting stylesheet URLs through
      `styleSheetAdded`, then CSS and DOM disabled again. Rules come highest precedence first
      with selector, sheet URL and 1-based line, and `@layer/@supports/@media/@container/@scope`
      conditions; declarations that lose are `overridden`, unparsable ones `invalid`;
      ancestors contribute inherited properties only; browser-default rules are counted.
      `properties` narrows by name (a shorthand matches its longhands). Agents had scanned
      `document.styleSheets` by hand 45 times, which cannot read cross-origin sheets.

    Verified in real Electron by the capture harness `debugging` group
    (`docs/browser-capture-harness.md`). Protocol additions are optional fields and a `styles`
    command gated through `browserHost.supportedCommands`, ledgered. Rejected with reasons in
    the 2026-10-06 research: console object previews (need `Runtime.enable`, a bot-detection
    signal), performance traces, Lighthouse and heap tools (83 performance evaluates in 30
    days), React source mapping (2), and an always-on request log (`browser_logs` already
    shows the page's requests with status). Key files: the browser-automation modules
    `css-styles`, `device-emulation`, `snapshot-engine`, `ipc`, and `service`;
    `packages/app/src/desktop/browser/automation/handler.ts`;
    `packages/server/src/server/browser-tools/tools.ts`;
    `packages/protocol/src/browser-automation/rpc-schemas.ts`.

36. **New tabs open Google; the address bar searches** — upstream opens `https://example.com`.
    `DEFAULT_BROWSER_URL` is `https://www.google.com` for user and agent tabs, and address-bar
    input that is not URL-shaped (no scheme, local host, or `host.tld`; any whitespace) goes to
    Google search, as Chrome's omnibox does. `host:port` is no longer mistaken for a scheme.
    Agent navigation is unchanged. Key file: `packages/app/src/desktop/browser/store/state.ts`.

37. **Workspaces name themselves from what the session is doing** — upstream names a workspace
    only when it is created together with its first agent, and only with Haiku, GPT-5.4 mini,
    MiniMax, or Nemotron. Daseo's empty-workspace launch (`7fe3cbba4`, 2026-08-16) creates the
    workspace first, so from then on almost every sidebar row showed the folder or branch name,
    and Pi exposes none of those models, so scheduled runs failed with zero candidates.
    The newest Luna in the roster (matched by family name, highest version wins, so
    `gpt-6.1-luna` or `gpt-7-luna` is picked up without a code change) at `low` now leads the
    metadata model list. A user prompt to a top-level agent
    (its create prompt or a later message) names an untitled workspace, once: a workspace that
    has a title is never renamed from a later prompt (2026-11-19, David-Daniel: a small later
    request renamed the session and he could no longer tell which session it was; until then an
    auto title was re-evaluated on prompts of 12+ characters at most every 3 minutes). The
    persisted `titleSource` marks `auto` and `manual` titles; a rename sets `manual`, clearing
    the title lets the next prompt name it again, and legacy or prompt-derived titles (null
    source) are never touched. Where the session stands now is the line under the name (delta
    186). Metadata agents run in `$TMPDIR/daseo-metadata`, so they
    skip repository instructions and never feed the home-directory personal-memory extension.
    Key files: `packages/server/src/server/workspace-title-generator.ts`,
    `packages/server/src/server/workspace-auto-name.ts`.

38. **A Pi process that dies between turns puts the agent in `error` and relaunches on the next
    prompt** — from the 2026-10-15 Herdr comparison. Upstream drops a Pi `process_exit` when no
    turn is active: the agent stays `idle`, its `wait_for` waits (deltas 29/30) are cleared
    without a word, and the wake that would have continued its work never arrives. Pi now emits a
    turn failure with no turn id, as the Claude provider already does, worded "Pi stopped
    unexpectedly (exit code N). K background wait(s) it was holding were lost (labels); Daseo is
    prompting the agent to re-check and continue." (delta 44 sends that prompt) with the exit code and Pi's stderr tail as
    `code`/`diagnostic`. An exit that follows `close()` (archive, reload, idle unload from delta
    33, daemon shutdown) reports nothing. Upstream also never replaced a dead Pi process, idle or
    mid-turn, so every later prompt failed with "Pi RPC process is closed" until a reload; the
    session now starts a new Pi process on the same session file before the next turn, with the
    current model, thinking level, and feature values. `/compact` and `/autocompact` replace a dead
    process first too (0.5.197): on 2026-12-23 another session's `pkill` ended 12 Pi processes and
    the owner's `/compact` answered "Pi RPC process is closed" twice. Internal `--no-session` agents
    have nothing to resume and keep the old behavior. Key file:
    `packages/server/src/server/agent/providers/pi/agent.ts`. Takes effect with the next release
    and daemon restart.

39. **An unreadable store file is copied aside before it can be overwritten** — upstream logs a
    corrupt store, starts empty, and the next write replaces the only copy. The workspace and
    project registries, device pairings, command receipts, push tokens, and push events now copy
    the original bytes to `<file>.corrupt-<YYYYMMDDTHHmmss-mmmZ>` (same mode, newest 3 kept,
    pruned only after the new copy exists) and log `backupPath`. The daemon still starts with
    empty state; nothing restores automatically. Device pairings and receipts back up only on a
    schema failure, because a JSON syntax error there already stops the daemon. Key files:
    `packages/server/src/server/atomic-file.ts`, `workspace-registry.ts`,
    `device-pairing-store.ts`, `agent/agent-command-receipt-store.ts`,
    `push/{token-store,event-store}.ts`. Takes effect with the next release and daemon restart.

40. **Android "needs you" notification channel** — upstream sends every push on
    `agent-updates`. Permission requests and errors sent through direct FCM (the personal
    variant) now go to `agent-needs-you` (importance MAX, bundled two-tone
    `agent_needs_you.wav`, longer vibration); "finished" stays on `agent-updates`, whose settings
    are untouched because Android freezes a channel's sound and importance once it exists. One
    mapping in the protocol package drives the FCM `channel_id` and the app's channel creation.
    An app that has not created the channel yet gets FCM's manifest default, so the push still
    shows. The Expo path intentionally stays channel-less: Expo drops a push whose channel the
    app has not created, so an older production or development build would silently lose
    permission and error alerts. The daemon side takes effect with the next release and daemon
    restart; the channel and sound arrive with the next Android build. Key files:
    `packages/protocol/src/agent-attention-notification.ts`,
    `packages/server/src/server/push/{fcm-service,push-service}.ts`,
    `packages/app/src/push-notifications/internal/subscriptions.ts`, `packages/app/app.config.js`.

41. **The phone stays awake while a remote browser stream is on screen** — the native viewer
    (delta 1) holds an `expo-keep-awake` lock tagged `browser-remote-stream` only while it is
    receiving: pane visible, app foregrounded, host connected and streaming-capable, stream not
    stopped. Hiding, backgrounding, disconnecting, a stopped stream, or unmount releases it.
    Electron and web viewers are unchanged. Key files:
    `packages/app/src/hooks/use-keep-awake-while.ts`,
    `packages/app/src/desktop/browser/pane/index.tsx`. Takes effect with the next Android build.

42. **A project whose workspaces are all pinned keeps its sidebar header** — upstream's pin
    split (#1981) dropped a project once every workspace of it sat in the Pinned section, to
    avoid a duplicate header. Archiving the last unpinned workspace then made the project vanish
    from the sidebar along with its "new workspace" row, while a project with no workspaces at
    all stayed. The project now stays as an empty header with the "new workspace" row, the same
    as an empty project. Key file: `packages/app/src/hooks/use-sidebar-pins.ts`. Takes effect
    with the next Mac release and Android build.

43. **Frozen tabs give their memory back under macOS memory pressure** — delta 33 freezes a
    parked tab but keeps its memory, and a Cafe24 workspace opens dozens of tabs at once; on
    2026-10-18 the Mac ran out of memory. Measured on Electron 41.10.6: a frozen 1.1 GB page stayed
    1.1 GB, and navigating it to `about:blank` in place kept the same renderer and grew it on
    return, while `webContents.forcefullyCrashRenderer()` released all 2.2 GB, kept the URL,
    title, back/forward history, and the attached debugger, and `reload()` restored the page in a
    new renderer in about 3 s without touching other tabs. So, Chrome-style, only while
    `sysctl kern.memorystatus_vm_pressure_level` reports 2 (warning: at most 2 tabs per 30 s
    check, unused 60 minutes) or 4 (critical: every eligible tab unused 30 minutes), a frozen,
    unheld plain tab (webview guest; never a popup, whose reload can break an OAuth or payment
    opener) has its renderer ended and becomes `discarded`; the next wake (pane presentation,
    automation command, capture, phone stream) reloads it before answering. Never discarded, like
    Chrome's "user entered text in a form" rule: a tab typed into by the user (any editing
    `before-input-event` key, IME composition included) or an agent (`fill`, `type`, `keypress`,
    `select`, `upload`, `evaluate`, `drag`, `stream_input`) since its last cross-document
    navigation; a tab edited without a key (the context menu's Cut/Paste in an editable field, or
    any `input`/`change` event: a ticked box, a picked option, a dropped file, autofill), read
    from an isolated world (1043) just before the tab freezes, with a page that cannot answer in
    1 s or that loaded before the watcher counted as edited; a tab downloading or exempt from
    freezing; a tab sharing its renderer process with any other page. A restore whose renderer
    is still crashed after the 30 s wait reloads once more and otherwise leaves the tab discarded
    so the next wake retries; a page still loading has a live renderer and counts as restored.
    Real Electron check (0.5.53): a mouse-only checkbox tab, a right-clicked text field, and a
    tab loaded before the watcher were all kept; an untouched tab was discarded and restored in
    0.05 s with its title and watcher back. Delta 97 adds a discard without memory pressure after
    a long idle time. Off together with `browser.suspendIdleTabs`. Delta 137 discards an archived
    workspace's tabs at once and drops the typed-into and freeze-exempt rules for them. Key files:
    `packages/desktop/src/features/browser-webviews/{discard,lifecycle,index}.ts`,
    `packages/desktop/src/features/browser-automation/ipc.ts`, `packages/desktop/src/main.ts`.

44. **Nothing an agent waits on is lost silently** — from the 2026-10-18 audit of 1,661
    `wait_for` waits: every recorded wake was answered (p50 7 s), but 14 waits died on Daseo
    activations, 2 inside new-agent schedule runs, and 2 child finish notifications with them, and
    each agent sat idle "waiting" until a human prompted it. Upstream has the same gaps (its
    finish observer is in memory too and its schedule runs archive at the first idle). Now:
    (1) `restart-recovery.ts` journals to `$PASEO_HOME/restart-recovery.json`, debounced on every
    state change and synchronously at shutdown before agents close, which agents hold background
    waits or are mid-turn and which notify-on-finish watchers exist; the next start (5 s after
    listen, journal at most 12 h old) re-arms the watchers, delivers a finish notification the
    shutdown cut off, and prompts each affected agent with a recovery notice that tells it to
    check what took effect before re-running anything (a wait's command dies mid-run) and to
    answer `[wait noted]` when nothing is left. The same notice goes out after a session reload
    and after a Pi death between turns (delta 38, via `turn_failed.lostBackgroundWaits`). One
    automatic notice per agent per 10 minutes, so a crash loop cannot become a prompt loop; a
    notice inside that window is deferred to its end, not dropped (delta 153).
    (2) A finish watcher reports `errored` once per run and keeps watching, so a child that
    recovers later still reports its finish. (3) A new-agent or agent-target schedule run follows
    the agent's wake turns until no wait is pending (at most `BACKGROUND_WAIT_HOLD_MAX_MS`) before
    it records the result and archives. (4) Activation scripts gate on
    `packages/desktop/scripts/daseo-activation-gate.mjs`: one snapshot with no running agent and no
    pending wait, clean again after a 20 s settle window, and a second call with no settle window
    right before the app quits; waits are honored for 90 minutes, then the restart recovery covers
    them. Key files: `packages/server/src/server/agent/{restart-recovery,restart-recovery-runner,agent-prompt,agent-manager}.ts`,
    `packages/server/src/server/bootstrap.ts`, `packages/server/src/server/schedule/service.ts`,
    `packages/desktop/scripts/daseo-activation-gate.mjs`.

45. **"Add image" keeps working after Android recreates the Activity** — reproduced on the
    Galaxy Z Fold 7 on 2026-10-18: once MainActivity was destroyed and recreated in a live process
    (folding or unfolding, font scale, locale, display size), every "Add image" showed "Failed to
    select image" until the process restarted. The native cause was `IllegalStateException:
Attempting to launch an unregistered ActivityResultLauncher`, which is expo/expo#50386. "Upload
    file" kept working because expo-document-picker uses plain `startActivityForResult`. Fixes:
    (1) `patches/expo-modules-core+3.0.29.patch` backports expo/expo#49634 (shipped only in
    expo-modules-core 58). `launch()` registers a dropped launcher again against the live
    Activity. (2) `patches/expo-image-picker+17.0.10.patch` releases the native open-picker guard
    when the Activity dies mid-pick. Otherwise every later launch silently returns canceled.
    (3) `plugins/with-android-fold-config-changes.js` adds `smallestScreenSize` to MainActivity
    `configChanges` (React Native's own template has it; Expo's omits it). Folding no longer
    recreates the Activity. Both screens use density 420/360, so `density` is not needed.
    (4) The picker hook releases a guard whose launch never settled once the app has been active
    for 1.5 s. Its alert now carries the error reason, and the composer catches persist failures
    with a toast. (5) Photos over the image budget (raised to 52M pixels so 50MP shots are
    images) upload as files instead of failing the pick; 200MP shots fall in this group.
    (6) `DaemonClient.uploadFile` waits for the connection (`waitForConnection`, which starts a
    reconnect) before sending frames. Samsung's Freecess froze Daseo about 13 s into a picker,
    and the upload failed with "Transport not connected" on return. Upstream #5585 covers only
    the `connecting` case. Key files: `packages/app/src/hooks/use-image-attachment-picker.ts`,
    `packages/app/src/attachments/image-budget.ts`, `packages/client/src/daemon-client.ts`,
    `scripts/postinstall-patches.mjs`. Takes effect with the next Android build (5 also on
    desktop).

46. **Images travel through the chunked upload, not inline in the message** — upstream
    getpaseo/paseo#2668 (open). An image sent inline as base64 in the message JSON is encrypted
    and base64'd again for the relay (about 1.78x on the wire), so a few photos overflow the
    32 MiB relay frame and the relay drops the connection. When `server_info.features.imageUploads`
    is true, the app sends each encoded image through `file.upload.request` (1 MiB binary frames)
    and puts `imageUploads: [{ uploadId, mimeType }]` on `send_agent_message_request` /
    `create_agent_request` with `images: []`. The daemon reads
    `$PASEO_HOME/uploads/<uploadId>/` (id pattern-checked, image MIME only) and merges the bytes
    into `images` before the command-receipt hash, so a retried command with fresh uploads of the
    same bytes hashes the same. Providers see the same inline images as before. An older daemon
    strips the field, and the app then sends inline as before. Key files:
    `packages/server/src/server/file-upload/image-uploads.ts`,
    `packages/server/src/server/session.ts`, `packages/app/src/composer/actions.ts`,
    `packages/app/src/utils/encode-images.ts`, `packages/protocol/src/messages.ts`. Takes effect
    with the next release, daemon restart, and app build.

47. **A chat left open across a connection switch keeps receiving live updates** — from the
    2026-10-21 phone incident (agent `ceef0f04`): a sent message stayed on "Sending..." while the
    daemon persisted it and the reply. The host runtime's `switchToConnection` (probe found the
    active connection unavailable, or three faster probes in a row) replaces `snapshot.client`
    while `connectionStatus` stays `"online"`. `session-context.tsx` recreates the viewed-timeline
    sync for the new client, and a new sync started disconnected; the only thing that connected it
    was the `[isConnected]` effect, which does not run on `true → true`. The new sync never sent
    `agent.timeline.set_subscription.request` or the catch-up fetch for the open chats, so the
    daemon's selective delivery dropped every `agent_stream` for them on the new socket. RPCs
    still worked, which is why the send succeeded. Now `createViewedTimelineSync` takes
    `initialConnected` beside `initialDeliveryMode`, and the context seeds it from the host
    runtime snapshot when it creates the sync. The `[isConnected]` effect still handles later
    transitions. Upstream has the same wiring (`origin/main` session-context.tsx) and is a
    candidate for an upstream PR. Key files: `packages/app/src/contexts/session-context.tsx`,
    `packages/app/src/timeline/viewed-timeline-sync.ts`. Takes effect with the next app build.
48. **Browser logs reach the model in the text, so the structured copy can stay out of context** —
    from the 2026-10-21 environment audit: pi-mcp-adapter appended every MCP result's
    `structuredContent` after its text, which was 70% of all Paseo tool-result characters in 14
    days (4.19M of 5.97M). Agent tools already print their JSON in the text, and every browser tool
    but one prints what an agent needs; `browser_logs` printed only counts, with the entries in the
    structured copy alone (1.6M characters). Its text now lists each console entry (ISO time, level,
    `previousPage`, message, source:line) and each resource request (status, method, URL, type,
    duration, size, start). With that, `appendStructuredContent: false` on the Paseo server
    (adapter 5.4.0) lets Pi see the text only; scripts still read `structuredContent`. pi-local's
    launcher sets it, but only in the config it writes when Daseo passes none, and Daseo passes its
    own for every agent with the Paseo server, so daemon agents kept paying for the copy until
    delta 177 set it in the daemon's config. The MCP spec asks servers to serialize structured results into the text,
    and the official Python SDK names the text the model's copy. Key file:
    `packages/server/src/server/browser-tools/tools.ts` (`summarizeBrowserDiagnosticsSuccess`).
49. **Interface details from Ovis (herdr web UI)** — from the 2026-10-22 read of devswha/herdr-web-ui
    (`ee2daec`, its DESIGN.md and client). Most of its chat surface already matches Daseo; these are
    the parts Daseo lacked. (a) While the phone app is on screen it suppresses OS banners, so an
    agent elsewhere that finished or asked for permission changed only a dot in the closed
    sidebar. It now drops an in-app alert: a black drop falls under the header, spreads into a
    card (one 44pt line as wide as its text on compact screens, a two-line card with the answer's
    first words on wider ones), a tap opens the agent, a drag or flick up puts it away, and it
    leaves 3.6 s after its text shows, waiting while touched; a newer alert folds the current one
    away first, and reduce motion fades it in place. Native only: desktop keeps its OS
    notification. (b) The folded "Worked for …" row says what the work was: `Worked for 7s · 2
edits · 1 command · 2 file reads`; the counts end in an ellipsis before the time is cut.
    Failed tools stay visible (delta 5), so there is no failed count. (c) A prompt longer than 12
    lines of the widest bubble (a CJK character counts two columns) folds behind "Show full
    message"; a shorter one never shows the toggle. (d) A code block longer than 30 lines opens
    at its first 20 behind "Show all N lines"; copy still takes the whole block. (e) Reduce motion
    now stills the running tool's shimmer, the sidebar and PR skeleton pulses, and the startup
    logo shimmer, as the synced loader already did. Not taken: hover-only message metadata (delta
    32 keeps it always on), Ovis's amber palette and Pretendard font (a rebrand, not a fix), its
    PWA, SSH bridge, and terminal-scraped dialogs (Daseo talks to Pi over RPC). Key files:
    `packages/app/src/components/attention-droplet.tsx`, `stores/attention-droplet-store.ts`,
    `utils/attention-droplet.ts`, `agent-stream/collapsed-work.ts`, `components/user-message-fold.ts`,
    and `components/highlighted-code-block.tsx`.
50. **The Android release build fits the 24 GB Mac mini** — from the 2026-10-22 memory audit.
    zod-aot's inline mode wrote every discriminated-union branch of the WebSocket envelope into
    one function (9.8 MB of the 10 MB generated validator, 99 functions in all), and hermesc's
    register allocation grows faster than linearly with function size: compiling the release
    bundle peaked at 16.3 GB footprint and pushed the Mac into swap. The protocol generator now
    patches the emitter so each branch body runs in its own closure (872 functions, largest
    270 KB). Measured on the same bundle: hermesc peak 16.3 GB → 2.3 GB, 45 s → 10 s, bytecode
    27.3 MB → 24.2 MB; old and new validators returned identical results (data and issues) on
    10,044 messages (324 captured from the live daemon plus 9,720 mutations); validation on
    Hermes 79 ms → 68 ms for 1,020 messages. `npm run build:daseo:android` also stops the Gradle
    daemon, and with it the Kotlin daemon, when Gradle exits: release builds are hours apart, so
    the warm daemons were never reused but held about 7 GB for up to 3 hours. Key files:
    `packages/protocol/scripts/generate-validation-aot.mjs`, `scripts/build-daseo-android.mjs`.
51. **A terminal tool's look and a steadier stream** — from the 2026-10-22 CLI-look and smoothness
    research. The owner's screen is seen by colleagues, so Daseo should read as a developer tool
    without copying Codex or Claude Code. (a) Fonts ship with the app: Pretendard 1.3.9 for the
    desktop UI, and NAVER D2Coding 1.4.0 (Regular, Bold; OFL, shipped unmodified) as the monospace
    on desktop and Android, so Hangul in code matches the body (the body used SUIT between
    deltas 172 and 174; otherwise it is D2Coding from delta 53). (b) Machine facts use the monospace: timestamps, elapsed time, the "Worked for" row,
    diff counts, and keycaps. (c) A one-line status bar
    under the desktop workspace (web and desktop app only; since 0.5.118 the native app never shows
    it, the owner did not want that footer under the composer on the unfolded Fold): host · workspace · branch · active agent's model, and how many
    agents run in the workspace. (d) The Daseo theme's corners drop from 8 to 4 px (radius scale
    0/2/2/3/4/6/8); the selected sidebar row also gets a 2 px rail on its left, reserved on every
    row so text never shifts. (e) Shortcuts are keycaps: mono text in a hairline-bordered key, and
    the composer's focus hint draws its shortcut as one. (f) A streaming reply is revealed at the
    Codex TUI pace (`codex-rs/tui/src/streaming/chunking.rs`, same thresholds): one line per frame,
    the whole backlog when it is 8 lines deep or 120 ms old, back to one line after 250 ms at ≤2
    lines and ≤40 ms, re-entry held 250 ms unless 64 lines or 300 ms behind. A "line" is source
    text up to a newline or 80 characters. Reduce motion and replies mounted mid-stream show text
    whole. (g) On desktop, following output glides to the new bottom (40% of the gap per frame,
    about 130 ms for 200 px) instead of jumping; reading above the bottom still stops following,
    and a jump taller than the viewport snaps. (h) App-authored motion uses one scale: 120 ms for
    tooltips, menus, and rails, 180 ms for switches and row fades, 100 ms exits, one easing
    curve (0.2, 0, 0, 1). Not taken: neon, gradients, scanlines, or tighter spacing (2026-08-17
    rules; the rule against monospace Korean prose was lifted by delta 53). Key files: `packages/app/src/styles/bundled-fonts.web.ts`,
    `styles/motion.ts`, `agent-stream/stream-pacing.ts`, `agent-stream/use-paced-stream-text.ts`,
    `agent-stream/strategy-web.tsx`, and `screens/workspace/workspace-status-line.tsx`.
52. **A navigation that lands is not reported as a failure** — from the 2026-10-22 Ego Lite
    review. When a redirect or a page script takes over after the requested document committed,
    `loadURL` rejects with ERR_ABORTED although the tab holds a loaded page; `browser_navigate`
    returned `browser_unknown_error` and agents spent a turn re-checking (17 tool results in 12
    sessions over 60 days, e.g. Scout adding query parameters, Slack file links). With a
    main-frame commit the result is now ok, at the URL the tab is on, with the commit's HTTP
    status when that URL is the committed one. ERR_ABORTED without a commit (a download, or
    nothing loaded) and every other net error stay failures. Key file:
    `packages/desktop/src/features/browser-automation/service.ts` (`supersededNavigationResult`).
53. **D2Coding everywhere and a one-line prompt** — the owner's call on 2026-10-23, after
    delta 51 left the body text looking unchanged (Pretendard is drawn to match Apple SD Gothic
    Neo, and Android prose kept the system face). The interface font default was NAVER D2Coding on
    web/Electron and Android, Korean prose included. Delta 172 switched it to SUIT; delta 174
    restored D2Coding. iOS keeps the system face (no embedded font), and the desktop appearance
    setting still overrides the default.
    React Native has no font cascade, so `patches/react-native+0.81.5.patch` makes a root `Text`
    and every `TextInput` without their own `fontFamily` use the family the app publishes at
    startup (`screens/settings/appearance/native-root-font.ts`, set before the first paint and
    again whenever appearance settings load or change); nested text inherits from its root. The
    composer is a terminal prompt line on desktop and mobile: only the top rule remains, on the
    page background (`composer/input/input.tsx`). Not measured on the Fold before release: Korean
    line heights tuned in delta 8 against the system face.
54. **A subagent that goes silent is reported to its caller** — from the 2026-10-23 wait audit
    (306 waits since 2026-10-18: no lost wake, but a caller waiting on `notifyOnFinish` had no
    deadline at all, and nothing noticed a child that stayed "running" without progress). The
    finish watcher now also checks once a minute: a child whose lifecycle is `running`, with no
    pending permission, and with no event of any kind for 20 minutes is reported to the caller
    once as `Agent <id> (<title>) has shown no progress for 20 minutes.` with a pointer to
    `get_agent_activity` and `cancel_agent`; any later child event re-arms it, and the finish
    notice still follows. An idle child holding wait_for waits is left to their own deadlines and
    check-ins (pi-local `5f3398a`). The status line does not match the app's four agent reasons, so
    the app shows it as a plain system row. Key file: `packages/server/src/server/agent/agent-prompt.ts`
    (`FINISH_WATCH_STALL_MS`, `checkStall`).

55. **A terminal tool on Tokyo Night** — the owner's call on 2026-10-23 ("더 터미널스럽게, cli스럽게",
    selection still obvious). Delta 89 replaced this palette with Ubuntu aubergine; it lives on as
    the Tokyo Night theme option. The Daseo theme was Tokyo Night: chat `#1a1b26`, sidebar and tab bar
    `#16161e`, text `#c0caf5`, and one accent (`#7aa2f7`) for everything active or selected; status
    and diff colors keep their meaning. Every theme radius is 0 (dots and pills included), and on
    web a root rule squares the literal radii too (`styles/terminal-chrome.web.ts`). The one exception is
    the running indicator in the sidebar and tabs, which stays a ring (owner's correction the same day:
    squared, its quarter arc reads as a bar sliding around a box); it uses a literal radius and a
    `data-daseo-round` exemption (`components/status-ring/frame.tsx`). Text fields get a
    block cursor in the accent: CSS `caret-shape: block` on web (Chromium 146 in Electron 41) and an
    app-theme cursor drawable on Android (`plugins/with-android-block-cursor.js`). A selected sidebar
    row is a `>` pointer plus an accent title (`components/sidebar/sidebar-selection-pointer.tsx`, the
    slot always reserved) instead of a fill with a rail; hover keeps its light fill. No rule between
    sidebar and chat, none between tabs or under the tab bar; the active tab is its accent label with
    a 1 px accent underline. A submitted prompt is a left-aligned input line with a `>` marker, not a
    right-aligned box. Every install switches to this theme once (`daseoTerminalTheme: 55` in the
    stored settings blob, `hooks/use-settings/storage.ts`), and a theme picked later sticks. The same
    marker at 56 hides the sidebar's `+N -M` diff count once (owner's call the same day: not needed);
    the row's trailing-slot setting still brings it back, and new installs default to nothing there.

56. **Transcript paths open on the Mac** — the owner's call on 2026-10-23 (opening "saved it here"
    paths by hand was tedious). On the Mac app, with the transcript's daemon on this machine, a path
    link to a folder opens in Finder and one to a page, PDF, image, media file, or office/HWP
    document opens in its macOS app (HTML in the default browser, Chrome here). The desktop main
    process stats the path and decides (`packages/desktop/src/features/opener.ts`,
    `paseo:opener:openLocalPath`); source, text, logs, unknown extensions, and app/installer bundles
    come back "not-handled" and open in the file pane as before, because the macOS defaults for
    those are wrong (`.ts` opens QuickTime) and a click must never run an agent-named script. A link
    with a line number, a remote daemon's path, and the phone kept the file pane (delta 62 then
    sent everything but a remote daemon's path out of the app). URLs already opened in the default
    browser. App side: `assistant-file-links/use-file-link.ts` (`openInMacApp`), `provider.tsx`
    (`isLocalDaemon`).

57. **The task list and subagents track are status lines** — the owner's call on 2026-10-23: once the
    composer became a prompt line (delta 53), the two cards above it still had a surface1 fill, side
    borders, rounded top corners, and a 16 px tuck under the composer, which now showed through the
    transparent prompt. Both are now a header row under one top rule in the border color, with no
    fill, sides, corners, or overlap (`subagents/track.tsx`). The task line is gone since delta 189.

58. **Opening an unloaded chat answers from storage, and the agent loads behind it** — the owner's
    call on 2026-10-24 ("어떤 세션이든 누르면 즉시"). Opening an agent that delta 33(d) unloaded, or one
    not opened since the daemon started, waited for its Pi process to start before the app dropped
    its full-screen spinner: 595 slow `fetch_agent_timeline_request`s from 2026-10-02 to 10-23, p50
    2.7 → 5.3 s and p90 5.2 → 14.2 s as more agents unloaded. The model is Codex app-server's split
    of `thread/read` (stored history, nothing loaded) from `thread/resume`. A timeline page, the
    prompt index, and clearing attention for a stored agent that is not loaded now answer from its
    committed timeline and stored record, and only the unarchived chat on screen then resumes its
    agent in the background: a cold open (a `tail` page with no cursor), or the focused agent of a
    visible client's heartbeat, once per focus (a reopened chat whose rows the app still holds
    catches up with an `after` page; the tracker sends a heartbeat as soon as focus changes).
    `after` and `before` pages never load: the app catches up its five most recently viewed chats
    with them on every reconnect, and the phone reconnects through the relay every few minutes, so
    loading on them restarted up to five hidden agents each time and kept them from ever reaching
    the idle unloader. A chat left on screen still unloads after the idle period; moving focus away
    and back loads it again. The committed view is the seed a resume registers (same epoch, rows, and
    `nextSeq`, open compactions closed), so the page's cursors stay valid after the load and the app
    is unchanged. The stored path applies only when the record has a resumable provider session
    (a record without one is recreated with an empty timeline on load) and committed rows (otherwise
    the load hydrates from the provider); anything else takes the old wait. The background resume
    publishes only its final `idle` state, so the open chat's context meter does not flash a loading
    ring, and a prompt sent meanwhile joins it. Clearing attention writes the record inside the
    storage write queue and leaves `updatedAt` alone, as it does for a loaded agent; a resume never
    restores the flag, so the record and the loaded agent agree. Listing, hovering, and tabs still
    never load an agent, the provider-subagent list still waits for the load it shares, and the
    idle unloader is unchanged. pi-local moved two startup costs off Pi's readiness answer in the
    same change (worktree-scope ownership restore and Claude profile checks), so a Pi resume on a
    6 MB session answers in a measured 0.6 s instead of an estimated 1.35 s. Key files:
    `packages/server/src/server/session.ts`
    (`readUnloadedAgentTimeline`, `loadOpenedAgentInBackground`),
    `packages/server/src/server/agent/{agent-manager,agent-loading,agent-storage}.ts`.

59. **The Composer stops below the header while the keyboard is up (phone)** — the owner's
    report on 2026-10-25 ("입력창에 내용 길어지면 … 다른 것보다 위로 올라와버리던데"). The text
    area's cap was half of `useWindowDimensions().height`, and the whole input area is then
    translated up by the keyboard height. With KeyboardProvider's edge-to-edge mode Android does
    not resize the window for the keyboard, so the cap never knew about it: on the Fold 7 inner
    screen (about 712 dp, keyboard about 280 dp) a 356 dp text area plus status lines, attachments
    and padding reached above the header, and the Composer painted over it because it comes later
    in the tree, which reads as a z-index fault. The cap is now 45% of the height left above the
    keyboard (`react-native-keyboard-controller` `useKeyboardState`, 0 on web): 268 dp on the cover
    screen, 194 dp on the inner screen, 412 dp with no keyboard, never below 160 dp. Key files:
    `packages/app/src/composer/input/input-height.ts`, `packages/app/src/hooks/use-keyboard-height.ts`.
60. **Typing into the streamed browser from the phone, and taps that act like taps** — the owner's
    ask on 2026-10-25 ("모바일에서도 daseo browser 켰을 때 조작 터치라던가 입력이라던가"). Before,
    text could only reach a page through the URL bar, and a phone tap was a synthetic DOM click
    (delta 14's focus isolation) whenever the Mac browser pane was not itself focused, so native
    selects, date pickers, file dialogs and any site that checks `isTrusted` ignored it. Now: (a)
    a tap is trusted Chromium input unless the owner is at the Mac (the host window has focus) with
    focus on something other than this browser; only then does the synthetic click still protect
    that focus (`isHostWindowFocused` on the registry). (b) After a tap, text or key, the host reads
    the page's focused element (following same-origin iframes) and answers `focus: { editable,
multiline, inputType }`, an optional field on `stream_input` results and
    `browser.remote.input.response`. (c) The pane keeps an invisible text field focused while in
    keyboard mode (a ⌨ toolbar toggle, and automatic after a tap that focused an editable field;
    off after a tap that did not), mirrors it into the page by diff — Backspace keys for what the
    page still shows past the common prefix, then one `text` insert — so a Hangul syllable being
    rewritten by the IME (ㅎ → 하 → 한) is one Backspace plus one insert per step; Enter and an
    empty-field Backspace go as keys; a key row above the keyboard offers Esc, Tab, arrows, Del
    and Done. All inputs from one pane travel one promise chain so keystrokes stay in order over
    the relay. The viewport and scroll buttons move up by the keyboard. Not done: pinch zoom, long
    press, double tap. Key files: `packages/app/src/desktop/browser/pane/{remote-typing.tsx,
remote-keyboard.ts,index.tsx}`, `packages/desktop/src/features/browser-automation/{service,ipc}.ts`
    (`readStreamFocus`, `shouldIsolateRemoteTap`), `packages/protocol/src/browser-automation/rpc-schemas.ts`
    (`BrowserAutomationStreamFocusSchema`), `packages/server/src/server/websocket-server.ts`.
61. **The app's errors land in daemon.log** — the owner's report on 2026-10-25 ("요즘 오류가 많이
    나는 것 같아 켤 때마다") could not be traced: the phone keeps no log the Mac can read, wireless
    debugging was off, and past sessions held no error text for it. The app now records every error
    toast, `console.error`, "Possible Unhandled Promise Rejection" warning, fatal/uncaught JS error
    (`ErrorUtils`) and root error-boundary catch (with component stack), folds repeats within a
    minute into a count, keeps at most 200 and records at most 40 a minute, and reports them in
    batches of 50 to the first connected daemon whose `server_info.features.clientDiagnostics` is
    true (`client.diagnostics.report.request`, platform and app version attached). The daemon writes
    one row per event under `module: "client-diagnostics"` with the connection's transport, so
    `grep client-diagnostics ~/.paseo/daemon.log` is the phone's error log. A report that fails is
    retried after 30 s with the batch kept. Key files: `packages/app/src/diagnostics/client-diagnostics.ts`,
    `packages/app/src/components/{toast-host,root-error-boundary}.tsx`, `packages/app/src/app/_layout.tsx`,
    `packages/protocol/src/messages.ts` (`ClientDiagnosticsReportRequestSchema`),
    `packages/server/src/server/session.ts` (`handleClientDiagnosticsReport`),
    `packages/client/src/daemon-client.ts` (`reportClientDiagnostics`).
62. **Paths and links always leave Daseo** — the owner's call on 2026-10-25 ("외부로 열리게 해줘,
    daseo의 새 탭이 아니라; 호환이 잘 안되고 안 열리는 경우가 많아서"), widening delta 56. Mac: a
    folder opens in Finder and an allowlisted document in its app as before; every other existing
    path — source, text, logs, bundles, scripts, and a path with a line number — is now selected in
    Finder (`shell.showItemInFolder`, result `revealed`) instead of opening a file pane; scripts and
    bundles are still never launched. A document whose app refuses it is revealed too. Only a path
    from a remote daemon keeps the file pane; since delta 90 a path that does not exist gives a
    toast instead. Phone: a file path is
    downloaded from the daemon (download token scoped to the file's own directory, so paths outside
    the workspace work) and opened with an Android "view" intent on a content URI (the chooser when
    several apps qualify; `expo-intent-launcher`, new dependency), falling back to the share sheet
    when nothing handles the type and on iOS; the file-explorer download uses the same opener. A
    folder on the phone expands Files down to it, and a missing path gives a toast (delta 90).
    Delta 75 (owner's call
    2026-11-01) narrows the phone half: text, source, data, markdown, HTML, and the images the
    app decodes open in the file pane again, because One UI has no stock viewer for md, csv,
    json, or code and those taps ended in an empty chooser; everything else still leaves the app
    as described here. URLs already opened in the default browser (Mac) and the system browser
    (phone). Key files:
    `packages/desktop/src/features/opener.ts`, `packages/app/src/assistant-file-links/{use-file-link,
use-open-file-externally}.ts`, `packages/app/src/utils/open-downloaded-file.ts`,
    `packages/app/src/stores/download-store.ts`.

63. **The phone survives long streams: a native-heap watchdog and previous-exit reporting** —
    from the Fold 7's logcat on 2026-10-25 (wireless debugging on): the 0.5.67 process died at
    01:53:26 with `OutOfMemoryError: std::bad_alloc` inside Reanimated's UI-update flush
    (`NativeProxy.performOperations` ← `AnimationFrameQueue`) while the owner was opening and
    resuming chats from the phone. Upstream getpaseo/paseo#4408 (open, p1) carries the same
    stack: stale Fabric shadow-node revisions stay alive until Hermes collects the JS wrappers
    that reference them, Hermes does not count their native size, so a long streamed answer or
    many open chats grow native memory while no JS collection happens; React Native collects on
    TRIM_MEMORY_RUNNING_CRITICAL, which Android 14+ never sends to a foreground app (ThePharmer
    measured native heap 601 → 345 MB within 3 s of sending it by hand). The issue's second cause,
    one `workspace_update` per workspace on a checkout, does not apply here (14 active workspaces,
    at most 4 on one checkout). Daseo now samples the native heap every 10 s and, when it is over
    320 MB and has grown 48 MB since the last collection (at most once per 30 s), raises that
    trim level itself through React Native's own MemoryPressureRouter, logging the heap before
    and 3 s after under tag `DaseoMemoryGuard`. The same guard writes the previous process's exit
    reasons (`ActivityManager.getHistoricalProcessExitReasons`, API 30+) to
    `files/daseo-exit-reasons.json`; the app reports each non-routine one (crash, native crash,
    low-memory kill, ANR, signal) into daemon.log through delta 61 on its next start, so a death
    JavaScript never saw still leaves a `client-diagnostics` row with scope `process-exit`. Key
    files: `packages/app/plugins/with-android-memory-guard.js` (prebuild writes
    `DaseoMemoryGuard.kt` from `plugins/android-memory-guard/` and patches `MainApplication.kt`;
    `android/` itself is generated and ignored), `packages/app/src/diagnostics/process-exit-report.ts`.

64. **Holding the side button asks Daseo (the phone as a digital assistant)** — the owner's ask on
    2026-10-25 (Gemini's gesture, for Daseo): hold the Galaxy side button, get a new workspace in
    the home-folder project with a new agent in it, the keyboard up and the microphone listening. (a) Android lists an
    app as a digital assistant when it has an ASSIST activity or a `VoiceInteractionService` with
    `supportsAssist`; Samsung's picker rule is reported both ways, so Daseo ships both: an
    `activity-alias` `.DaseoAssistActivity` on MainActivity, and `DaseoVoiceInteractionService` +
    `DaseoVoiceInteractionSessionService` + a refusing `DaseoRecognitionService` (the metadata
    must name one or the app drops out of the picker; `selectableAsDefault="false"` keeps it from
    becoming the system recognizer; AOSP has no bind permission for recognizers). The three
    services run in an `:assistant` process that returns from `MainApplication.onCreate` before
    React Native loads, because Android keeps the selected assistant service bound for good; the
    delta 63 exit report ignores that process. The session opens `paseo://quick-ask` and hides; it
    disables assist data and screenshots, so the screen the owner was on is never read. (b) Every
    entry ends as that one URL: MainActivity rewrites ASSIST to it before React Native reads the
    intent (expo-linking only delivers VIEW data), a quick-ask intent Android replays from Recents
    after a process death becomes a plain launch (no surprise agent), and a launch while the device
    is locked asks for the unlock (`requestDismissKeyguard`; no `showWhenLocked`, Daseo shows
    private content; the Fold's side button is the fingerprint sensor). A static "빠른 질문"
    shortcut points at the same URL (launcher long-press, Samsung's double-press "app feature").
    (c) The root `quick-ask` route waits for the host, creates a new untitled workspace (the
    daemon names it from the first prompt) and opens a new draft tab in it, every time, exactly
    what the sidebar's "new workspace" row does. The workspace goes into the host's "빠른 질문
    프로젝트" (Settings → host → Workspaces, Android only, stored as `quickAskProjects`), else the
    project rooted at the home folder (`shortenPath`'s `~` rule), else `~` itself. The owner
    corrected 0.5.72-0.5.73 on 2026-10-25: those reused the latest home-folder workspace; its
    `quickAskWorkspaces` key is no longer read. Holding the button while Daseo already shows a session dictates into
    that session instead (the owner's ask, 2026-10-26): MainActivity counts visible activities and
    marks the launch `paseo://quick-ask?from=foreground` when Daseo was on screen for at least
    1 s (Android orders onStart and onNewIntent either way, so a launch from the background never
    counts); the route then reuses the focused agent or draft tab of the last workspace, unless the
    compact layout shows the agent list, where a new session still opens. Either way the compact
    layout switches to the agent panel, so a press with the agent list open no longer leaves the
    new session behind it. The quick-ask marker is keyed by draft id or agent id, and a finished
    quick ask resets on the composer so the same session can take the next one. (d) The draft raises the keyboard
    (focus is retried until the IME is up: an early `showSoftInput` is ignored), starts the
    composer's own dictation, confirms it after 1.5 s below the speech level (0.25 on the
    dictation meter, about −40 dBFS) once speech began, shows "1.5초 후 보냄 · 눌러서 고치기",
    and sends through the composer's normal send action; a tap, a keystroke or focusing the field
    cancels the countdown; no speech in 8 s, an empty transcript or dictation that is not ready in
    4 s leaves the text and keyboard for typing. Thresholds are constants in
    `composer/quick-ask/state.ts`.
    **Speech-to-text: Azure Speech MAI-Transcribe-2** (the owner's call, 2026-10-25). Dictation
    and quick ask share the daemon pipeline with a new provider `features.dictation.stt.provider:
    "azure"` (`providers.azureSpeech { apiKey, region }`, model `MAI-Transcribe-2`, language `ko`):
    each committed segment is one synchronous `transcriptions:transcribe` call. Why: Anthropic has
    no audio input; MAI-Transcribe-2 is $0.10 per audio hour (Microsoft's limited price to
    2026-12-31), #2 on Artificial Analysis's non-streaming STT board (WER 2.0%), Korean, and HYM
    Office measured it best for Korean on 2026-10-07. Voice mode stays `openai | local`. To switch
    back, set `features.dictation.stt.provider` to `local` or `openai` (or turn dictation off) and
    restart the daemon: the speech runtime is built at start, `paseo reload` does not rebuild it.
    Rolling the daemon back below 0.5.72 needs `providers.azureSpeech` and the `azure` value
    removed first; older daemons reject them at config load. The key never sits in git: the 0.5.72
    activation merges `~/.paseo/daseo-azure-speech.pending.json` (written by `npm run
    speech:smoke:azure -- --stage <path>` after a real round trip) into config.json while the
    daemon is stopped. Verify: `apkanalyzer manifest print` shows the alias, the three services and
    the shortcut metadata; `adb shell am start -a android.intent.action.VIEW -d paseo://quick-ask
    sh.paseo.dgk` opens the flow; `npm run speech:smoke:azure` prints a Korean transcript. Key
    files: `packages/app/plugins/with-android-assistant-entry.js` (+ `android-assistant-entry/`
    Kotlin templates), `packages/app/src/{app/quick-ask.tsx,screens/quick-ask-screen.tsx,
navigation/quick-ask.ts,composer/quick-ask/,screens/settings/quick-ask-workspace-card.tsx}`,
    `packages/server/src/server/speech/providers/azure/`.

65. **Sites see the browser profile's Chromium as it is** — from the 2026-10-25 Turnstile
    research (the owner approved its recommendation the same day). Daseo itself added four things a
    page or a server can read that Chromium 146 does not have; measured on 0.5.73 and fixed:
    (a) electron-log's `initialize` registers its preload on every session as it is created and
    listens to every WebContents' console, so every site page and cross-origin frame got
    `window.__electronLog` and site console lines landed in `~/Library/Logs/Paseo/main.log`. The
    preload now goes to the default session only (`getSessions` plus `includeFutureSession:
false`; 5.4.3's typings call it `includeFutureSessions` while its runtime reads the singular,
    so both are set), and Daseo's own console forwarding skips WebContents in the browser profile.
    (b) While a command ran, the prompt recorder kept its state on
    `window.__PASEO_BROWSER_AUTOMATION_DIALOG_STATE__`; the recorder is gone since delta 93, which
    puts Chromium's own `prompt` back instead. The snapshot ref registry moved from
    `window.__PASEO_BROWSER_AUTOMATION__` to `window[Symbol.for('paseo.browser-automation')]`:
    `Object.keys` and `Object.getOwnPropertyNames` no longer list it,
    `Object.getOwnPropertySymbols` still does. Hiding it fully needs an isolated world for every
    ref script and every CDP evaluate that resolves a ref.
    (c) `navigator.languages` was `en-US,en-KR,ko-KR` and Accept-Language `en-US`: Electron builds
    the renderer list from the app locale plus `app.getPreferredSystemLanguages()`, the network
    stack uses the locale alone. The profile session gets the same list through `setUserAgent(ua,
acceptLanguages)`, so the header is now `en-US,en-KR;q=0.9,ko-KR;q=0.8`. `--lang` was rejected:
    it changes Daseo's own locale.
    (d) Electron has no client-hints delegate, so no `Sec-CH-UA*` header was ever sent. One
    `webRequest.onBeforeSendHeaders` listener on the profile session (Electron allows one per
    session; secure URLs only, as Chrome; a header already on the request is kept) adds the three
    low-entropy hints, built from `process.versions.chrome` with Chromium's GREASE seed:
    `"Not-A.Brand";v="24", "Chromium";v="146"`, `?0`, `"macOS"`. Device emulation uses the same
    brand list (it sent `Not_A Brand` 24 first) and the host's platform version for a desktop user
    agent, and an emulating tab's headers follow it (`?1`, `"Android"`; none for an iOS user agent).
    Unchanged on purpose: the user agent string, `navigator.webdriver`, `window.chrome`, and no
    Google Chrome brand. High-entropy hints a server asks for with `Accept-CH` are still not sent.
    Measured in an isolated dev desktop on 2026-10-25 through its daemon's browser tools:
    `typeof __electronLog` `undefined` in the page and a cross-origin frame, automation-named
    window properties `[]` after snapshot, click and evaluate, every header equal to
    `navigator.languages` and `navigator.userAgentData` with and without mobile emulation, and the
    non-interactive Turnstile test still issued a token in about 1 s. Key files:
    `packages/desktop/src/features/{renderer-console-log,browser-profile}.ts`,
    `packages/desktop/src/features/browser-automation/{ipc,device-emulation,aria-snapshot-script}.ts`.

66. **A project's "new workspace" button survives a reconnect** — the owner's report on
    2026-10-26: on the folded Fold 7 the project rows sometimes had the + button and sometimes
    not. A non-git project (the home folder) gets it only when the host supports
    `workspaceMultiplicity`, and the sidebar read a host whose `server_info` had not arrived yet
    (cold start from the replica cache, reconnect) as "not supported". It now reads availability
    (`useHostFeatureAvailabilityMap`): unknown keeps the button, only a host known to lack the
    feature hides it. Key files: `packages/app/src/utils/sidebar-project-row-model.ts`,
    `packages/app/src/components/sidebar-workspace-list.tsx`.

67. **A dictated transcript shows up in the Android composer at once** — the owner's report on
    2026-10-26, the first time dictation ran on the phone (Azure, delta 64): after the pencil
    (accept) or "tap to edit" the transcript was in the draft but the native field still showed the
    old text until the session was reopened. The native field drops a JS replacement whose event
    count it considers stale, and dictation runs while the field is disabled. The root cause on the
    device is not confirmed (wireless debugging was off), so the fix does not depend on it: on
    native a transcript remounts the field (`key` = input generation), which reads the draft as its
    initial text, puts the cursor at the end and refocuses unless the transcript was auto-sent.
    Key file: `packages/app/src/composer/input/input.tsx`.

68. **Agents on the Mac read the phone's logs over the app's own connection** — the owner asked
    on 2026-10-26 for a debug route that works without wireless debugging or Tailscale ADB. The
    Paseo MCP tool `phone_logs` sends `client.debug.collect.request` to the newest connected
    phone (or `clientId`; `list` shows the candidates) and the app answers with
    `client.debug.collect.response`: the last 2,000 JS console lines of every level (an in-memory
    ring installed at startup), on Android the newest 3,000 lines of its own `logcat` (an app
    without log credentials reads only its own UID, so main and `:assistant` both show and no
    consent prompt appears) and the last 5 `ApplicationExitInfo` records with ANR traces. The
    reply is capped near 600 KB. The daemon saves the full dump to `$PASEO_HOME/phone-logs/` and
    returns errors, warnings, exits and logcat W/E/F lines, or `grep` matches. The daemon asks
    only clients whose hello advertises `debug_collect` (`{ platform }`), so older apps never
    see the request. The app must be open or recently backgrounded with its socket alive; a
    sleeping phone times out after 30 s (an FCM wake-up is not built). Error-level events still
    flow on their own through delta 61. Key files:
    `packages/server/src/server/client-debug/`, `packages/app/src/diagnostics/debug-collect.ts`,
    `packages/app/modules/daseo-debug/`. Takes effect with the next release, daemon restart, and
    app build.

69. **The side button always brings Daseo to the front** — the owner's report on 2026-10-26:
    sometimes the long press gave the green microphone dot and no Daseo. The session called
    `startActivity` in `onShow`, which runs before the session window is visible, so Android
    judged it a background launch. A blocked launch into Daseo's existing task delivers the
    intent without moving the task to front (`MOVE_TO_FRONT_AVOID_LEGACY`, `mDoResume=false`). A
    sleeping-top or paused Daseo then ran the quick ask invisibly: 2026-10-26 06:42:19 an empty
    workspace and, 7 s later, a microphone permission error. Now the session disables its own
    window and calls `startAssistantActivity`, the system launch AOSP starts with BAL allowed
    (`ActivityTaskManagerService.startAssistantActivity`). It opens
    `DaseoQuickAskTrampolineActivity`: translucent, `:assistant` process, `showWhenLocked`,
    excluded from Recents. That activity opens Daseo as a foreground activity. On the lock
    screen it first asks for the unlock and opens nothing if that is cancelled.
    `onLaunchVoiceAssistFromKeyguard` goes through `showSession` for the same path. The quick
    ask also waits for `AppState` "active" before it starts the microphone. Each step logs
    under the `DaseoQuickAsk` tag for `phone_logs`. Key files:
    `packages/app/plugins/android-assistant-entry/`, `packages/app/plugins/with-android-assistant-entry.js`,
    `packages/app/src/composer/quick-ask/use-quick-ask-voice.ts`.

70. **Dictation never sends, and a workspace left without a message is deleted** — the owner's
    rules on 2026-10-26. Every transcript lands in the composer, and only the send button sends:
    - The overlay keeps cancel and one confirm (check). The insert-and-send arrow is gone.
    - The keyboard confirm no longer sends.
    - Quick ask has no countdown and no "tap to edit" row.

    When the owner switches from a workspace to another one, the app asks
    `workspace.discard_empty.request` if the workspace has nothing in it. That means no agent,
    no terminal or browser tab, and no typed or sending draft. It never applies to the
    project checkout, a pinned workspace, or one renamed by hand. Screens outside a workspace
    do not count as leaving. The daemon re-checks the same rules plus archived agents and, for
    a Paseo-owned worktree, uncommitted or unpushed changes. It then removes the record: a
    worktree goes through the archive path first so its directory goes too. No archive entry
    remains. In a workspace that stays, empty new-agent tabs close on leaving, unless the tab
    is the last one. Gated by `server_info.features.discardEmptyWorkspace`. Key files:
    `packages/app/src/workspace/discard-empty-on-leave.tsx`, `packages/server/src/server/session.ts`
    (`handleWorkspaceDiscardEmptyRequest`), `packages/app/src/composer/input/state.ts`.

71. **Conversation text grows on its own, sidebar unchanged** — the owner's request on
    2026-10-26: over Parsec from a ThinkPad, the smaller screen made the conversation hard to
    read. A `chatTextScale` app setting (1–2, 10% steps; 1, the old size, is the smallest)
    becomes the theme token `chatTextScale` through `applyAppearance`. It multiplies the font
    size and line height of markdown (`createMarkdownStyles` and its compact variant), the
    user message text, and the composer input. Nothing else reads it, so the sidebar, headers,
    tool rows and settings keep their size. Controls:
    - Settings → Appearance → Fonts, a − / percent / + row.
    - Cmd+Option with + or − on macOS (a PC keyboard's Windows key arrives as Cmd over Parsec).
    - Ctrl+Alt with + or − elsewhere.
    - Cmd with + or − alone still zooms the whole window through the menu.
      The web composer re-measures its height when the scale changes, since no size observer
      sees a theme font change. Key files: `packages/app/src/styles/markdown-styles.ts`,
      `packages/app/src/screens/settings/appearance/`, `packages/app/src/keyboard/keyboard-shortcuts.ts`.
72. **Tables and long URLs read on a phone** — the owner's request on 2026-10-26, after a
    readability review of agent replies. Before, every table cell had `flex: 1`, so a
    four-column table on the phone split ~380dp four ways and wrapped prose a few letters per
    line. Now each column gets a basis from its widest cell, clamped to 3–7em (Hangul counts
    1em, Latin about half), and a grow share by content. A table whose bases exceed the screen
    scrolls sideways inside its border (persistent scrollbar on Android). A table that fits
    fills the width as before. Cells set `width` as well as `flexBasis`: on web a horizontal
    scroll container sizes to max-content, and a cell without a definite width stretched its
    text onto one line. A bare URL longer than 48 characters shows its host and a shortened
    path, with `?…`/`#…` for the query and fragment. Tapping still opens the full address, and
    on web the hover title and selection copy give the full address. Labelled links keep their
    label. Key files: `packages/app/src/components/markdown/table-columns.ts`,
    `packages/app/src/components/markdown/short-url.ts`, the `table`/`th`/`td`/`link` rules in
    `packages/app/src/components/message.tsx`, and the copy-text attribute in
    `packages/app/src/assistant-selection-copy/`.
73. **A running tool row ends in a blinking block caret** — the owner's pick (option A) on
    2026-10-27 after a deep research on working indicators. Before, a light gradient swept
    across the running row's text: a CSS `background-clip: text` sweep on web, an SVG gradient
    under a mask on native. That is Codex's look. The research covered other tools: Claude Code
    cycles stars with verbs, while Gemini CLI, OpenCode and Pi all spin the same braille dots.
    Now the label stays still and the row ends in an accent-colored block that blinks every
    530 ms, the way a terminal waits on a process. From 5 s on, the row's right edge shows the
    elapsed time in mono. The overview group header gets the caret without a time. Reduce
    motion keeps the caret solid, and a retained panel that is off screen stops ticking. A
    tool call's stream timestamp moves with every update, so `agent-stream/view.tsx` pins the
    first time the app saw each call running and drops the pin when it stops. The whole
    shimmer machinery is gone (measuring, keyframes, masked SVG); this replaces the delta 49
    note that reduce motion stills the shimmer. Previews of the four options are in
    `~/paseo-builds/preview/working-indicator.html`. Key files:
    `packages/app/src/components/message.tsx` (`RunningToolCaret`) and
    `packages/app/e2e/browser/tool-call-running-caret.spec.ts`.
74. **An agent's `create_agent` call succeeds on the first try** — the owner's report on
    2026-11-01 that research-worker launches "often" failed. A 30-day audit of Pi sessions
    (2026-10-02..11-01, 716 create calls) found the failures were spelling mismatches, not
    transport errors: 155 worker launches sent `prompt` (`send_agent_prompt` and
    `create_schedule` name the field that way), 18 sent an agent-scoped `cwd`, which routed to
    the legacy placement and failed with a raw schema dump, 5 sent a title over 60 characters,
    3 sent a Pi model id without the `pi/` provider, and 1 sent `settings.model`. Clients such
    as Pi's MCP adapter validate arguments against the advertised schema before sending, so
    the advertised input accepts these spellings and the handler maps them onto the canonical
    args before the strict parse: `prompt` becomes `initialPrompt` (both differing is an
    error), a longer title is cut to 60, `settings.model` completes a bare provider, a value
    whose prefix is not a registered provider gets the one provider that lists it as a model
    id, and an agent-scoped `cwd` runs the subagent there inside the caller's workspace. The
    result also carries its JSON as text, as the MCP spec asks of structured results, so a
    caller that parses text keeps the new agent's id. The tool-call detail shows a `prompt`
    exactly like `initialPrompt`. Key files: `normalizeCreateAgentInput` in
    `packages/server/src/server/agent/tools/paseo-tools.ts`, the "spellings models carry over"
    tests in `packages/server/src/server/agent/mcp-server.test.ts`, and `promptAlias` in
    `packages/protocol/src/paseo-tool-call-detail.ts`.
75. **Files open where the phone can show them, and every file has a tailnet link** — the
    owner's call on 2026-11-01 ("모바일에서도 미리보기를 최대한", "폰에서 보는거 싹다 궁극적으로
    개선"). Delta 62 sent every file on the phone to an Android app, and One UI 8 has no stock
    viewer for the files agents write most, so md, csv, json, and code ended in an empty chooser or
    a share sheet.
    - **Phone routing by extension, before any download** (`assistant-file-links/native-open-route.ts`).
      Markdown, HTML, plain text, logs, data (csv, tsv, json, jsonl, ndjson, yaml, toml, sql, …),
      and source open in the file pane: markdown rendered, HTML in the sandboxed WebView, the rest
      highlighted. png, jpg, gif, and webp open in the zoomable image view. Everything else keeps
      delta 62: pdf, office, HWP, iWork, media, archives, databases, and unknown extensions. SVG,
      HEIC, BMP, TIFF, and ICO stay external too: the daemon reads only png/jpg/gif/webp/svg as
      images and React Native cannot decode SVG, so the pane would show nothing where the gallery
      or Chrome shows the picture. A folder expands Files and a missing path gives a toast
      (delta 90).
      Dotfiles (`.gitignore`, `.zshrc`, every `.env.<stage>`) and well-known text names without an
      extension (`Makefile`, `Dockerfile`, `README`, `LICENSE`, `CHANGELOG`, `Procfile`, …) open in
      the pane too; any other extensionless name stays external. This rule shipped in the 0.5.86
      APK; the Mac app stays 0.5.85 for this delta, since it never uses the phone route.
    - **File pane actions on the phone** (`file-pane/file-actions.tsx`; the `.web.tsx` twin renders
      nothing, so web and the Mac app are unchanged): a `…` menu in the pane bar with "다른 앱으로
      열기" (the delta 62 download and view intent), "공유" (the same download into the share
      sheet), and "링크 복사" when the host has preview links.
    - **Tailnet preview links.** The daemon serves `GET /f/<token>/<name>` inline: Chrome renders
      PDF, HTML, images, video (Range requests), audio, and text; markdown becomes a self-contained
      HTML page (`file-preview/markdown-page.ts`); office, HWP, and archives download and Android
      offers an app. Tokens are 128-bit, reusable, 30 days by default, and persisted as hashes in
      `~/.paseo/preview-links.json`. A link is issued only for a regular file under home or temp
      space and the check repeats on every request. The route sits before the daemon password and
      accepts the allowlisted hosts plus the preview host (threat model in `SECURITY.md`). Two ways
      in: the agent tool `preview_link` (`{ path }` → `{ url, expiresAt, fileName, mimeType }`), and
      the app's "링크 복사" over `fs.preview_link.create.request`, gated on
      `server_info.features.previewLinks` (true only when a base URL is set).
    - **Setup on this Mac.** `~/.paseo/config.json` carries
      `"previewLinks": { "baseUrl": "https://mac.tail29eaf5.ts.net/f", "ttlDays": 30 }` under
      `daemon` (env `PASEO_PREVIEW_LINKS_BASE_URL` / `PASEO_PREVIEW_LINKS_TTL_DAYS` win), applied by
      `paseo daemon reload` without a restart. The config schema is strict, so a daemon older than
      this delta refuses to start with the key in place: remove it before rolling back. Tailscale
      Serve mounts the route tailnet-only with
      `Tailscale serve --bg --set-path=/f http://127.0.0.1:6767/f` (the CLI is
      `/Applications/Tailscale.app/Contents/MacOS/Tailscale`; rollback `serve --set-path=/f off`).
      The `/` mount for the APK folder stays as it is.
    - **Mac fix.** A link with a line reference (`report.pdf:3`, `notes.md:12`) now reaches the
      Electron opener as `reveal`, so it is selected in Finder as delta 62 says instead of opening
      in its app.
    - **Key files:** `packages/server/src/server/file-preview/`,
      `packages/app/src/assistant-file-links/native-open-route.ts`, `use-file-link.ts` and
      `use-open-file-externally.ts` beside it, `packages/app/src/file-pane/file-actions.tsx`,
      `packages/desktop/src/features/opener.ts`, and the daemon test
      `packages/server/src/server/daemon-e2e/preview-links.e2e.test.ts`.
76. **A scheduled run keeps its session** — the owner's call on 2026-11-02 ("세션들 다 기본값
    남았으면": an archived run hides what it did and how it ended). Upstream archives a
    new-agent run's workspace at its first idle unless the schedule sets `archiveOnFinish:
false`; that default is now `false` in the daemon (`schedule/service.ts`
    `shouldArchiveScheduleRunWorkspace`) and in the schedule form's initial state. A run that
    produced no agent still archives its empty workspace; `archiveOnFinish: true` still archives
    as before, and the `Archive on finish` switch in the form sets it explicitly. The seven
    schedules active on 2026-11-02 were set to `false` over `schedule/update` the same day
    (the MCP `create_schedule`/`update_schedule` tools and the CLI carry no archive flag; the
    app form and the RPC do). Tests: `service.test.ts` "a schedule that says nothing about
    archiving keeps its run session", `schedule-form-model.test.ts` create defaults.
77. **Claude plans carry their current names** — the owner's request on 2026-11-02. Anthropic
    renamed Max 20x to Ultra and Max 5x to Max on 2026-10-30, but the OAuth credential still
    says `subscriptionType: "max"` with the old tier (`default_claude_max_20x`), so the provider
    usage card read "Max 20x". `buildClaudePlan` in
    `packages/server/src/services/quota-fetcher/providers/claude.ts` maps `max` + `20x` to
    `Ultra` and `max` + `5x` to `Max`; every other plan keeps upstream's `<Type> <tier>` label.
    Test: `service.test.ts` "labels the old Max 20x and Max 5x credentials by their current
    names".

78. **Passkeys work in the browser, served by an agent-owned software authenticator** — the
    owner's request on 2026-11-02 after a ChatGPT sign-in asked for a passkey and nothing
    happened. Measured: Electron enables no platform authenticator, so a page's
    `navigator.credentials.get()` hung with no dialog past its own timeout; the macOS passkey
    sheet (iCloud Keychain, 1Password) is out of reach because Chromium gates it on Apple's
    `com.apple.developer.web-browser.public-key-credential` entitlement and Electron 45's
    `platformPasskeys` serves only an app's own associated domain. Every browser webview and
    popup now gets Chromium's CDP virtual authenticator (`WebAuthn.enable` +
    `addVirtualAuthenticator`: ctap2, internal transport, resident keys, user verification,
    backup flags) re-installed on every main-frame commit. Chromium 146 (Electron 41) drops the
    environment on each navigation; Chromium 152 (Electron 44) keeps it and refuses a second
    internal authenticator, so each reinstall first removes the tab's previous one (delta 82).
    Credentials a site registers arrive through
    `WebAuthn.credentialAdded` and are kept in `userData/browser-passkeys.json` (0600, private
    keys `safeStorage`-encrypted) and added to every other open tab; `credentialAsserted`
    updates the counter everywhere so no tab signs with a stale count; the browser profile
    session's `select-webauthn-account` answer is required (Electron cancels a discoverable get()
    without it). Since delta 102 that answer signs in only on request: page load never signs in,
    and the "most recently used" pick is gone. A site with no stored passkey fails in a
    few ms with `NotAllowedError` instead of hanging, so the agent takes the password or code
    route. New MCP tool `browser_passkeys` (`list` / `status` / `delete`; never the keys).
    `PASEO_BROWSER_PASSKEYS=0` turns it off. Key files:
    `packages/desktop/src/features/browser-automation/passkeys.ts`, the `passkeys` branch in
    `service.ts`, `configureBrowserPasskeys` in `packages/desktop/src/main.ts`,
    `packages/protocol/src/browser-automation/rpc-schemas.ts`, `browser_passkeys` in
    `packages/server/src/server/browser-tools/tools.ts`. Tests: `passkeys.test.ts`, protocol and
    tools tests, and the real-Electron `passkeys` capture-harness group (register, sign in from
    another guest and after a navigation, status, delete).
    The store never asks `safeStorage` at startup: its first call reaches the macOS keychain
    synchronously on the main thread and can wait on a keychain prompt, and asked from
    `configureBrowserPasskeys` (before any window) it kept 0.5.88 from opening a window, so the
    GUI render smoke failed and 0.5.88 never activated (measured 2026-11-04 with `sample`: main
    thread in `SecItemAdd` → `AuthorizationCopyRights`). The cipher is asked when a passkey is
    added or the storage mode is reported; an existing file's `encrypted` flag is read from disk.

79. **History finds sessions by what was said and what was meant, and leaves sub-agents out** —
    the owner's request on 2026-11-04 after measuring that 1,689 of 2,488 agent records (68%) were
    agents another agent created and that title-only search found 0 of 18 sessions described in a
    sentence. Plan: `~/.pi/agent/plans/-Users-ddgk/2026-11-04-daseo-history-search.md`.
    - **Sub-agents hidden.** History lists and searches only agents without
      `paseo.parent-agent-id` unless the request sets `includeSubagents` (the "Include sub-agents"
      switch). Absent means hidden for every client, so an older phone app also stops listing
      workers; its parsing is unaffected. Detached agents and scheduled runs stay visible.
    - **Message bodies.** An index (`$PASEO_HOME/search/history-index.sqlite`, `node:sqlite` FTS5
      trigram) holds the owner's messages and the assistant's answers of every root session —
      never tool output, reasoning, or `origin: "system"` prompts. Trigram cannot match 1–2
      character tokens ("규칙"), so those fall back to a LIKE scan. Contiguous assistant rows are
      joined into one message as the app renders them: some timelines stream one answer as
      hundreds of chunk rows (the first real build held 532,674 "messages" averaging 20 chars;
      joined, 24,280 averaging 463). Sessions from before Paseo timelines (152 on this Mac) are
      read from the Pi session file in `persistence.nativeHandle` through `PiHistoryMapper`.
      The first build runs in the background 5 s after start (799 roots, 138 s measured, 30,954
      messages, 12.3 MB); queries take 1–100 ms including snippets. After
      that each committed timeline change syncs only that agent and only the new rows
      (`FileBackedAgentTimelineStore.onCommittedChange`), and a record write that changes whether an
      agent is a root session (a detach rewrites labels and nothing else; a new agent exists before
      its first row) syncs it too (`AgentStorage.onRecordChanged`). The file is a derived cache: delete it to
      rebuild; a schema change rebuilds.
    - **Meaning.** `multilingual-e5-small` (q8 ONNX, 384 dims, Hub revision `761b726d`, sha256
      pinned) downloads once into `$PASEO_HOME/models/history-search/` and runs only in a separate
      worker process (`Paseo History Search`, about 520 MB resident, started on demand, stopped
      after 5 minutes idle, batches of 8, lowered CPU priority). Sessions are up to 12 evenly
      sampled 1,000-char windows; a session scores as its best window. Runtime is
      `onnxruntime-node` 1.21.0 + `@huggingface/tokenizers` directly rather than
      `@huggingface/transformers` (which adds onnxruntime-web and sharp); token ids are identical
      and single-text vectors match transformers.js at cosine 1.000000. `sherpa-onnx-node` has no
      generic ONNX session, so it cannot host this model. `after-pack.js` keeps only the target's
      `onnxruntime-node/bin/napi-v3/<platform>/<arch>`. Checked under Electron 41's own runtime
      (`ELECTRON_RUN_AS_NODE`): ONNX Runtime loads and embeds, and `node:sqlite` has FTS5 trigram;
      a packaged build was not made for this delta. Until the model is ready, search is keyword-only
      and the screen says so.
    - **Ranking.** Title (the existing ranker), body keyword (BM25, a message as the unit of term
      frequency, OR across words), and semantic (top 30) are fused by reciprocal rank (k = 60). A search waits at most 1.5 s for the semantic list
      (measured: warm query 2–3 ms, cold worker 508 ms, queued behind an 8-passage batch 584 ms); past
      that it answers with title and keyword results (rows carry no `semantic` source) while the query
      embedding finishes and warms the worker.
      `searchScore` is `1 / rrf` so multi-host merging still sorts ascending. Each result carries
      `searchSnippet` (best message, marked ranges, `seq`, and `anchorSeq` = the user row that
      starts its turn) and `searchSources`.
    - **Opening at the message.** A row press records `anchorSeq` in
      `stores/timeline-jump-store.ts`; the stream view loads that window and scrolls there
      (`useTimelineSeqJump`, extracted from the chat outline). Only user rows carry timeline
      positions in the app, so an answer opens at the prompt of its turn. Native gained
      `scrollToMessage` (inverted FlatList, `viewPosition: 1`).
    - **"AI로 찾기".** `agent.history.ai_rank.request` sends the top 20 to the metadata model
      (Luna low, same selection as workspace auto-titles) with a card per session (title, date,
      first owner message, last answer, matching passage). Only on the button, 20 s server timeout;
      failure keeps the plain order with a one-line notice.
    - **Status.** `agent.history.get_search_status.request` reports keyword `indexing n/N` and
      semantic `downloading | indexing | ready | failed`; the screen polls it every 3 s only while a
      query is typed and the index is still building, and refetches once it settles.
    - **Gates.** `server_info.features.agentHistorySubagentFilter`, `agentHistoryContentSearch`
      (false when `node:sqlite` is missing, Node < 22.5), `agentHistoryAiRank`. Env
      `PASEO_HISTORY_SEARCH=0` turns content search off, `PASEO_HISTORY_SEMANTIC=0` keeps it
      keyword-only; there is no config.json key, so a rollback never meets an unknown key. Test
      daemons leave it unset and keep title-only search.
    - **Key files:** `packages/server/src/server/history-search/`, `listFetchAgentsEntries` and
      the two handlers in `session.ts`, `packages/app/src/hooks/use-agent-history*.ts`,
      `screens/sessions-screen.tsx`, `components/agent-list.tsx`,
      `agent-stream/use-timeline-seq-jump.ts`. Tests: `history-search/*.test.ts` (synthetic
      18-topic fixture in `test-utils/`, never real transcripts), the real-model
      `semantic/history-semantic.local.e2e.test.ts` (skipped unless the model is installed or
      `PASEO_HISTORY_E2E_DOWNLOAD=1`), `messages.history-search.test.ts`, and the sub-agent case in
      `session.workspaces.test.ts`.

80. **A report for the lead gets through, and one finish is one notice** — the owner's report on
    2026-11-05: a phase-10 implementer ended its turn at 11:20 KST with "waiting for the lead's QA"
    while its own HYM push-gate wait was still pending, delta 29 kept "finished" quiet, the lead
    never heard, and the owner typed "GO" in the child's tab, skipping the lead's review. Separately,
    a lead that sent seven follow-ups to a running implementer on 2026-11-04 received the same finish
    notice seven times, because every `send_agent_prompt` with notify-on-finish added a watcher.
    - **`[lead review]`.** When a child goes idle with background waits pending and its last
      message has a line that is exactly `[lead review]` (any case), the caller gets a non-terminal
      "is waiting for your review" notice with that message, once per distinct message, and the
      watch continues. The later finish is delivered only if the child then says something other
      than that report or `[wait noted]`; otherwise the watcher ends quietly and leaves the journal.
      Without the marker delta 29 is unchanged (a child that ends its turn to let a build run stays
      quiet). pi-local's delegate-implementation skill tells implementers to end every stop for the
      lead with the marker.
    - **One watcher per (child, caller).** A new watcher for the same pair stops the previous one
      in memory (the journal entry is shared and stays). Delta 106: it refreshes the live one.
    - **Key files:** `packages/server/src/server/agent/agent-prompt.ts` (`asksForLeadReview`,
      `liveFinishWatchers`, `reportReviewIfAsked`, `finishAfterReview`), tests in
      `agent-prompt.test.ts` ("lead review and one watcher per pair"). Takes effect with the next
      release and daemon restart.
81. **The browser keeps Electron's own user agent, so Cloudflare's human check passes** — the
    owner's report on 2026-11-06: signing in at dash.cloudflare.com in Daseo showed "There was a
    problem with verification", the Turnstile widget failed with 600010 and was recreated about
    every 1.2 s, and Sign in stayed disabled; debug.challenges.cloudflare.com still said "No
    automation detected". Delta 26's plain Chrome string was the cause. A bare Electron 41.10.6
    harness on the same Mac and network, fresh profile per run: the native string (with or without
    the `Paseo/<v>` token) passed 5 of 5 (`cf_challenge_response` 752-773 chars, no 600010), the
    stripped string failed 2 of 2 (600010 15-16 times, empty response). t3code PR #7110 measured
    the same on Linux with Electron 41.5 and 44.1. Google sign-in reached the password step with
    both strings; steps after the password were not checked. Ruled out: a dedicated worker reports
    the same user agent as the page, and the harness had no debugger attached.
    - The profile session keeps `session.getUserAgent()` and only passes delta 65's
      Accept-Language list to `setUserAgent`. Client hints stay Chromium-only, matching an
      Electron user agent. Device emulation still overrides per tab, and tabs on the sites delta
      158 lists present a plain Chrome identity.
    - **Key files:** `packages/desktop/src/features/browser-profile.ts`
      (`applyPaseoBrowserProfileUserAgent`), `packages/desktop/src/main.ts`, test in
      `browser-profile.test.ts`. Takes effect with the next release (the session is configured at
      app start).

82. **Electron 44** — the owner's call on 2026-11-06 to leave Electron 41, which reached end of
    support. Daseo moves to the latest 44.x (44.10.2, Chromium 152) rather than 45, because
    upstream Paseo ships 44.2.0 (#4322, 41.2.0 → 44.2.0 in one step) and 45 removes globals
    from sandboxed preloads. Hand-ported from #4322: the main-process clipboard moves to
    Electron 44's W3C `clipboard.read()`/`write([ClipboardItem])` (the old `readImage`,
    `writeImage`, and object `write` are gone; text and image are written as one item), the
    profile clear swaps the removed `websql` storage type for `shadercache`,
    `minimumSystemVersion: "13.0.0"` (Electron 44 needs macOS 13), and the desktop test script
    runs `install-electron` first (Electron 42 dropped the postinstall download; `require("electron")`
    still downloads on first use). The updater diagnostics in #4322 are not carried: Daseo ships
    no updater.
    - **Fork-only changes the upgrade needed.** Electron 43 opens a file dialog without
      `defaultPath` in Downloads instead of the folder last picked from; the open dialog now
      remembers the last selection's folder for the app session (the first dialog after launch
      starts in Downloads). Passkeys: the virtual authenticator now survives navigations (see
      delta 78), so the reinstall removes the previous one and a half-loaded authenticator is
      removed on failure; on 44 without this the `passkeys` harness group failed with "Chrome only
      supports one internal authenticator per environment" and a tab kept serving stale counters.
    - **Verified on 44.10.2:** capture-harness groups `permanent-parking`, `automation`,
      `passkeys`, `frames-network`, `debugging`, `tab-lifecycle` pass; under
      `ELECTRON_RUN_AS_NODE` ONNX Runtime loads the History model, `node:sqlite` FTS5 trigram
      matches, and node-pty spawns. The `browser-profile` group times out on `did-attach` on 41.10.6
      too, so it is not a 44 regression. The `automation` group's focused-iframe shortcut check
      failed once in five 44 runs (zero in five on 41): the iframe receives the shortcut policy by an
      asynchronous request after its preload starts, and the check presses the key right after the
      frame loads.
    - **44.11.5 (2026-11-23).** Patch bump for security fixes: Node 24.22.3 (44.11.4), and Web
      Worker requests to non-network schemes now pass through `protocol.handle()` and `webRequest`
      (44.11.5). Needed no source change: the `app://` handler serves path-checked files to any
      requester, the app starts no Workers, and the profile's `onBeforeSendHeaders` listener only
      matches http(s) and wss. Node ABI stays 149, so native modules need no rebuild. Verified:
      desktop unit tests and typecheck; the six capture-harness groups above pass (`automation`
      5 of 5, including the focused-iframe shortcut check); under `ELECTRON_RUN_AS_NODE` the
      History model embeds, `node:sqlite` FTS5 trigram matches, and node-pty spawns.
    - **44.11.6 (2026-11-28).** Patch bump, Chromium 152.0.7977.169 and Node 24.22.3 unchanged
      (ABI 149). Upstream fixes: `webFrame.setSpellCheckProvider` renderer crash, `AudioParam`
      `setValueCurveAtTime`/`cancelAndHoldAtTime` crashes, `dialog.showMessageBox()` missing
      `response` with an aborted `signal`, `prefers-contrast` ignoring the system setting, and
      `webContents.centerSelection()` on Windows and Linux. Needed no source change: Daseo calls
      `showMessageBox` without a `signal` and uses none of the others. Verified: typecheck,
      desktop unit tests (with `DASEO_DISTRIBUTION` unset; a session inherits `=1` from the
      daemon, which fails the distribution and updater tests), the release contract test, the
      GUI render smoke, and under `ELECTRON_RUN_AS_NODE` ONNX Runtime loads, `node:sqlite` FTS5
      trigram matches, and node-pty spawns.
    - **44.13.2 (2026-12-17).** Patch bump over 44.12.0-44.13.2: Chromium 152.0.7977.169
      unchanged, Node 24.22.3 → 24.24.0 (ABI 149, native modules need no rebuild), upstream
      security backports (ANGLE, Chromium, Dawn, V8, Skia, WebRTC and others), `<webview>`,
      DevTools and dialogs no longer using a moved `WebContentsView`'s old window, and Node timers
      in the renderer surviving a reload. 44.13.1 and 44.13.2 carry no notes. Needed no source
      change. The same release takes electron-log 5.4.4, electron-updater 6.8.11 and turndown
      7.2.5 (desktop-only, no code change); electron-builder (pinned 26.15.3, packaging), ws, zod
      and vitest (shared with other workspaces) stay. Verified: typecheck, desktop unit tests, the release contract test, the six
      capture-harness groups above, the GUI render smoke on the packaged and signed build, and
      under `ELECTRON_RUN_AS_NODE` ONNX Runtime loads, `node:sqlite` FTS5 trigram matches, and
      node-pty spawns.
    - **45.8.0 (2026-12-17).** Major bump: Chromium 156.0.8078.149, Node 24.24.0, Node ABI
      149 → 150 (onnxruntime-node and node-pty are N-API and load unchanged). Checked against the
      45.0 breaking changes: both preloads use only `electron` and keep working without the
      removed sandbox `Buffer`/`events`/`timers`/`url`; every window and guest is sandboxed, so
      the `window.open` process split never applies; the permission handlers deny only
      `notifications`, so `display-capture` stays granted; Daseo uses no `safeStorage`,
      `contentTracing`, `desktopCapturer` or ASAR file descriptors. Two source changes:
      Electron 45 replaces `window.prompt` natively with a function named `prompt` that prints as
      native code, so the prompt restore script (delta 93) took it for Chromium's and kept the
      throwing one (harness group `dialogs`: "prompt() is not supported."); it now always takes the
      prompt from a temporary about:blank frame (`page-dialog-hook.ts`, test "does not mistake
      Electron 45's native replacement"). The `console-message` listener reads the event object
      instead of the positional arguments Electron 47 removes (it printed a deprecation warning).
      Verified: typecheck, desktop unit tests, the release contract test, capture-harness groups
      `permanent-parking`, `automation`, `passkeys`, `frames-network`, `debugging`,
      `tab-lifecycle`, `cross-origin-frames`, `delta92`, `tab-reliability`, `tab-discard`,
      `dialogs`, `page-settle`, `click-effect` (`browser-profile` still times out on `did-attach`,
      as on 41 and 44); under `ELECTRON_RUN_AS_NODE` ONNX Runtime embeds with the History model,
      `node:sqlite` FTS5 trigram matches, node-pty spawns; a signed packaged copy with its own
      userData (`PASEO_ELECTRON_USER_DATA_DIR`) and daemon opened a tab, filled a cross-origin
      frame field, reported passkey status, read console levels, opened and cancelled the file
      dialog, and read a clipboard image. `webContents.canGoBack`/`canGoForward` still print a
      deprecation warning (deprecated since 32, not scheduled for removal).
    - **45.8.2 (2026-12-22, 0.5.190).** Patch bump: Chromium 156.0.8078.149 → .159 only (45.8.1
      and 45.8.2 notes list nothing else); electron-builder 26.18.0. Shipped with the same-major
      update of every workspace. Needed no desktop source change. Verified: typecheck, desktop
      unit tests, the release contract test, the signed packaged build; the capture-harness groups
      and the GUI render smoke were not re-run for this Chromium-only step (the activation runs
      the render smoke).
    - **Key files:** `packages/desktop/package.json`, `electron-builder.yml`, `src/main.ts`
      (copy-element, clipboard image), `src/features/clipboard-image.ts`,
      `src/features/dialog-directory-memory.ts`, `src/features/dialogs.ts`,
      `src/window/window-manager.ts`, `src/features/browser-profile.ts`,
      `src/features/browser-automation/passkeys.ts`, with their tests and
      `src/daemon/desktop-packaging.test.ts`.

83. **A Pi dialog that closes on its own closes in Daseo too** — the owner's report on
    2026-11-07: after `/claude-auth login` finished through the browser, the "paste the
    authorization code" card stayed on screen. Pi's RPC mode settles a dialog whose extension
    AbortSignal fires, or whose timeout passes, inside Pi without telling the client, so the
    request stayed in `pendingExtensionUiRequests`. pi-local now patches the installed Pi core
    (`scripts/pi-core-patches.mjs`, applied by its bootstrap after every Pi install) to print
    `{"type":"extension_ui_dismissed","id"}` at both settle points; the Pi provider deletes the
    pending request and emits `permission_resolved` (deny, "Dismissed by Pi"), which removes the
    card on every client. Stock Pi never sends the event, so nothing changes without the patch.
    - **Key files:** `packages/server/src/server/agent/providers/pi/agent.ts`
      (`handleExtensionUiDismissed`), test in `agent.test.ts`. Daemon-only; takes effect with
      the next release.
84. **Under memory pressure, idle agents unload after 30 minutes instead of 60** — the owner's
    2026-11-07 RAM review (24 GB Mac, 155 pressure warnings in 20 days). Lowering delta 33(d)'s
    60 minutes to 30 everywhere was measured and rejected: a Pi resumed after 30-60 idle minutes
    still read a median 94.8% of its prompt from cache (8 daemon-restart resumes vs 94.97% for
    212 that stayed alive), but the Claude bridge's keep-warm request (53 minutes after the last
    request, contexts over 100k) runs inside the Pi process and dies with it, so 30 minutes would
    end every keep-warm and turn 60-113-minute returns into full cache rewrites, for about 0.2 GB
    saved on average. So, like delta 43 for tabs, only while the macOS pressure level
    (`kern.memorystatus_vm_pressure_level`) is 2 or 4 does the sweep use
    `agents.pressureIdleUnloadMinutes` (default 30; 0 turns it off; ignored when not shorter than
    `idleUnloadMinutes`, and nothing unloads when `idleUnloadMinutes` is 0). Every delta 33(d)
    blocker still applies. The level is read only when some agent is idle between the two
    thresholds; a pressure-driven sweep logs `idle_agent_unloader.memory_pressure`.
    - **Key files:** `packages/server/src/server/agent/idle-agent-unloader.ts`
      (`readMemoryPressureLevel`, `DEFAULT_PRESSURE_IDLE_UNLOAD_MINUTES`), `bootstrap.ts`,
      `config.ts`, `persisted-config.ts`; tests in `idle-agent-unloader.test.ts`. Daemon-only;
      takes effect with the next release.
85. **Coupang links open in the Coupang app on the phone** — the owner's report on 2026-11-08:
    tapping a Coupang product link (`https://www.coupang.com/vp/products/<id>`) in an agent
    answer opened the default browser, and Coupang answered with its block page ("입력하신
    페이지주소는 사용권한이 제한된 페이지입니다") from the phone's mobile-carrier IP. The link was right;
    Coupang blocks the browser. On Android, `openExternalUrl` now first offers an http(s) link
    whose host is in `ANDROID_APP_LINK_PACKAGES` to that app: today only `coupang.com` and its
    subdomains → `com.coupang.mobile`. Add other shops to that table only.
    - (Delta 158 replaces the share-link rewrite with the app's own `coupang://product` and
      `coupang://search` links.)
    - **Share-link rewrite.** On the Fold with 0.5.96 (owner, 2026-11-08 evening), `www`
      `/vp/products/<id>` and `m` `/vm/products/<id>` links still opened the browser, while
      `https://link.coupang.com/re/CSHARESDP?pageKey=<id>` opened the product in the app: the
      app's filters take only `link.coupang.com`, the one host whose `assetlinks.json` lists
      `com.coupang.mobile`. So `toAndroidAppUrl` turns those two product-page shapes into the
      app's own share-link form, carrying `itemId` and `vendorItemId` when they are all digits,
      and adds no `lptag` or other affiliate parameter. Other Coupang links go to the app as
      they are. The browser fallback always gets the original URL, so a phone without the app
      sees the normal product page, not a share redirect.
    - **Mechanism.** The local module `DaseoAppLinks` starts a VIEW intent with `setPackage`,
      `CATEGORY_BROWSABLE`, and `FLAG_ACTIVITY_NEW_TASK`. Naming the package lets the app's own
      link filter take the URL even without a verified App Link, and keeps the browser and the
      chooser out. When the app is missing or has no activity for the link
      (`ActivityNotFoundException`), or the call fails, the link goes once to `Linking.openURL`,
      the browser path from before. `expo-intent-launcher` cannot do this: it applies
      `packageName` only together with an activity class name, and its `startActivityForResult`
      promise stays pending until the opened app returns.
    - **Not changed:** iOS (the module is Android-only), the Mac app and web (the `isWeb` branch),
      other links, and the file routing of delta 75.
    - **Not verified here:** the tap on a rewritten product link (no ADB access); the evidence is
      the owner's tap on a hand-written share link. Search and category links are not
      rewritten; since the app's filters take only `link.coupang.com`, expect them in the
      browser.
    - **Key files:** `packages/app/src/utils/android-app-links.ts` (table, resolver, rewrite),
      `open-in-android-app.ts`, `open-external-url.ts`, tests in `android-app-links.test.ts` and
      `open-external-url.test.ts`, and `packages/app/modules/daseo-app-links/`. Shipped in APK
      0.5.96, share-link rewrite in 0.5.97; the Mac app is unaffected.

86. **The phone stops paying for Daseo when nobody looks at it, and the sidebar crash is gone** —
    the owner's report on 2026-11-09 (battery, "error when I open it"), measured on the Fold 7.
    With Daseo last on screen and the screen off, the process stayed `TOP_SLEEPING` (not cached,
    not frozen) and kept receiving and rendering the live agent stream: 2.3–3.1 CPU-s per minute
    on the main thread, peaks of 25 CPU-s per minute while agents streamed, 771 mAh of screen-off
    CPU in one day, and two `excessive cpu` kills. Separately the whole app fell into
    RootErrorBoundary nine times (10-26..11-09) with "Unable to find node on an unmounted
    component", stack `attachHandlers` → `MountRegistry.gestureWillMount` → `forEach` →
    `updateDetector` → `findNodeHandle` under `MobileSidebar`'s `GestureDetector`.
    - **Crash.** react-native-gesture-handler's mount listener (`useMountReactions`) updates every
      detector whose gesture is related (`simultaneousWith`, `requireToFail`, `blocksHandlers`)
      to a gesture that is mounting. When one detector unmounts and a related one mounts in the
      same commit, React runs the old detector's layout cleanup (`isMounted = false`) before the
      new one's `attachHandlers`, but removes the old listener only with passive effects, so the
      listener calls `findNodeHandle` on an unmounted component. Upstream fixed it in
      software-mansion/react-native-gesture-handler#4268 (2.33.0) with an `isMounted` guard;
      `patches/react-native-gesture-handler+2.28.0.patch` carries that guard in `src`,
      `lib/module` and `lib/commonjs`. Upgrading to 2.33 was rejected for now (unverified with
      RN 0.81.5, Expo 54, Reanimated 4.3, and the existing Android orchestrator hunks). Regression
      test: `packages/app/src/mobile-panels/rngh-mount-reactions.test.tsx` reproduces the
      commit order with the real `useMountReactions` and fails without the guard.
    - **Background suspend.** After 30 s out of view (AppState not `active`), counted in awake,
      unfrozen time by the native timer, every host connection is suspended (a phone that sleeps
      or freezes the app first never fires it; delta 128 covers that return): `DaemonClient.suspend()` drops the
      transport and stops reconnecting but keeps the client, its listeners and subscriptions;
      the host reads `idle` (not offline or error, so no reconnect toast and no error state).
      Showing the app again resumes at once with `ensureConnected()`, and the host's normal
      online transition re-bootstraps the directories and catches the viewed timelines up, the
      same path as a dropped relay. Probing and connection switches wait while suspended. A
      return within the grace (a permission or credential prompt, copying a code) never
      disconnects. Dictation and voice sessions hold the connection until they end. Web and
      Electron never suspend (`index.ts` is a no-op; `index.native.ts` does the work).
    - **Why a native timer.** React Native's JS timers run on Choreographer frames and stop at
      `onHostPause` (`JavaTimerManager`), so a JS `setTimeout` started on leaving the screen
      would fire only on return. The local module `DaseoBackgroundSuspend` runs the grace on a
      main-looper `Handler` and emits an event; socket messages and module events still reach JS
      while paused, which is why the stream kept costing CPU.
    - **The 60 Hz loop that ran with the screen off.** With the Activity stopped and no frame
      drawn, the main thread still woke about 62 times a second (1.3 CPU-s per minute even
      when no host was connected). simpleperf on a `PASEO_PROFILE_BUILD=1` APK put half of all
      main-thread samples in `worklets AnimationFrameQueue.executeQueue`, the UI-runtime
      `requestAnimationFrame` queue: worklets 0.8.3's `WorkletsModule` implements
      `onHostPause` but never registers itself as a lifecycle listener, so the queue never
      pauses. `patches/react-native-worklets+0.8.3.patch` backports
      software-mansion/react-native-reanimated#10196 (worklets 0.10.4/0.12: register in
      `initialize`, unregister under a lock in `invalidate`) and adds one thing upstream lacks:
      React Native replays only `onHostResume` to a listener added late, so a module
      initialized while the Activity is not resumed (a cold start behind the lock screen)
      starts its queue paused. Remove the patch when worklets reaches 0.10.4.
    - **Known remaining cost (not fixed): cold start behind the lock screen.** Started with the
      screen off and the keyguard up, the host resumes and pauses 20 ms apart while React is
      still being created. `ReactContext.addLifecycleEventListener` replays `onHostResume` to a
      listener added while the state is `RESUMED` through a UI-thread runnable that does not
      re-check the state, so a listener registered in that window (React Native's
      `JavaTimerManager`) gets the pause first and the stale resume after it, and keeps its timer
      frame callback posting at the display rate: about 62 main-thread wakeups a second,
      0.6–0.9 CPU-s per minute, 3 of 3 cold starts on the Fold 7 (2026-11-09). It lives in the
      prebuilt `react-android` AAR, which a patch-package source edit cannot reach; a candidate
      for an upstream React Native report. A normal "used, then screen off" pause is unaffected.
    - **Memory on suspend.** React Native runs a Hermes collection only on
      `TRIM_MEMORY_BACKGROUND` or worse, which an app left on top with the screen off never
      gets, so delta 63's stale shadow-node revisions stay alive. On suspend the same module
      raises `TRIM_MEMORY_RUNNING_CRITICAL` through `MemoryPressureRouter`, as delta 63's
      watchdog does. Measured by hand on 0.5.97 (9.7 h process, backgrounded): native heap
      allocated 360 → 267 MB, TOTAL PSS 745 → 674 MB; Views unchanged at 6,974.
    - **Measured on the Fold 7 (0.5.98, 2026-11-09).** The daemon logged the phone's disconnect
      30–31 s after every departure in his own use (16:26:02 → 16:26:33, 16:42:26 → 16:42:56,
      17:08:57 → 17:09:27); a fold mid-use (Activity recreated in 2 s) kept the connection.
      Returning reconnected in under 1 s (16:43:13.5 → 16:43:14) with the timeline on screen at
      once and no error, offline banner or reconnect toast. Pushes sent while suspended reached
      the phone 1 s later (16:28:15 → 16:28:16, 16:29:12 → 16:29:13). Out of view after the
      grace: 0 CPU ticks per minute for three minutes (17:13–17:15, another app in front).
      Memory of one process, in view → 30 s after leaving: TOTAL PSS 699 → 596 MB, native heap
      280 → 220 MB, Views 3,125 → 2,629. No RootErrorBoundary report since 0.5.98 was
      installed. Still a large foreground cost while in use (main thread 30–43 CPU-s per
      minute): upstream software-mansion/react-native-reanimated#10553, the UI-runtime frame
      loop re-arming every frame while visible, is one candidate; not part of this delta.
    - **Sidebar rows without a kebab (owner's report the same day): not reproduced.** On 0.5.98 the
      Fold showed the ⋮ kebab on every workspace row unfolded (project and status grouping),
      right after a suspend and resume, and on the cover screen. In code every row renderer
      (project, status, pinned) passes its archive action, and on touch the kebab hides only
      under the keyboard-shortcut badge, which Android never raises. The shared rule moved to
      `packages/app/src/components/sidebar/trailing-action-visibility.ts` so
      `sidebar-workspace-trailing-actions.test.ts` pins it without React Native: on a touch
      screen every row with row actions shows the kebab and reserves its width, whatever the
      trailing preference or row content. A next sighting needs a screenshot of that sidebar.
    - **Not changed:** server, protocol, relay, desktop and web behavior; push still comes from
      the daemon's presence policy (a suspended phone is not a connected client).
    - **Key files:** `packages/app/src/runtime/background-suspend/` (`controller.ts` grace and
      holds, `index.native.ts` wiring), `HostRuntimeController.suspend/resume` and
      `HostRuntimeStore.setBackgroundSuspended` in `packages/app/src/runtime/host-runtime.ts`,
      `DaemonClient.suspend` in `packages/client/src/daemon-client.ts`,
      `packages/app/modules/daseo-background-suspend/`, `patches/react-native-worklets+0.8.3.patch`
      (registered in `scripts/postinstall-patches.mjs`), tests in `controller.test.ts`,
      `host-runtime.test.ts` and `daemon-client.test.ts`.

87. **The phone stops redrawing the whole screen for a spinning ring** — the owner's request on
    2026-11-09 after the foreground profile: Daseo used 72 CPU-s per minute with a finished
    conversation on screen, 77 with an agent running quietly and 90 while text streamed
    (KakaoTalk averages about 7), with 82–95% janky frames while agents ran. simpleperf on a
    profileable 0.5.99 put 85% of the main thread under `NodesManager.performOperations` →
    `ShadowTree::commit` → Yoga `layoutTree`: every frame, the status rings' rotation and the
    loader dots' opacity were committed to the shadow tree and the whole screen was laid out
    again (Yoga's pixel rounding showed up as `fmod`). Streaming added a React commit every
    display frame from delta 51's paced reveal.
    - **Fast path for animated styles.** `packages/app/package.json` turns on Reanimated's
      static flag `ANDROID_SYNCHRONOUSLY_UPDATE_UI_PROPS` (Reanimated 4.0+, off by default):
      transform, opacity and colours apply to the native view without a commit or layout.
    - **Tap targets stay where they are drawn.** With the fast path the shadow tree lags behind
      a view that slid, and React Native's Pressability measures from the shadow tree, so a
      pressable inside it can lose `onPress` on the first touch move (Reanimated documents
      this; settled styles re-sync only after a second). In `performOperations` Reanimated
      takes a view off the fast path as a whole when its animated style holds any property
      outside the fast-path set, so `SHADOW_TREE_COMMIT_PIN` (`backfaceVisibility: "visible"`,
      Android's default) keeps every container that moves pressables committed: the mobile
      sliding panels, keyboard-shifted composers and callouts, the autocomplete popover, and
      gorhom's sheet body (`patches/@gorhom+bottom-sheet+5.2.14.patch`; every phone menu is a
      sheet). `reanimated-commit-path.test.ts` pins the three source facts this relies on.
    - **Rings turn only where they can be seen.** A ring now follows the shared clock through
      its own value, only while its retained panel is active and reduce motion is off (the
      loader's pattern), so rings in hidden workspaces or a closed sidebar neither keep the
      clock running nor update on its frames, and reduce motion holds every ring still.
    - **Paced text commits at about 30 Hz.** The reveal still advances one line unit per
      display frame, but the shown text reaches React only when 30 ms have passed since the
      last commit, carrying the units of the frames in between; catch-up, thresholds and
      hysteresis are unchanged, and text arriving after the reveal caught up shows on its
      next frame.
    - **Not changed:** what the screens show and how they move; web and Electron (the flag is
      Android-only, the ring clock is the native implementation); worklets' idle frame loop
      (react-native-reanimated#10553, fix PR #11237 still open).
    - **Measured 2026-11-09 on the Fold 7** (profileable build of the delta commit, same
      scripts and screens as the 0.5.99 profile; CPU-s per minute, minute 1 / minute 2):
      finished conversation 72.3 → 44.8/45.1 (main thread 50.0 → 14.9, RenderThread 18.5 →
      27.4, jank 10% → 0.18% of 14,561 frames); agent running quietly 77.0 → 52.2/49.1 (jank
      82% → 0%); streaming 90.2 → 70.3/78.4 (JS 35.9 → 26.0/33.3, jank 95% → 0%); streaming
      with reduce motion 73.6 → 38.4/38.7 (RenderThread 22.5 → 2.3: rings hold still). The
      streamed text area changed 388 times in 11.94 s of screen recording (32.5 Hz). What is
      left: drawing the turning rings at a full 120 Hz (RenderThread, about 70% `libhwui`),
      and on every drawn frame Android's text-field cursor-position listener
      (`Editor$PositionListener.onPreDraw` → `getLocationInWindow`, about 30% of the main
      thread) plus Reanimated's frame callback (about 30%); while streaming, each text commit's
      React reconcile, `ShadowTree::commit` and Yoga layout on the JS thread (about 35% and
      20%). The plan's targets (15, 20 and 40) were not reached.
    - **Taps verified on the cover screen** (compact layout): workspace rows right after the
      sidebar slid in (the slide takes about 0.1 s at animation scale 0.5), the row kebab, its
      sheet's "Copy path" 0.2 s and 0.35 s after the kebab, tapping outside a sheet, the
      sidebar's settings, back and close buttons, the file panel's entries and close button,
      and the attachment button of the keyboard-shifted composer. A tap 0.1 s after the kebab
      lands before the sheet has entered and does nothing.
    - **Key files:** `packages/app/src/utils/reanimated-commit-path.ts`,
      `packages/app/src/components/status-ring/clock.ts`,
      `packages/app/src/agent-stream/{stream-pacing.ts,use-paced-stream-text.ts}`, tests in
      `clock.test.ts`, `use-paced-stream-text.test.ts`, `stream-pacing.test.ts` and
      `reanimated-commit-path.test.ts`.

88. **Android status rings turn on the RenderThread** — the owner approved on 2026-11-09
    (round 2 of the foreground CPU work) after 0.5.100 still spent 45 CPU-s per minute with a
    finished conversation open, mostly waking the main thread for every ring frame: the
    composer's cursor-position pre-draw listener (`Editor$PositionListener`, about 30%) and
    Reanimated's frame callback (about 30%).
    - **What changed.** On Android the ring's turning quarter is a native view
      (`modules/daseo-status-ring`) drawing an `AnimatedVectorDrawable`, which animates on the
      RenderThread since API 25. Once started, no ring frame touches the main thread, the JS
      thread or Reanimated. The frame (knockout, track, centre dot) is still the shared React
      Native view in `frame.tsx`. iOS keeps the Reanimated clock (`index.tsx`, `clock.ts`), web
      keeps `index.web.tsx`.
    - **Same look.** The vector path is what React Native's `BorderDrawable` draws for a lone
      top border on a fully rounded 12 dp box: the band between radius 6 and 4.5 dp, cut along
      the diagonals (225° to 315°), fill alpha `STATUS_RING_HEAD_OPACITY`, one turn per
      `STATUS_RING_PERIOD_MS`. `native-contract.test.ts` pins those numbers to `geometry.ts`.
      Colour: the vector's white fill is only a mask; `index.android.tsx` passes the theme's
      running colour (`getStatusDotColor` → `theme.colors.statusDotRunning`) as the native
      `color` prop through `withUnistyles`, and the view tints with it, so a theme change
      re-tints the ring without re-rendering its row.
    - **Same phase.** Every Android ring follows one 900 ms clock on `SystemClock.uptimeMillis`.
      A drawable animation cannot start mid-turn, so a ring that appears waits for the next
      quarter boundary (at most 225 ms) drawn turned by whole quarters, which moves the cached
      bitmap exactly instead of resampling it.
    - **Same gating as delta 87.** JS sets `spinning` only while the retained panel is active and
      reduce motion is off; the view also stops (and resets to rest) when it, an ancestor or the
      window is hidden, and when it detaches.
    - **Frame rate.** The view asks for 60 fps (`requestedFrameRate`, API 35+), but the Fold 7's
      display has no adaptive-refresh support (`hasArrSupport false`), so the ring draws at the
      window's 120 Hz there. The owner accepted 120 Hz; moving the ring to its own surface
      (`SurfaceView`, which keeps its own rate) was not taken.
    - **Measured 2026-11-09 on the Fold 7** (profileable build of `c774e5b68`, same scripts and
      screens as delta 87; CPU-s per minute, minute 1 / minute 2; 0.5.100 in brackets):
      finished conversation 33.6/32.3 (44.8/45.1), main thread 2.4 (14.9), RenderThread 28.7,
      14,594 frames in 2 minutes, jank 0; agent running quietly 42.8/42.8 (52.2/49.1); streaming
      80.8/87.6 (70.3/78.4; unchanged code path, run variance); streaming with reduce motion
      32.4 and 1.1 once the reply ended (rings still). Display render rate 120 Hz in 20 of 20
      samples idle and 12 of 12 while flinging the chat. Pixel compare against 0.5.100 at rest
      (reduce motion, three rings, 56×56 px crops): 29 of 3,136 px differ by more than 4/255,
      8 by more than 32/255, at most 65/255, all at the arc's two ends. Background: 15 s on the
      home screen, main thread and RenderThread 0. The plan's targets (15, 20, 40) were not
      reached; at rest the screen costs 1.1, so S1 is almost entirely the 120 Hz ring drawing.
    - **Found, not Daseo's:** with an agent running, 60–65% of the main thread was
      `AccessibilityInteractionController` → `findLabelForView`, driven by two third-party
      accessibility services on the owner's phone (a timer's lock service and the Minimalist
      launcher) rebuilding Daseo's accessibility tree on every content change.
    - **Tried and dropped: one container for the finished history rows.** Streaming's
      remaining cost is each live-head commit cloning, diffing and laying out every mounted
      history row (`ShadowTree::commit` 37%, `cloneChildInPlace` 16% of the JS thread). Markdown
      splitting already touches only the live block (`promoteCompletedAssistantBlocks` in
      `types/stream.ts`). Wrapping the mounted rows in one view needs a regrouping scroll
      component, re-sent cell offsets on every live-head height change, and a replacement for
      Android `maintainVisibleContentPosition`: `MaintainVisibleScrollPositionHelper` anchors on
      the content view's direct children, so one group child shifts the reader on every block
      promotion, and anchoring the footer breaks older-history paging and spacer changes. React
      Native Android ships as the prebuilt `react-android` AAR here, so the helper cannot be
      patched. Dropped as too fragile; mounting fewer history rows was not chosen.
    - **Key files:** `packages/app/modules/daseo-status-ring/`,
      `packages/app/src/components/status-ring/index.android.tsx`, test
      `native-contract.test.ts`.

89. **A terminal tool on Ubuntu aubergine, starting at the left** — the owner's call on
    2026-11-09 after seeing delta 55 in use ("여전히 codex같고 개발자스럽지가 않아 … 이정도는 나도
    하겠는데 느낌") and picking structure B on Ubuntu purple from the preview
    (`~/paseo-builds/preview/daseo-terminal-look.html`: "ubuntu 보라 테마 좋고. 대화가 왼쪽에서
    시작하는 것 좋고."). The research's finding: a colour change only alters the far-away
    impression; up close the app still read as a chat app because of its structure (a centred
    820 px column, icon rows under every answer, pill buttons under the input).
    - **Palette.** The Daseo theme is Ubuntu's terminal: chat `#300A24`, sidebar, tab bar and
      status line `#26071C`, text `#EEEEEC`, one accent `#8AE234` (also `statusDotRunning`, which
      the native Android ring reads), destructive `#F55555`, faintest captions `#9C8094`, Tango
      terminal colours. Only token values changed; no token was renamed or removed. Syntax
      colours that fall under 4.5:1 on the code background are lifted toward white for this
      theme only (`styles/syntax-contrast.ts`). Measured on the chat `#300A24` / code `#3C1430`
      / sidebar `#26071C`: text 15.1 / 13.5 / 16.0, muted 6.8 / 6.1 / 7.2, faintest captions
      5.0 / 4.4 / 5.3, accent 10.9 / 9.8 / 11.5, destructive 5.3 / 4.7 / 5.6, accent text on
      accent 12.0 (the first values, Tango's red `#EF2929` and a caption grey `#86677B`, fell
      under 4.5 and were raised). Delta 55's palette lives on as the **Tokyo Night**
      theme option (same terminal chrome). Pre-paint literals (web `index.html` and manifest,
      Expo splash, Electron window and title-bar overlay, Android block cursor) take the new
      values; they cannot follow a runtime theme choice.
    - **Left-anchored transcript.** On desktop the transcript, task list, subagent track,
      archived callout and composer start at one left inset instead of a centred column.
      Paragraphs, lists, headings and quotes stop at 104 cells of the chat font
      (`proseMeasureWidth`, follows the font size and delta 71's `chatTextScale`); tables,
      code, diffs and tool rows use the pane width. The height estimators measure with the
      same widths so the virtualised list does not jump. The chat outline rail narrows to sit
      in the left gutter. Phones are unchanged.
    - **Words instead of icons.** Message actions read `copy`, `fork`, `undo` on the metadata
      line (always visible, delta 32). Under the input sits one hint line: `model … ▾`,
      `effort … ▾`, `mode … ▾`, then only key hints that really work on that platform
      (`⏎ send`, `⇧⏎ newline`, `⌘L focus`, `/ commands`, `@ files`), `upload` (was `attach`, delta 121), `dictate`,
      `voice`, then a trailing group that never wraps: the context meter, and on desktop
      `↓ bottom`. Jump-to-newest is that word on desktop instead of a button floating over the
      transcript (it covered the end of wide code blocks and tables): same condition and
      handler, carried from the stream view to the composer by a per-pane bridge
      (`composer/jump-to-bottom.tsx`); the word keeps its space while hidden, so scrolling
      never rewraps the line or moves the composer. Phones keep the floating button. `send` is
      in the accent when there is something to send and muted when disabled; it appears under
      the same rule as the old arrow (content to send, or empty submit allowed; `interrupt`
      while the agent runs). Phones drop the key hints and put send or interrupt in the
      trailing group, so the other words wrap before it, every control with a 44 dp target
      (send's slop is wider for its four-cell word). Tool rows read `✓ read  path … 3s` (`✗` failed,
      delta 73's blinking block while running), the collapsed work row `▸ worked 6m 12s · …`.
      The sidebar loses its decorative icons and letter boxes (`── workspaces ──`, `~/name`,
      a bare status glyph keeps the old overlay's status), and its footer is words. The status
      line starts with the host as an inverse accent block, separates segments with `│`, and
      ends in a clock that re-renders once a minute. Command words stay English in every
      locale, like key names; accessibility labels stay translated.
    - **Not taken from the mock:** the faint band behind sent prompts (it reads like Codex CLI),
      single-letter key labels in front of sidebar rows and actions (`n New workspace`,
      `c copy`: the keys are not bound, so they would be costume), and a markdown restyle.
    - **Key files:** `packages/app/src/styles/theme.ts`, `styles/syntax-contrast.ts`,
      `constants/layout.ts`, `composer/hint-line.tsx`, `composer/jump-to-bottom.tsx`,
      `components/stream-action-label.tsx`,
      `components/message.tsx` (tool rows), `components/sidebar/sidebar-section-rule.tsx`,
      `screens/workspace/workspace-status-line.tsx`.

90. **The phone's browser view holds its picture, and every path an agent names opens or says
    why not** — the owner's report on 2026-11-10 ("폰에서 브라우저 보면 깜빡임이 심함", "링크가
    안 열리는 경우가 많음", "압축 경로").
    - **Stream surface.** The native viewer drew each JPEG frame through React Native's
      `Image`; on Android a new non-resource source fades in for 300 ms
      (`REMOTE_IMAGE_FADE_DURATION_MS`) and the old bitmap is dropped while the next decodes, so
      a 10 fps stream flashed. Frames now go to expo-image (`transition={0}`,
      `cachePolicy="none"`, one `recyclingKey` per browser target), whose two stacked views keep
      the shown bitmap until the next one is decoded. The surface is its own memoized component
      fed by a frame store, so the toolbar, gestures, and keyboard no longer re-render per frame.
      The watch lifecycle is a pure controller (`remote-stream-watch.ts`): a frame that arrives
      before the watch response no longer leaves the 8 s first-frame timer armed (a static page
      went to "retrying" and was unwatched and rewatched), and a real recovery restores the full
      retry budget.
    - **Path resolve.** `fs.path.resolve.request` (gated on `server_info.features.pathResolve`)
      stats the paths a link may mean and, when none exists, walks the workspace or home
      breadth-first for entries ending with the named suffix. It looks inside hidden folders
      (`~/.pi` plans, which the explorer's gitignore-aware suffix search skips) but not package
      stores, VCS internals, `Library`, or the daemon's own `timelines` (2.5 million files on
      this Mac), stops after two matches or 3 s, and confines candidates, roots, and matches to
      the explorer's readable roots (workspace, home, temp). The app sends every local link
      through it before opening: one match opens (Finder or a macOS app on the Mac, delta 56/62;
      the pane or an Android app on the phone, delta 75), several matches, none, or an
      unfinished search give a toast. Nothing opens a pane for a path that does not exist, and
      nothing opens a guess.
    - **Shapes the app now accepts** (`assistant-file-links/parse.ts`, `resolver.ts`): a path
      shortened with `…` or `...` is a search below what the agent kept before the ellipsis
      (`~/.pi/…/x.md`) or below the workspace and home (`…/research/x.md`), never a file; globs
      and brace lists stay text. A bare web address (`invite.folnua.com/seoulforest/`,
      `mac.tail29eaf5.ts.net`) opens over https, and linkify's `http://` in front of a bare host
      becomes `https://` (Tailscale serve answers only https); a file name or a version is never
      a host. Builds, installers, fonts, and more media (`apk`, `aab`, `dmg`, `ipa`, `mkv`, …)
      count as file names, and a bare name with spaces in inline code (`회사 자료 접근 지도.md`)
      resolves unless it starts with a command (`open report.pdf`). Markdown destinations are
      percent-decoded (markdown-it encodes spaces and Korean even inside `<…>`), so `~/` and
      relative links with such names open; before, only absolute ones did.
    - **Corpus** (4,311 turn-final assistant messages, 2026-10-20..11-10, 11,020 links and path
      spans; existence resolved on every 8th message, 1,360 spans, against the disk on
      2026-11-10). Before: 544 opened an existing file (52 of them the first of several
      matches), 426 opened a pane for a missing path, 257 gave a toast. After: 662 open, 103 say
      "several match" (44 of them were the old first-of-several guesses), 466 say "not found",
      0 open a missing-path pane. Shortened paths (all 78): before, 61 opened a missing-path
      pane and none opened a file; after, 39 open the one match, 1 is ambiguous, 17 are not
      found, 21 stay text (globs, brace lists, web paths). The spaced-name rule was narrowed to
      document and media extensions after this run showed it linking commands
      (`vitest kits.test.ts`).
    - **Key files:** `packages/server/src/server/file-explorer/path-resolve.ts`,
      `packages/server/src/server/session/files/workspace-files-session.ts`,
      `packages/app/src/assistant-file-links/{parse,resolver,use-file-link,provider}.ts(x)`,
      `packages/app/src/desktop/browser/pane/{remote-stream-watch.ts,remote-stream-frame.tsx}`.

91. **Browser tools answer, send holds the right edge, and the hint line drops `voice`** — the
    owner on 2026-11-10 ("send가 맨 끝에 있어야 직관적인데 … 중간에 있는 경우가 있어서", "닷새우
    브라우저가 응답을 하지 않는 경우가 있고 … 궁극적으로 개선", "dictate만 남겨주고").
    - **Why tools went silent.** Agents' browser calls timed out 470 times in 30 days (11-04: 62,
      11-05: 79), in episodes of 20–50 minutes that began right after an evaluate and ended by
      themselves; on 11-10 every call, `list_tabs` included, timed out while the desktop app sat
      connected and idle. Each tab's lifecycle steps (wake, throttle, freeze, discard) run on one
      serial chain, and a freeze or wake is a CDP `Page.setWebLifecycleState` with no deadline:
      a page that never answered it held the chain, so every later wake, and every automation
      command behind it (`runAwake`), waited until it settled.
    - **Fix.** A lifecycle step that has not settled after 5 s (`BROWSER_TAB_STEP_TIMEOUT_MS`) is
      logged and the chain moves on; an unanswered freeze is recorded as frozen so the next wake
      re-sends `active`. The renderer handler answers `list_tabs` and `resize` exactly once even
      when they throw. The broker's multi-host `list_tabs` returns the tabs of the hosts that
      answered and fails only when all of them failed.
    - **Send.** `send` (with its `⏎` keycap where Enter submits) is the last word of the hint
      line's trailing group on every platform; on desktop it used to sit after `mode`, mid-line,
      and moved whenever the other words wrapped.
    - **Voice.** The realtime `voice` word is hidden (`SHOW_REALTIME_VOICE_WORD`); `dictate` stays.
      The realtime voice code and its shortcut are untouched.
    - **Key files:** `packages/desktop/src/features/browser-webviews/lifecycle.ts`,
      `packages/app/src/desktop/browser/automation/handler.ts`,
      `packages/server/src/server/browser-tools/broker.ts`,
      `packages/app/src/composer/input/input.tsx`, `packages/app/src/composer/index.tsx`.

92. **No macOS keychain prompt from Daseo, and a stalled browser is named instead of waited
    on** — the owner approved on 2026-11-11 ("권장대로 모두 진행", and for the keychain "어떤 상황에서도
    여기 맥에서 비번 요구 안하게"). Wave 1 was built as 0.5.106 and wave 2 as 0.5.107 (neither activated); both ship in 0.5.108.
    - **Why every browser tool went silent after 0.5.105.** The first tab install after the swap
      loaded the stored passkey with `safeStorage.decryptString`, which reads the keychain on the
      main thread. macOS showed a keychain prompt (SecurityAgent), and `sample` showed the main
      thread inside `SecItemCopyMatching` for 85+ minutes: every command that needs the main
      process timed out at 15 s, `main.log` stopped, and only renderer-side calls answered. The
      app is signed without a Team ID, so the keychain trusted each build separately; the unified
      log shows a prompt at every swap since the first passkey was stored (11-09).
    - **Passkey keys never touch the keychain.** Private keys are sealed with AES-256-GCM
      (`node:crypto`) under an app key that lives in 1Password (`Daseo — PERSONAL_DASEO_PASSKEY_KEY`,
      vault 개인 로그인) and reaches the main process through `~/.config/agent-secrets/common.env`,
      which the login-shell environment brings in at startup. Without the key, or with a store sealed
      under another key, passkeys are off for that run and `browser_passkeys` says why; there is no
      keychain fallback. The keychain-sealed store from before (one unused accounts.meta.com
      passkey) is dropped once, with one log line, without reading it. The daemon's Claude quota
      card no longer falls back to the keychain copy of Claude Code's login (it ran the `security`
      tool); without `~/.claude/.credentials.json` the card says Unavailable. A test
      (`packages/desktop/src/no-keychain.test.ts`) fails if desktop, server, or CLI source uses
      `safeStorage`, `keytar`, the keychain C API, or the keychain command-line tool;
      `EnableCookieEncryption` is off in the built app (`@electron/fuses read`). Wave 1's async
      `safeStorage` store (worker-thread keychain read) is gone with it.
    - **A stalled app is named.** While a browser request is unanswered, the desktop renderer
      pings the main process every 5 s (`paseo:browser:ping`); a ping without a reply in 2 s
      answers the request with `browser_timeout`, `hostUnresponsive: true` (an optional error
      field) and a message that names the main process and the usual cause. A slow command
      whose main process keeps answering is not cut short. The daemon runs
      `pgrep -x SecurityAgent` (cached 3 s) on that failure and on its own 15 s timeout, adds "a
      macOS security prompt is open on the Mac" to the message, and sends one push per stall episode
      ("Mac의 Daseo가 macOS 확인 창 때문에 멈췄습니다…"): not again until a browser command is
      answered, or 30 minutes passed.
    - **A DevTools command that never answers frees the tab.** Each slot of a tab's CDP queue has a
      deadline (10 s; full-page capture 35 s). A slot past it is released, its caller gets a
      retryable `browser_timeout` naming the CDP method, and the late result is dropped. Page
      dialogs are answered outside the queue (delta 93).
    - **A still-loading page answers.** `webContents.executeJavaScript` waits until the page stops
      loading; page scripts now run through `mainFrame.executeJavaScript`, which does not (measured
      with Electron 44.10.2: 3 ms against no answer in 3 s on a page holding one image open). It
      needs an explicit boolean `userGesture`. Snapshot, read, and evaluate results from a page
      still loading carry `loading: true` and a one-line note.
    - **Busy and crashed tabs.** Electron's `unresponsive` never fired for a busy-looping agent tab
      (no event in 25 s, window shown, a mouse event sent), so the page is checked directly.
      Before every tab command, after the wake (a frozen page runs no script), one trivial
      main-frame script must answer within 3 s; a page script still unanswered after 3 s gets
      another check of 1.5 s. A busy page fails with "not responding; try browser_reload or close
      the tab" in about 3 s (harness) instead of a 15 s timeout; reload, navigate, back, forward,
      and close always run. A page waiting on its own dialog is not busy (delta 93): neither check
      runs on it. `render-process-gone` marks a crash until the page
      loads again; the memory-pressure discard is not a crash. Nothing kills a renderer.
    - **Downloads.** A download a tab starts within a minute of an agent's command on it (or on the
      tab that opened its popup) is saved without a dialog to `~/Downloads/Daseo/<unique name>`;
      downloads a person starts keep the save dialog. `browser_wait download` returns the tab's
      oldest unreturned download, or the next one, once it is done, with its path.
    - **Tab events.** A popup or new tab a page opened, a popup that closed by itself, and
      download start, finish, or failure are queued per tab and handed out once (`events`, plus
      one line each) with the next result for that tab or for the agent that last used it. A
      root tab the user closes is not reported: the agent's next command on it says not found.
    - **Dialogs during navigation**: an `alert()` while a navigate, reload, back, or forward loads
      is answered at once and reported (unit test and capture harness `delta92`); since delta 93
      the page-dialog owner does it.
    - **Readable evaluate values.** `undefined`, `NaN`, `Infinity`, BigInt, circular objects, DOM
      nodes, Map, Set, errors, and regexes come back as readable tokens; a value JSON can hold is
      still exactly what `JSON.stringify` writes.
    - **main.log.** Browser lifecycle and automation warnings in the main process went to
      `console`, which electron-log never writes to `main.log`; they use electron-log now.
    - **Key files:** `packages/desktop/src/features/browser-automation/{passkeys,ipc,cdp-session-queue,renderer-health,downloads,tab-events,evaluate-serialize}.ts`,
      `packages/desktop/src/features/browser-webviews/index.ts`, `packages/desktop/src/main.ts`,
      `packages/desktop/src/preload.ts`, `packages/app/src/desktop/browser/automation/handler.ts`,
      `packages/server/src/server/browser-tools/{broker,host-stall,tools}.ts`,
      `packages/protocol/src/browser-automation/rpc-schemas.ts`; capture harness group `delta92`.

93. **Page dialogs stay in their tab, and the agent answers them** — the owner's report on
    2026-11-11 (page pop-ups and alert windows were not recognised or confirmed by agents and
    appeared over whatever session he was in, worst on Cafe24 admin); plan approved the same day.
    - **Why.** Electron 44 answers `alert` and `confirm` in a JS listener on the internal
      per-WebContents event `-run-dialog` (`lib/browser/api/web-contents.ts`), which calls
      `dialog.showMessageBox` parented to the owner window: a macOS sheet over the whole Daseo
      window. The old per-tab DevTools monitor answered only while a command ran (and always for
      popups), with a fixed policy that dismissed every confirm, so agents overrode
      `window.confirm` by hand. `prompt()` never reached anyone: Electron's renderer replaces
      `window.prompt` with a function that throws (`lib/renderer/window-setup.ts`).
    - **One owner per tab, no native box.** For every browser-profile WebContents
      (`web-contents-created` on the profile session, plus every adapted tab and popup) the
      default `-run-dialog` listener is replaced with Daseo's (`page-dialog-hook.ts`), and
      `-cancel-dialogs` closes a held dialog. `-run-dialog` is internal (electron/electron#26160 is
      still open): a missing listener logs an error, and `webPreferences.disableDialogs`, set on
      every browser webview and popup, keeps Electron's own listener from showing a box; capture
      harness group `dialogs` fails if either breaks. The DevTools dialog monitor and the prompt
      recorder are gone.
    - **Prompt works.** A document-start DevTools script (`Page.addScriptToEvaluateOnNewDocument`,
      `runImmediately`) puts Chromium's own `prompt` back, taken from a short-lived about:blank
      frame and called on the page's window, so `prompt()` reaches the owner as type `prompt` and
      an accepted answer returns its text (measured: head script, srcdoc frame, later call).
      Cross-origin out-of-process frames keep Electron's throwing `prompt`.
    - **Policy** (`page-dialogs.ts`). Alert: accepted at once when an agent is involved (a command
      runs, or an agent used the tab in the last 60 s) and reported. Confirm and prompt: answered
      at once only with the new `dialog: "accept" | "dismiss"` (and `promptText`) argument on
      `browser_click`, `browser_keypress`, and `browser_evaluate`; otherwise held. A held dialog
      ends the command that raised it at once with `openDialog` (an action command keeps its
      result; evaluate, wait, and the readers say they have none), tools that need the page
      answer `browser_denied` with `openDialog` at once instead of timing out, and navigate,
      back, forward, reload, and close still run: a held dialog blocks Chromium's navigation
      (`loadURL` waited 8 s and more), so an agent's navigation dismisses it first. The new
      `browser_handle_dialog` (`accept`, `promptText`) answers it and reports the dialogs the
      page shows next. Nobody answers within 60 s: dismissed, reported on the tab's next result
      (`reason: "unanswered"`). No agent involved: the dialog waits in the tab's pane for the
      person, with no deadline; an agent command on that tab accepts an alert left there and
      starts the 60 s deadline for a confirm or prompt. No pane can show it (an old renderer):
      alert accepted, confirm and prompt dismissed, recorded. A tab waiting on a dialog is neither
      frozen nor discarded, and renderer health does not call it busy.
    - **In the pane.** Main sends `browser-page-dialog` events to the host window that called
      `watchPageDialogs`; the pane shows a card (site, message, a text field for prompt, OK and
      Cancel) portaled into the tab's resident browser surface, which is parked 1x1 whenever the
      tab is not presented, so another tab, workspace, or the phone shows nothing and nothing is
      blocked. The pane shows the dialog of the tab or of any of its popups, whichever side is on
      screen, and a popup's native view steps aside for any card (delta 127). The card
      takes focus only when focus was already in that pane's page or nowhere (delta 14); Enter
      answers OK, Escape Cancel; focus returns to the page. The tab's strip icon shows the
      existing needs-input mark while the tab or one of its popups waits on a dialog. First answer
      wins between the pane and an agent; a person answering a dialog an agent waited on is
      reported (`reason: "person"`).
    - **beforeunload.** `will-prevent-unload` is always let through: an agent's navigation is
      reported as `accepted beforeunload`, and a person's navigation or tab close leaves the page
      too (Electron decides synchronously, so an in-tab question cannot be asked; before, the page
      silently stayed and could not be left).
    - **Notifications.** The browser profile session gets permission request and check handlers
      that deny `notifications` and keep Electron's defaults for everything else (grant all
      requests; checks pass except `deprecated-sync-clipboard-read`): `Notification.permission`
      reads `denied` (harness), passkeys and clipboard-write unchanged.
    - **Protocol.** New command `handle_dialog`, gated through `browserHost.supportedCommands`; the
      broker refuses a `dialog` argument for a host that lacks `handle_dialog`, since an older
      desktop's strict args would reject the whole command. Optional `openDialog` on both
      execute.response branches and optional `reason` and `url` on dialog events; the
      `Handled browser dialog…` line keeps its shape.
    - **Key files:** `packages/desktop/src/features/browser-automation/{page-dialogs,page-dialog-hook,service,ipc,renderer-health}.ts`,
      `packages/desktop/src/features/browser-profile.ts`, `packages/desktop/src/main.ts`,
      `packages/desktop/src/preload.ts`, `packages/app/src/desktop/browser/{page-dialogs.ts,panel.tsx}`,
      `packages/app/src/desktop/browser/pane/{index,page-dialog-card}.electron.tsx`,
      `packages/server/src/server/browser-tools/{broker,tools}.ts`,
      `packages/protocol/src/browser-automation/rpc-schemas.ts`; capture harness group `dialogs`,
      `packages/desktop/e2e/browser-tabs.e2e.mjs` (pane-only card, composer focus in another
      workspace).

94. **A fourth passkey can be registered** — measured 2026-11-11 on Electron 44.10.2: Chromium's
    virtual authenticator answers a site's `create()` with `CTAP2_ERR_KEY_STORE_FULL` once it holds
    three discoverable credentials, and the page sees `NotAllowedError` within milliseconds. Delta 78
    loaded every stored passkey into every tab as discoverable, so with three passkeys stored
    (github.com and two google.com accounts) every further registration failed on every site
    (first seen on `auth.openai.com`, reproduced on webauthn.io). Credentials loaded as
    non-discoverable do not count (20 loaded, `create()` succeeded) and still sign in when the
    site names them in `allowCredentials`. A tab now loads at most two discoverable credentials,
    the most recently used ones of its own site (`planTabCredentials`, `DISCOVERABLE_SLOTS`);
    every other stored passkey is loaded non-discoverable, a registration that fills the third
    slot reloads the tab's authenticator, and a credential synced from another tab takes a
    discoverable slot only on its own site while one is free. Limit: a site with three or more
    stored accounts offers only the two latest used in a username-less prompt; the others sign in
    after the site asks for the account first. Key files:
    `packages/desktop/src/features/browser-automation/passkeys.ts`, `passkeys.test.ts`.

95. **A Pi session's task list reaches the app** (delta 189 removed the board it fed; the data and the
    transcript rows stay) — the owner's ask on
    2026-11-13: inside one long session he loses track of the items a research turn proposed (69
    "what is left?" questions in 46 sessions from 2026-10-14 to 11-13). Claude Code and Codex
    already fed delta 57's task line; Pi sessions only showed `todo` tool rows.
    - **Source.** The list is rpiv-todo's own, one per session. Its `todo` tool (also accepted as
      `mcp__custom-tools__todo`) returns the whole list after every call in `details.tasks`; the
      Pi provider turns each successful mutating call into the provider `todo` item, live and in
      history replay. A failed call, `list` and `get`, and an unchanged list add nothing; the tool
      row stays as before.
    - **States.** A pending task with `metadata.state` `hold` or `decision` is held or waits for
      the owner; `metadata.note` is its one-line reason on any task; a deleted task is kept with
      its note. On the wire these are optional `state` (`hold | decision | deleted`) and `note`;
      `status` stays three-valued (a dropped task travels as `pending`), so an app from before
      parses every item and shows held, waiting, and dropped tasks as plain pending. Any other
      `metadata.state` reads as pending.
    - **Reopening.** The board used to be derived from the loaded timeline page alone (40 rows),
      so a chat whose last task update was older than the page lost its board on reopen, and a
      page without a `todo` row deleted it, for every provider. Tail and after pages now carry
      `tasks`, the newest list at or before the page end; the app takes live rows first, then
      that list, then the page. A before page never moves the list.
    - **Key files:** `packages/server/src/server/agent/providers/pi/todo-mapper.ts`,
      `providers/pi/{agent,history-mapper}.ts`, `agent/agent-timeline-store.ts`
      (`getLatestTasks`), `session.ts` (`readTimelinePageTasks`),
      `packages/protocol/src/{agent-types,messages}.ts` (`AgentTaskItemPayloadSchema`),
      `components/task-list-row.tsx`, `stores/session-store.ts` (`resolveTimelinePageTasks`).

96. **A sent prompt stays sent on Android** — the owner's report on 2026-11-13 ("엄청 긴
    프롬프트를 보낼 때 보내지긴 하는데 입력창에 그대로 프롬프트가 남아 있고, 갑자기 입력창이
    높아지는 버그"). Delta 18 guards a native replacement: Fabric drops a replace command whose
    event count is stale, and the IME event that made it stale arrives afterwards carrying the
    text from before, so the composer pushes the replacement out again instead of taking that
    text as typing. Sending clears through that replacement, and the draft echoes every
    replacement back through `textReplacementKey`; the input then applied the same empty text a
    second time, and that reset the guard. When the IME still held text when send was pressed (a
    voice-typed phrase not yet committed, which long dictated prompts end with), its late commit
    was accepted as new input: the whole prompt came back into the field and the draft, and the
    field grew back to full height. Re-applying the text a replacement is already waiting for
    now keeps that replacement's guard (the command is still sent again). Only native inputs get
    the guard: the web input writes the DOM value at once, and a guard there would only reject
    pasting the text just sent. On web, measured 2026-11-13 on the dev app with 4,465 and 7,749
    Korean characters, sending idle, steering a running agent, and sampling 90 frames after
    Enter all left an empty 46 px input; the bug did not reproduce there. The owner reported
    it again on 2026-11-16 on 0.5.125 after a dictated prompt: the guard matched only a late
    event equal to the replaced text, and voice typing finalises its last phrase on send, so
    the event carries the prompt with a changed tail. A late event that continues the replaced
    text (shares at least half of it and 16 characters from the start, and more than it shares
    with the replacement) is now pushed out the same way. Not reproduced on a device. Key files:
    `packages/app/src/components/ui/text-input/native-replacement.ts`,
    `packages/app/src/composer/input/input.tsx` (`replaceNativeText`).

97. **Tabs unused for three hours give their memory back without memory pressure** — the
    2026-11-13 RAM plan: delta 43 discards only while macOS reports memory pressure, and this Mac
    held 10 renderers 16 hours old (about 2.8 GB) that no warning ever reached, with nothing in
    the log saying why each one stayed.
    - **Idle discard.** Every 30 s check without memory pressure discards at most one tab frozen
      and unused for `browser.discardIdleTabsAfterMinutes` (desktop settings file, default 180,
      0 turns it off; no UI). Chrome's Memory Saver and Edge's sleeping tabs go at two hours. It
      uses delta 43's candidate list and blockers unchanged, oldest first; under pressure the
      pressure rules apply, and a shorter idle setting is never lengthened by them.
    - **Why a tab stays.** The blocker check returns a reason (`edited`, `downloading`,
      `freeze-exempt`, `destroyed`, `no-pid`, `shared-renderer`); a candidate kept for one is
      logged as `[browser-lifecycle] discard skipped {browserId, reason, idleMinutes}` at most
      once an hour per tab. Each discard logs its idle minutes with `discarded after idle` or
      `discarded under memory pressure`.
    - **Tab report.** `browser_tab_report` (new `tab_report` command, gated on
      `browserHost.supportedCommands`) lists every resident tab on the Mac with its lifecycle
      state, held or not, minutes idle, renderer pid, `footprint` memory, and what would keep its
      page (`popup` for popups). Read-only: it wakes, holds, and marks nothing. Tabs never shown
      since launch have no guest and are not listed.
    - **Waking a discarded tab.** The wake reloaded and waited up to 30 s for the load to stop,
      but the lifecycle step gave up after 5 s, so the first command could meet a page mid-load.
      The reload now resolves at `dom-ready` (or a stopped load), with one 10 s budget for both
      reload attempts, and a step that starts on a discarded tab gets 11 s instead of 5. The
      daemon gives each browser tool 15 s, so a page slower than 10 s falls through with a live
      renderer, as a slow page did before, and the command keeps about 4 s. `hold`
      and `runAwake` both wake; concurrent wakes with nothing queued between them now share one
      step, so a reload that runs out of time is not started again at once by the same command's
      second wake (that command would have waited 22 s).
    - **Checks.** Unit tests in `discard.test.ts`, `lifecycle.test.ts`, and `restore.test.ts`;
      capture harness group `tab-discard` (an agent-typed tab and a tab shown in a pane are kept,
      the untouched one is discarded and its renderer ends, and `browser_snapshot` reloads it in
      about 0.4 s with the page parsed). `PASEO_BROWSER_TAB_LIFECYCLE_MS` takes an optional third
      value, the idle discard time.
    - **Key files:** `packages/desktop/src/features/browser-webviews/{discard,lifecycle,restore,renderer-footprint,index}.ts`,
      `packages/desktop/src/settings/desktop-settings.ts`, `packages/desktop/src/main.ts`,
      `packages/desktop/src/features/browser-automation/{service,ipc}.ts`,
      `packages/protocol/src/browser-automation/rpc-schemas.ts`,
      `packages/server/src/server/browser-tools/tools.ts`.

98. **Tabs an agent opened and nobody looked at close when the agent is done** — the
    2026-11-13 RAM plan: over 14 days agents opened 1,933 tabs and closed 940, and tab records
    said neither who opened a tab nor when it was last used, so a finished job's tabs could not be
    told from a person's.
    - **Provenance.** A new per-client store, `workspace-browser-provenance`, records for each tab
      who opened it (`agent` with the creator's id, or `human`), when an agent last sent it a
      command and which agent, and whether a person has ever had it on screen or used it. It is
      kept apart from the browser records on purpose: those are validated strictly and an older
      build deletes the whole store on an unknown field, which would lose every tab's URL on a
      rollback; an older build simply ignores the new store. Agent tool calls carry an agent id;
      the phone's remote open, stream, and stream input reach the desktop without one and count as
      a person. A pane presenting a tab marks it seen. Tabs with no record (opened before this
      build, by a person in the app, or adopted) have unknown origin and are never closed.
    - **Rule.** Every 10 minutes (first sweep 2 minutes after connecting), and 10 seconds after an
      agent with unseen tabs is done (delta 175), the desktop app looks at
      this daemon's workspaces and closes a tab only when an agent opened it, no person ever saw
      or used it, it is not the selected tab of any pane, no other agent used it within the idle
      time, and either its creator is archived (since delta 175 at once, also for a finished
      scheduled run; a tab marked `keepOpen` waits until 6 hours after the creator last used it,
      `ARCHIVED_CREATOR_GRACE_MS`, capped by a shorter idle setting), or its creator has
      sent no browser command for `browser.autoCloseAgentTabsAfterHours` (24) and is not running
      or holding background waits. The grace exists because an implementer often leaves a page
      open for the owner and is archived by its lead minutes later, before he has looked. The
      creator's state comes from the daemon (`fetch_agent` reads archived records too); a creator
      the daemon cannot be asked about keeps the tab. Main then vetoes any tab a pane shows, a
      command, capture, or phone stream holds, that was typed into (by a person; the agent's own
      typing keeps only a marked or idle agent's tab, delta 175), is downloading, capturing
      network, holding a dialog, playing sound, or has a popup open. Each close is re-checked
      against the stores and main right before it happens.
    - **Modes.** `browser.autoCloseAgentTabs` is `on` by default since delta 160 (it shipped as
      `rehearse`): `on` closes and logs `[browser-auto-close] closed`; `rehearse` logs a
      `would close` line (browser id, workspace id, reason, creator agent id, idle hours, host)
      once a day per tab and closes nothing; `off` does neither. File-only; no UI.
    - **Recently closed.** A closed tab goes to its workspace's list (URL, title, time, reason) for
      14 days, at most 50. The tab row's ∨ menu shows the newest ten under "Recently closed tabs"
      only when the list is not empty; choosing one reopens it focused at its URL as a person's
      tab. In rehearsal the list stays empty, so nothing in the UI changes.
    - **Agents.** `browser_new_tab` asks the agent to close each tab as soon as it no longer needs it
      and to pass `keepOpen` only for a page the user should look at (delta 175). `browser_list_tabs` ends with one line when more than
      three listed tabs are the calling agent's and unseen (optional `unseenOpenedByAgent` on the
      result; an older daemon strips it). The plan's "when the agent ends its turn" is approximated
      by every list call: the app has no turn-end signal.
    - **Checks.** Unit tests in `provenance/{auto-close,sweeper}.test.ts`, `handler.test.ts`,
      `desktop-settings.test.ts`, `browser-webviews/auto-close.test.ts`; the desktop browser E2E's
      auto-close regression (an agent opens two tabs, a person shows one, the agent is archived:
      only the other closes, appears under recently closed, and reopens at its URL), run with
      `autoCloseAgentTabs: "on"` and `PASEO_BROWSER_AUTO_CLOSE_SWEEP_MS="40000,20000"` (a test
      seam main passes to the app: a 40 s sweep and a 20 s grace for a marked tab; the run checks
      the unmarked tab closes first and the marked one only after its grace).
    - **Key files:** `packages/app/src/desktop/browser/provenance/{state,index,auto-close,sweeper,reopen}.ts`,
      `packages/app/src/desktop/browser/automation/handler.ts`, `resident-webviews.ts`,
      `packages/app/src/screens/workspace/workspace-desktop-tabs-row.tsx`,
      `packages/desktop/src/features/browser-webviews/{index,auto-close}.ts`,
      `packages/desktop/src/{main,preload}.ts`, `packages/desktop/src/settings/desktop-settings.ts`,
      `packages/protocol/src/browser-automation/rpc-schemas.ts`,
      `packages/server/src/server/browser-tools/tools.ts`.

99. **`browser_network` exports a sanitized HAR** — the 2026-11-13 benchmarking plan: agents used
    `browser_network` in 62 sessions in seven weeks (25 starts in the busiest week) to learn other
    products' and vendors' internal APIs, and read every request in chat: 64 KB per body, nothing
    on disk, no response headers, and bodies gone once the page navigated. On a real shop page the
    largest API response was 467 KB.
    - **Export.** `browser_network` `action: "export"` writes the tab's capture as one HAR 1.2
      file and returns its path and a summary (entries, pages, bodies kept or not and why,
      WebSocket frames, what was redacted, top hosts); the capture keeps running. It takes the
      list filters plus `path`, `bodies` (`api` or `none`), `includeWebSocket`, and `overwrite`.
      The desktop main process holds the capture, so it builds and writes the file itself
      (temporary file then rename, mode 0600, an existing file only with `overwrite`, never a
      directory); the HAR never crosses IPC or the daemon socket. The daemon resolves `path` like
      `browser_screenshot`'s `savePath`; without one the file goes to
      `~/Downloads/Daseo/network-<host>-<YYYYMMDD-HHmmss>.har`, on the machine running the desktop
      app. Requests still in flight are counted, not exported; open WebSockets and EventSource
      streams are exported with `_daseo.open`. Requests for `data:`, `blob:`, `about:`, and other
      URLs that never touched the network are left out and counted (`skippedNonNetwork`): a
      `data:` URL can be megabytes inside `request.url`. An empty capture writes nothing.
    - **What the file holds.** Each redirect hop is its own entry; wire request headers (cookies
      included) and response headers come from the ExtraInfo events, joined by request id and hop
      index whichever order they arrive in, and the basic event's headers stand when none comes.
      Timings follow DevTools (TLS inside connect, counted once; skipped phases -1), sizes are -1
      when not known, and `httpVersion` is empty rather than a guessed HTTP/1.1. Pages come from
      main-frame documents (frame id from `Page.getFrameTree` at export; no pages without it).
      DevTools' `_resourceType`, `_initiator`, `_fromCache`, `_transferSize`, `_error`,
      `_webSocketMessages`, and `_eventSourceMessages` are used, and `_daseo` marks a body that is
      cut (`bodyTruncated`) or missing (`bodyUnavailable`: binary, evicted, budget, redirect,
      failed, not-captured). `har-to-openapi` 3.0.1 turns it into an OpenAPI spec, but with
      `--validate` it rejects the whole file for one non-`http(s)` entry (its URL filter runs
      after that check). WebSocket entries keep their `ws(s)://` URL, as DevTools writes them, so
      a conversion uses an `http(s)`-only copy, an export with `includeWebSocket: false`, or no
      `--validate`.
    - **Bodies that survive navigation.** While a capture runs, an XHR, fetch, document, or
      EventSource response, or any other textual one except scripts, stylesheets, images, fonts,
      and media, is copied out with `Network.getResponseBody` the moment it finishes, through the
      tab's CDP queue: 2 MiB per body (the head is kept and the full length recorded), 48 MiB per
      tab (oldest kept bodies dropped first and marked `budget`). Request bodies Chromium leaves
      out of the event are fetched at send time. `list` reads the kept copy too, so a body is no
      longer `evicted` after a navigation; its 64 KB and 256 KB caps are unchanged. WebSocket
      frames: the first and last 100 per socket, 16 K characters each, binary frames by length
      only; EventSource the first and last 250 messages; 4 MiB of both per tab. With no capture
      running none of this runs (the networkidle watcher path is unchanged).
    - **Always sanitized.** There is no raw export. Credential headers (Cookie, Set-Cookie,
      Authorization with its scheme word kept, `x-api-key`, CSRF and session headers, any name with
      token, secret, signature, api-key, or session) keep their names; secret query, form,
      multipart, and JSON fields at any depth in request and response bodies (password and
      one-time-code names, tokens, `client_secret`, `sig`, `session`, `key` of 16+ characters,
      OAuth `code` beside `state` or `redirect_uri`) keep their keys. Each replaced value of 8+
      characters becomes a stable `<redacted-N>` everywhere it occurs in the file, URL-encoded
      too, so "received here, sent there" stays readable; JWTs anywhere become
      `<redacted-jwt-N>`. A test server that echoed a posted password put it in the generated
      OpenAPI before; Chrome's own sanitized export only clears cookies and Authorization.
      Personal data in bodies (names, e-mails) is not removed, and the comment in the file says so.
    - **List.** `includeResponseHeaders` adds each entry's response headers with credentials
      redacted (pagination, rate-limit, content-disposition).
    - **Compatibility.** Export is a new `network_export` command, not a `network` action: the
      action enum is closed and an older host would reject a new value. The broker sends it, and a
      list with `includeResponseHeaders`, only to a host that advertises `network_export`; an
      older app gets `browser_unsupported` naming the update. Ledger entries in
      `packages/protocol/wire-compat-ledger.json`.
    - **Checks.** Unit tests in `network-capture.test.ts`, `network-har.test.ts`,
      `network-har-sanitize.test.ts`, `network-export.test.ts`, `service.test.ts`, `rpc-schemas`
      and tool tests; capture harness `frames-network` exports a real capture across a navigation
      from a fixture with an HttpOnly cookie, a bearer API, a 302, a 404, a password echo, and a
      WebSocket, and checks that none of the secrets is in the file. Measured there: one
      `Network.getResponseBody` per API request and no other extra CDP command, and about 0.75 MB
      of main-process heap held for 150 captured requests with 2 KB bodies.
    - **Key files:** `packages/desktop/src/features/browser-automation/{network-capture,network-har,network-har-sanitize,network-export,service,ipc}.ts`,
      `packages/protocol/src/browser-automation/rpc-schemas.ts`,
      `packages/protocol/src/paseo-tool-call-detail.ts`,
      `packages/server/src/server/browser-tools/{tools,broker}.ts`.

100. **A click says what it caused** — the lead's report on 2026-11-13: `browser_click` on a
     background tab "only moved focus" on the Google account chooser and on Vercel's passkey "Add",
     and agents pressed Enter on top of it. Measured the same day on the live pages: the click
     activated every time (Vercel "Add" 3 of 3, the chooser's form submitted 4 of 4). The Vercel
     dialog's DOM appeared 15 ms after the click, but `browser_find role=dialog` run at once said
     "no match": the modal mounts at opacity 0, waits about 100 ms, and fades in over 300 ms, and
     find and snapshot dropped an opacity-0 element with its whole subtree. The tool answered a bare
     "Clicked" the moment the events were dispatched, so an early look read "nothing happened".
     - **Effect line.** `browser_click`, and `browser_keypress` with Enter or Space on a ref, arm a
       probe in the page before the input (`input-effect.ts`) and return one line in the new
       optional `effect` field, which the tool text appends: a navigation that started (main-frame
       `did-start-navigation`, same-document moves included), a popup, tab, or download (the tab
       event queue now has subscribers), a page dialog (the dialog owner calls opening listeners), a
       dialog or menu that appeared (marked still fading in), an ARIA or form state attribute that
       changed on or within three levels around the element, content or text that changed there or
       was added at the top of the body, a value or checked change, the element removed, a submit
       the page cancelled, or no change. The first effect ends the wait; only an input with no
       effect waits the 500 ms window and then says "no change seen within 500 ms", adding "only
       focus moved to the element" when that is all that happened. A key is armed after the element
       is focused, so the focus move is not counted as its effect. Measured in the harness, clicks
       with an immediate effect took 36-50 ms against 35-38 ms before; a no-op takes about 537 ms.
       An older desktop sends no `effect` and the line stays "Clicked browser element @eN.".
     - **Appearing elements.** The shared ARIA script counts an element at opacity 0 as visible,
       and marks it `appearing=true`, when it runs an animation that ends visible, or when it has a
       transition or animation declared and was inserted within the last second. Insertion times
       come from one childList observer per page, installed by the first snapshot, find, or
       observed input (`INSERTION_LOG_SOURCE`). An element held at opacity 0 with no motion, or
       inserted earlier, stays hidden. Not covered: an overlay shown by a class change rather than
       an insertion is marked only once its transition is running.
     - **Click conformance.** The background click now sends what a real mouse click sends in
       Chromium: `buttons` 1 (2 right, 4 middle) and pressure 0.5 on pointerdown and mousedown, 0 on
       the release and click; focus moves as mousedown's default action to the nearest focusable
       element, and not at all when the page cancels mousedown. It used to focus first and send
       `buttons` 0. Background clicks still reach only the page (delta 14).
     - **Open observation.** In the lead's run on 2026-11-13 10:17-10:25 the first input on a
       freshly opened Google account chooser was lost once for each input kind: on the chooser
       opened from bunny.net a click left the page unchanged for seconds and Enter then navigated;
       on the chooser opened from vercel.com a trusted Enter changed nothing and a click then
       navigated. Not reproduced (the chooser opened from bunny's own OAuth URL submitted on the
       first click 4 of 4); the page has a `data-is-submitted` double-submit guard and a BotGuard
       submit hook. An agent now sees "no change seen" and can retry knowingly.
     - **Checks.** Capture harness group `click-effect` (fade-in dialog, no-op, aria-expanded on
       the background and the trusted path, Enter, slow form post, link, cancelled submit, event
       order): 11 of 11 fail against the committed 0.5.113 build (`PASEO_CAPTURE_HARNESS_DIST_DIR`)
       and pass with this change. In that inactive harness window a trusted key does not reach a
       background guest with either build, so the Enter check requires only an honest result. Unit
       tests in `input-effect.test.ts`, `aria-snapshot-script.test.ts` (appearing, click order, the
       probe in jsdom), `service.test.ts`, `tab-events.test.ts`, `page-dialogs.test.ts`, and the
       server `tools.test.ts`.
     - **Key files:** `packages/desktop/src/features/browser-automation/{input-effect,aria-snapshot-script,focus-isolated-input,service,ipc,page-dialogs,tab-events}.ts`,
       `packages/protocol/src/browser-automation/rpc-schemas.ts`,
       `packages/server/src/server/browser-tools/tools.ts`, `packages/desktop/capture-harness/main.js`.

101. **The explorer is retired from the UI** — the owner's ask on 2026-11-13: he never uses it
     ("explorer는 아예 안써서 그거 그냥 없애고"). Its place in the right panel went to the session's task
     list, which delta 189 removed with the panel itself.
     - **What stays.** No button, shortcut, or swipe opens it on any layout. An explorer request (a
       review attachment, a folder link in the chat) only remembers the checkout's explorer tab
       (`openFileExplorerForCheckout`). The explorer, diff, PR, commit history, and branch-switcher
       panes, stores, and RPCs stay for upstream cherry-picks. File links in answers open a file tab
       as before. Browser specs that drive the explorer skip where they would open it
       (`e2e/support/helpers/explorer-retired.ts`). The iOS agent-device flow
       `e2e/mobile/agent-device/file-context-menu.ios.ad` drives it and cannot pass.
     - **No longer reachable** (each can come back on request):
       - the Changes diff view of uncommitted changes, and its compare-against-base mode;
       - its view options: unified or side-by-side, tree or flat list, hide whitespace, wrap long
         lines, expand or collapse all;
       - discarding one file's changes ("Discard changes" in the Changes list);
       - opening the changes as a workspace tab ("Open Changes tab", the working-diff tab);
       - the branch switcher in the Changes header;
       - the commit history ("Commits" section) and opening one commit's diff as a tab;
       - inline review comments on a diff, and the review attachments they put in the composer
         (an existing attachment no longer opens the Changes view);
       - "Add to chat" for a changed file or a file in the tree;
       - the Files tree: browsing, sort, hidden files, refresh, and opening a file from it;
       - file operations from the tree: new file or folder, rename, duplicate, delete, copy path,
         copy relative path, reveal in Finder, download;
       - revealing a folder from a folder link in a chat answer;
       - the PR pane: title and state, checks, pipeline jobs, reviews and approvals, activity
         timeline, refresh. The header's git actions button still shows and acts on the PR
         (view, create, merge), and the left sidebar's PR badge stays.

102. **A stored passkey never signs in by itself** — the owner's report on 2026-11-13 ("아무리
     ax-dfcorp github 로그아웃 해도 걍 로그인 하면 바로 계정 선택 못하고 ax-dfcorp으로 가버리네 …
     궁극적으로 개선해줘"). GitHub's login page, "Use a different account", and "Add account" signed
     straight back in as ax-dfcorp (network capture: `GET /login?add_account=1&return_to=/login/device`,
     then `POST /session` 302 about 0.6 s later).
     - **Why.** Login pages start a conditional-mediation request on load (passkey autofill). A
       browser leaves it pending until the person picks a passkey; delta 78's authenticator
       answered it at once and the account picker took the most recently used passkey, so no other
       account was reachable and sign-out did not hold. Electron 44's request delegate drops the
       request's mediation (it overrides neither `SetUIPresentation` nor conditional dispatch), so
       nothing browser-side says conditional or modal.
     - **Measured on 44.10.2** (standalone script, then the harness). `select-webauthn-account`
       fires for every discoverable get(), one account and conditional included; the request stays
       pending until the callback runs and resolves when it is called seconds later; a late
       callback for a request the page aborted is a no-op. `navigator.userActivation.isActive` reads
       true for a request a click or key started (person, CDP input, or the agents' user-gesture
       background click) and false after a page load and after a link navigation, but it survives
       a same-document navigation: after a click on a `pushState` "Sign in" link the login view's
       autofill still read true (harness). Electron's `input-event` fires for CDP-dispatched and
       `sendInputEvent` input on a guest; a user-gesture page script raises none. Presence
       simulation off: the request never reaches the picker and turning presence on does not revive
       it, so that route was rejected. No wrapper around `navigator.credentials.get`: page-visible
       built-ins are what bot checks compare (delta 81).
     - **Rule.** The account picker is the hold point. A request counts as asked for when the tab
       has transient user activation and its main frame has not navigated (full or in-page:
       `did-navigate`, `did-navigate-in-page`) since the tab's last gesture. Gestures are recorded in
       main: Electron's `input-event` (person and CDP input, the phone's remote input) and the
       automation adapter's user-gesture scripts (an agent's click or drag). Activation is read in
       an isolated world through CDP, beside the tab's CDP queue rather than in it, so a long command
       cannot outlast Chromium's 5 s activation window; a failed read counts as none. Asked for with
       one stored account: answered at once. Asked for with two or more: waits 60 s for a choice
       (`choose_account`). Activation but a navigation after the gesture, or an activation no
       recorded gesture explains: waits 60 s for confirmation even with one account
       (`navigated_after_gesture`). Both show a card in the tab's pane (delta 93's placement, its own
       `browser-passkey-choice` event): one account shows its name with Cancel and Sign in, several
       show one button each and Cancel; names are shown as stored, and agent results mask them.
       `browser_passkeys use` answers either. No activation (page load, link navigation): waits with
       no deadline and no card, as autofill does, until `browser_passkeys use` answers it. A newer
       request from the same frame, a navigation, or a closed tab ends the held one. A site with no
       stored passkey still fails at once (the picker never runs), registration is unchanged, and a
       request that names the credential in `allowCredentials` never reaches the picker and is
       answered as before.
     - **Records.** The authenticator signs before the picker runs, so the counter still moves (and
       syncs to the other tabs) on every assertion, but `lastUsedAt` is set when the assertion
       reaches the page, or at the signature for a credential loaded non-discoverable, which only an
       `allowCredentials` request reaches.
     - **Protocol.** New command `passkey_use` (`browserId`, optional `account`) gated through
       `browserHost.supportedCommands` like `network_export`, and an optional `request` on the
       passkeys status tab; the tool exposes it as `browser_passkeys` action `use` and masks account
       names in results. Wire ledger updated.
     - **Not covered.** A site whose only passkey route is autofill offers the person nothing in the
       tab (Electron has no autofill dropdown); its passkey button or an agent's `use` signs in. A
       site that shows its login view after a click without any navigation (no `pushState`, no
       hash change) and starts autofill within 5 s is answered at once; client-side routers change
       the URL, which this rule catches. A held request the page aborted stays in `status` until the next request
       from that frame or a navigation, and `use` on it signs in nothing.
     - **Checks.** `passkeys.test.ts` (waits without a gesture, at once with one account, a choice
       with two, pane answer, Cancel, expiry, same-frame replacement, navigation, foreign account,
       unreadable activation, `lastUsedAt`), `service.test.ts`, protocol, broker, and tools tests,
       `passkey-choices.test.ts`; capture harness group `passkeys` (autofill on load waits 3 s and
       `use` answers it, a modal request without a gesture waits, the background click on the
       passkey button signs in and aborts autofill, a `pushState` "Sign in" link followed by autofill
       300 ms later stays signed out as `navigated_after_gesture` with the card shown, a CDP trusted
       click on the passkey button signs in at once, two accounts wait and the named one signs in,
       the pane surface shows and hides).
     - **GitHub, observed** (throwaway session, a synthetic discoverable `github.com` credential with
       a random key, the picker wrapped so it could only answer null; no form submitted). `/login`
       loaded directly, the header "Sign in" link from `/` (`href=/login`, a trusted click), and
       the owner's `/login?add_account=1&return_to=%2Flogin%2Fdevice` were each a full document load
       (`did-navigate`, then two in-page `replaceState` navigations). In this fresh session GitHub
       called `credentials.get` in none of them (`isConditionalMediationAvailable()` true, the
       `js-conditional-webauthn-placeholder` form present, the username field's autocomplete plain
       `username`), so the picker never fired and no POST was sent: GitHub starts passkey autofill
       only for a browser it already knows, which a throwaway session cannot reproduce. For the
       owner's flows, which were full loads here, the new document has no activation, so the
       request waits silently (`no_gesture`). Real site, webauthn.io with the compiled hub in a
       throwaway session: after a reload the page posted only `/authentication/options` for 6 s and
       stayed signed out; Authenticate posted `/authentication/verification` 0.36 s later and showed
       "You're logged in!".
     - **Key files:** `packages/desktop/src/features/browser-automation/{passkeys,passkey-choice-surface,service,ipc}.ts`,
       `packages/desktop/src/{main,preload}.ts`, `packages/protocol/src/browser-automation/rpc-schemas.ts`,
       `packages/server/src/server/browser-tools/{broker,tools}.ts`,
       `packages/app/src/desktop/browser/{passkey-choices.ts,panel.tsx}`,
       `packages/app/src/desktop/browser/pane/{index,passkey-choice-card}.electron.tsx`,
       `packages/app/src/desktop/host.ts`; capture harness group `passkeys`. Card screenshots and the
       pixel critic's verdict: `~/.pi/agent/tmp/ui-critic/2026-11-13-passkey-card/`.
103. **A research worker archives itself once its report has reached the lead** — the owner's
     ask on 2026-11-13 ("리서치 워커 자동 보관되게 해줘 어차피 이어서 안하잖아"). The
     research-fanout lead archived each worker when its notice arrived, which was late whenever
     the lead was busy in another turn, and 27 of 1,232 workers were never archived.
     - **Option.** The agent-scoped MCP `create_agent` takes `archiveOnFinish` (default false; the
       canonical and the legacy placement shapes). Top-level creation rejects it, and the WebSocket
       `autoArchive`, schedules, the app, and `packages/protocol` are unchanged. The child carries
       the server label `paseo.archive-on-finish=true`, so every finish watcher for it archives it:
       the one `create_agent` starts, a `send_agent_prompt` follow-up's, and one re-armed or
       delivered by restart recovery (delta 44). A later prompt unarchives and runs it as before,
       and that turn's finish archives it again.
     - **Order.** The archive runs after the finish notice has been handed to the caller, or when
       the caller is archived and can never receive it; never before, because the notice reads the
       child's last message, which is gone once the child leaves the manager. It rides on the
       existing finish moment: background waits still hold it (delta 29), a `[lead review]` notice
       does not archive and the quiet end after it does (delta 80), and permission, stall, and
       "was closed" notices never archive. An errored child is reported and archived, so that
       notice ends the watch and says so instead of "Daseo keeps watching"; the finished notice is
       unchanged. A detached child ("not-owned") and a failed delivery are not archived.
     - **Without `notifyOnFinish`.** The child is archived when its first turn ends or errors and
       it holds no background wait. This path is one-shot and not journaled across a restart.
     - **Archive path.** `archiveAgentCommand`, the command behind `archive_agent`, so the
       snapshot, cascade, and client updates match a manual archive.
     - **Key files:** `packages/server/src/server/agent/agent-prompt.ts`
       (`ARCHIVE_ON_FINISH_LABEL`, `archiveFinishedChild`, `archiveAfterFirstTurn`,
       `deliverFinishNotification`), `create-agent/create.ts`, `tools/paseo-tools.ts`,
       `restart-recovery-runner.ts`; tests in `agent-prompt.test.ts` ("archiveOnFinish (delta
       103)"), `create-agent/create.test.ts` (real agent manager: the parent's notice arrives while
       the child is still idle, then the child is archived), and `mcp-server.test.ts`. pi-local's
       research-fanout skill passes the argument; its lead-side archive stays as the fallback for
       older daemons. Takes effect with the next release and daemon restart.

104. **An action can answer with the settled page, and `browser_wait` can wait until the page
     settles** — the 2026-11-13 browser-turns study (Hark Handoff² comparison): over 30 days 63% of
     browser turns did one action, model time per turn was 4.5 s median against 0.07 s in the
     tool, and the waste was "act, then a separate turn to look" and fixed pauses. A PoC (128 runs,
     8 tasks, Opus 5.5 and Fable 5.2) measured turns -15.8% (95% CI -23.9..-8.3), model time
     -18.6%, output tokens -19.0%. Description-only wording measured 0.0% and a batch tool no
     significant gain, so neither was built. Opt-in only; without the new arguments every result is
     unchanged.
     - **`snapshot: true`** on `browser_click`, `fill`, `type`, `keypress`, `select`, `hover`,
       `scroll`, `navigate`, `back`, `forward`, `reload`, `handle_dialog`, and `new_tab`. The
       desktop arms the tab's request tracker before the action (a fetch the action sends counts),
       runs it, waits for the page to settle (at most 4 s), and adds the whole-page snapshot as the
       optional `pageAfter` on the response; the tool text appends it under "Page after the action
       (settled in Nms):" after the effect line, open dialog, and tab events. A failed action
       returns as before; one that leaves a confirm or prompt open returns at once with
       `openDialog` and "Snapshot skipped"; a dialog the page opens while it settles is held or
       answered as during any command. A navigation's snapshot is the new document. `new_tab` is
       opened by the app runtime, so the tool follows it with a `settle` on the new tab. `drag`,
       `upload`, and `evaluate` do not take it (not in the measured set).
     - **`browser_wait settled: true`** sends the new `settle` command (`timeoutMs`, default 5 s,
       cap 30 s). A page that does not settle is a `browser_timeout` naming what kept it busy
       (still loading, N requests in flight, or the DOM changed N ms before the end), like the
       other conditions.
     - **Settled** (`page-settle.ts`): not loading, no request sent since arming in flight for
       200 ms, and the DOM unchanged for 200 ms with `readyState` complete, both windows running at
       once, so a quiet page settles in about 200 ms. The DOM side is one MutationObserver per
       document (child list, attributes whose value really changes since delta 175, text) over the document, same-origin frames, and open
       shadow roots, installed by the first probe and read by one probe at a time from the main
       frame. Network quiet is 200 ms rather than networkidle's 500 ms because every request after
       arming is counted while in flight, and content that arrives late re-arms the DOM window. A
       main-frame navigation restarts both windows; arming waits at most 1 s each for the
       debugger and the page, and a tab whose requests cannot be watched settles on loading and
       the DOM and says `networkWatched: false`. No `Runtime.enable`.
     - **Deadline.** The broker adds 11 s (4 s settle, 5 s snapshot, 2 s arming and transport) to a
       command sent with `snapshot`, so it never meets the generic 15 s expiry because of the wait;
       `browser_wait settled` asks for its timeout plus 3 s.
     - **Older desktop.** It does not advertise `settle`, so the broker refuses `settle` and any
       action carrying `snapshot` with `browser_unsupported` before sending (the action does not
       run); an older daemon never sends either. `packages/protocol`: optional `snapshot` args,
       the `settle` command and result, optional `pageAfter`; wire ledger rationale updated.
     - **Ref wording.** The descriptions said refs "expire when the page changes". Refs stay on
       their element for the document's life; a snapshot keeps the refs it lists and find adds its
       matches. `browser_snapshot` now says that in full; the action tools say "stay valid while
       the element stays on the page".
     - **Checks.** Capture harness group `page-settle`, 5 of 5 on 2026-11-13: a quiet page settled
       in 217 ms; a click whose fetch takes 600 ms answered in 883 ms with the rendered result in
       its snapshot; a ticker page ended at 1503 ms against a 1500 ms bound; a navigate to a page
       that renders 300 ms after load held that content; a click without the argument had no
       `pageAfter`. Unit tests in `page-settle.test.ts` (jsdom: quiet, late request, DOM that
       stops, never quiet, navigation mid-wait, same-origin iframe, unwatched network, a debugger
       that does not answer, abort), `page-commands.test.ts`, `service.test.ts`, the server
       `tools.test.ts` and `broker.test.ts`, and `rpc-schemas.test.ts`.
     - **Key files:** `packages/desktop/src/features/browser-automation/{page-settle,service}.ts`,
       `packages/protocol/src/browser-automation/rpc-schemas.ts`,
       `packages/server/src/server/browser-tools/{tools,broker}.ts`,
       `packages/desktop/capture-harness/main.js`.

105. **The phone app's left sidebar is narrower** — the owner's ask on 2026-11-13 about the
     unfolded Fold 7 (875 dp wide): "왼쪽 사이드바 너비를 좀 줄이고". The pinned left sidebar's
     default on the native app is 260 (it was 320, over a third of that screen); the web app and the
     desktop app keep 320. The panel store's persist version goes 12 -> 13, and its migration moves
     a native width of exactly 320 to 260, since that is the old default nobody chose by hand; any
     other width stays, and a missing width takes the platform default. Checks in
     `stores/panel-store/state.test.ts` (native 320 at v12, a custom native width, web 320, a
     missing width, a native 320 already at v13). Key files:
     `packages/app/src/stores/panel-store/{state,index}.ts` (`DEFAULT_NATIVE_SIDEBAR_WIDTH`,
     `defaultSidebarWidth`, `migratePanelSidebarWidth`).

106. **A lead hears every finished turn of its sub-agent** — the owner's report on 2026-11-14
     ("워커는 작업을 끝내고 가만히 있는데 리드가 그걸 모르고 주구장창 기다리는 경우가 종종 있다").
     The finish watcher ended at its first "finished" notice, so every later turn of the child that
     the lead had not started ended silently. Evidence (audit
     `brain/Memory/Agent/personal-root/lead-missed-child-finish-audit-2026-11-14.md`): 2026-11-13
     lead `01a1afcb-789a` / implementer `01a1d234-e260` got "the critic is running" at 15:20 KST;
     the critic's notice restarted the implementer, whose final `[lead review]` report at 15:30
     reached nobody until the owner asked at 17:24 (same shape: lead `01a1d237-3f69` / child
     `01a1d361-15de`). From 2026-10-25 to 11-14, 55 report-like turn ends of 477 non-research
     children followed a terminal notice with no notice; the first restart cause was the child's
     own sub-agent's notice in 12 and its own wait wake in 6, and 17 were found only because the
     owner wrote. Separately, child session `01a1d1b0-0857` at 2026-11-12 22:11:04Z registered a
     wait (`1 wait(s) pending`) and in the same second received a wake built earlier with
     `pending=0`; the count dropped to 0, "finished" went out at 22:11:05, and the final report at
     22:13:25 was never announced (the lead sat idle 27 minutes).
     - **A watch lasts as long as the parent-child relation.** After a notice the watcher keeps
       listening. It owes the caller a finish from `create_agent` or a `send_agent_prompt` with
       notify-on-finish until one is delivered (a failed delivery stays owed and the next turn end
       retries it). After that, a turn end is reported only when its last message differs from the
       last report the caller received (compared by a sha256 prefix) and is not empty or exactly
       `[wait noted]`, and only to the child's own parent: a follow-up to an agent the caller does
       not own reports that one turn, as before. A `send_agent_prompt` with `background: false`
       (the tool returns the result) or `notifyOnFinish: false` marks that turn as read by the
       caller. A new request for the same pair refreshes the live watcher (delta 80's one watcher
       per pair); it no longer replaces it.
     - **A child waiting on its own sub-agents is not finished.** Its watched sub-agents (watches
       whose caller is the child, with a finish still owed) hold its "finished" like background
       waits do (delta 29), with the same `[lead review]` release at once (delta 80). The hold ends
       when their finish, error, review, or close notice has been sent to the child, or when their
       watch ends without one (not owned, caller archived, a failed delivery). A sub-agent with no
       activity for 61 minutes stops holding; a timer re-checks the held child at that moment, so
       the cap does not wait for the next state change (the background-wait cap does).
     - **A wake's stale count no longer erases a newer wait.** The Pi adapter never lowers the count
       from a wake below the waits it saw registered and not yet settled; a wake's `pending` is
       computed when pi-local builds it, before a registration that reaches the adapter first. Tool
       results (`wait_for`, `wait_cancel`, `wait_status`) are computed when the tool runs and stay
       authoritative, and they also trim an id whose end the adapter never saw (waits lost in an
       in-process reload). A matching output line (`fired`) keeps its wait; exit and timeout settle
       it. pi-local is unchanged.
     - **Which idle sends which notice:**

       | Child event                                                 | Notice to the caller                                         |
       | ----------------------------------------------------------- | ------------------------------------------------------------ |
       | idle with background waits or watched sub-agents pending    | none; a `[lead review]` report: "is waiting for your review" |
       | idle, a finish owed                                         | finished                                                     |
       | idle, nothing owed, a new report, child owned by the caller | finished                                                     |
       | idle, nothing owed, same report, empty, or `[wait noted]`   | none                                                         |
       | idle after a turn the caller read itself or declined        | none                                                         |
       | error, permission request, 20 min silent while running      | errored, needs permission, stall (unchanged)                 |
       | closed while a finish is owed or the child is held          | was closed; the watch ends                                   |
       | closed otherwise, caller archived, child no longer owned    | none; the watch ends                                         |

       An `archiveOnFinish` child keeps delta 103 exactly: its first finish or error is its last
       notice, then it is archived.

     - **Bounds.** A watch ends when the child closes or is archived, the caller is archived, or the
       child is detached. A continuing watch (nothing owed, nothing held, no turn running) ends
       after 7 days with no child activity, and at most 500 watches live per daemon: the quietest
       continuing one makes room. An idle unload keeps the watch (it emits no close). Registries
       are per agent manager.
     - **Journal.** Entries carry `finishOwed` and `lastReportHash` and are updated when they
       change; an entry written before this delta reads as owed. Restart recovery re-arms a
       continuing watch without loading its child, re-arms a woken child's watch with its state,
       and after delivering an owed finish re-arms the parent's continuing watch.
     - **Logs.** `finish_watch.ended` (child closed, caller-gone, quiet, evicted),
       `finish_watch.not_delivered` (caller-gone, not-owned) at info; `finish_watch.held` and
       `finish_watch.repeat_suppressed` at debug.
     - **Key files:** `packages/server/src/server/agent/agent-prompt.ts`
       (`setupFinishNotification`, `callerReadsNextTurn`, `finishReportHash`,
       `SUB_AGENT_HOLD_MAX_MS`), `tools/paseo-tools.ts`, `restart-recovery.ts`,
       `restart-recovery-runner.ts`, `providers/pi/agent.ts` (`recordBackgroundWaits`); tests in
       `agent-prompt.test.ts` ("a watch lasts as long as the parent-child relation", "a child
       waiting on its own sub-agents is not finished"), `restart-recovery.test.ts`, and
       `providers/pi/agent.test.ts` ("a wake built before a new registration does not erase it").
       Takes effect with the next release and daemon restart. Leads on the old skill text may get
       more notices; each reads like today's "finished".

107. **A parked popup renders while it is awake** — the lead's report on 2026-11-14: Google sign-in
     on dashboard.capsolver.com never finished. Its `/passport/oauth2/google` callback posts to the
     opener from `requestAnimationFrame` and closes; in Daseo the callback never ran. Measured with
     a two-site repro (opener on `127.0.0.1`, identity page on `localhost`, callback back on the
     opener's site): in 0.5.117 and in a fresh dev build the parked popup rendered 0 frames per
     second with `visibilityState` "visible" and 10 timer ticks a second, `browser_screenshot`
     answered "has not painted yet", and the same callback without rAF reached the opener in 569 ms.
     The hidden parking window was not the cause: a bare Electron 44.10.2 popup in the same window
     rendered 75 fps. Bisecting the adoption path pointed at `preparePaseoBrowserWebContents`,
     whose lifecycle `track` calls `webContents.setBackgroundThrottling(false)`.
     - **Two Electron behaviors.** (1) With throttling turned off by that call (at adoption, or by
       a lifecycle throttle followed by a wake), Electron sets `disable_hidden_` on the popup's
       widgets, so the opener-site widget Chromium swaps out when the popup leaves for the identity
       provider is never hidden. The return navigation reuses it, nothing shows it again, and its
       surface is never embedded: no frames until the popup leaves that site again. Hiding and
       showing the view or toggling the flag did not recover it; the `webPreferences` value at
       creation did not cause it. (2) A popup moved from the app window back into the never-shown
       parking window (presented, then the user switched away) is hidden by Chromium and never
       shown again: `visibilityState` "hidden", 0 frames, with any throttling setting.
     - **Mechanism.** Popups keep Chromium's default throttling for their whole life; the popup
       options no longer carry `backgroundThrottling: false`. For a popup the lifecycle's "throttling
       off" is a paint hold: CDP `Emulation.setFocusEmulationEnabled` on its own debugger session,
       which Chromium implements as a visible capture, so the page renders and reports visible
       wherever its view sits (the state of a tab being recorded). The hold is taken while the
       popup is awake and parked and released while it is presented, so a popup the user looks at
       keeps real focus and blur. Idle steps are unchanged: throttled after 2 minutes releases the
       hold, frozen after 15 stops rendering, the next command, capture, stream, or presentation
       wakes it and takes the hold again. A held page reports `document.hasFocus()` true, as a
       Chrome popup window does when it opens. Rejected: parking inside the app window (a child
       view at index 0 still paints over the app page, measured), a view outside the window bounds
       ("hidden", measured), and a shown transparent window (not tried: it would show in Mission
       Control and the window switcher).
       `webContents.incrementCapturerCount` no longer exists in Electron 44.
     - **Crash found on the way.** Re-attaching the debugger from its `detach` event while the
       popup closes (reason "target closed") crashed the main process (SIGSEGV). The hold ignores
       that reason and re-applies after any other detach one macrotask later, only to a live popup.
     - **Measured after the change** (dev build, 2026-11-14): the rAF callback reached the opener
       in 360-583 ms and the popup closed in 402-603 ms, from an agent tab in the foreground
       workspace and in a background workspace; a parked popup rendered 150 frames in 2 s and,
       left alone, froze (longest frame gap 1588 ms) and rendered 149 frames in 2 s after a
       command woke it. App CPU with five parked popups, percent of one core over 20 s: awake
       11.1 (animated page) and 10.7 (static), frozen 2.5 and 1.9; before the change 11.6 and
       11.4, frozen 2.5 and 2.4 (those popups painted before too, since they made no cross-site
       return). Turnstile on `/passport/change-password` (the lead's "Captcha Loading") issued
       its token in 1.2-1.8 s in 0.5.117 in a root tab and in a parked popup: not reproduced,
       nothing changed for it.
     - **Tests.** `packages/desktop/e2e/browser-tabs.e2e.mjs` runs a last phase after Playwright
       disconnects, because Playwright attaches focus emulation to every new page and would keep a
       parked popup painting by itself: an OAuth round trip from each workspace within 2 s, frames
       in a parked popup and in a background-workspace tab, host focus kept (read through one plain
       CDP session on the app renderer), and the idle freeze and wake. With the old popup options
       restored it fails at the first round trip. Unit tests: `popup-painting.test.ts`.
     - **Key files:** `packages/desktop/src/features/browser-webviews/popup-painting.ts`
       (`PopupPaintHold`, `shouldHoldPopupPainting`), `browser-webviews/index.ts`
       (`createPopupPaintHold`, `preparePaseoBrowserWebContents` `popup`), and `main.ts`
       (`getBrowserPopupWindowOptions`).

108. **Durations take a day unit** — the lead's tool-failure audit on 2026-11-14: agents sent
     `expiresIn: "2d"` or `"3d"` to schedule and heartbeat tools four times in two weeks, and each
     call failed with "Invalid duration format". `parseDurationString` adds `d` (24 hours) to its
     units, so `2d` is 172,800,000 ms and `1d12h` is 36 hours; the error's examples list `2d` and
     `1d12h`. Every string without a digit-plus-`d` part parses as before, including the old scan's
     habit of accepting a string with any match and ignoring the rest (left alone on purpose:
     tightening it is a separate change). A string that already mixed a day part with another unit
     now counts the days too (`1d2h` was silently 2 hours, now 26); none appeared in the audited
     calls. Bounds are the callers' as before (`every` must still map to five-field cron, `48h` and
     `2d` give the same result). Checks in `agent/mcp-shared.test.ts`. Key file:
     `packages/server/src/server/agent/mcp-shared.ts` (`parseDurationString`).

109. **Every Pi slash command answers in Daseo** — the owner's ask on 2026-11-14 ("걍 다
     통일되게, 다 통하게"): `/reload` typed in Daseo reached the model as prompt text and cost a turn.
     Pi's interactive mode handles its 24 built-ins (Pi 1.5.2 `BUILTIN_SLASH_COMMANDS`) itself;
     RPC `get_commands` lists only extension, prompt-template, and skill commands, and the daemon
     handled only `/compact` and `/autocompact`.
     - **Table.** `PI_BUILTIN_COMMANDS` gives each built-in one handling, and autocomplete lists
       all of them. Run through the agent manager, so the client sees the same state as after
       the matching UI action: `/reload` (the "Reload agent" path: a new Pi process on the same
       session file, so extensions, skills, prompts, and context files are read again; refused
       while a turn runs; background waits are reported as with any reload), `/model [x]`
       (provider/id, bare id, display name, or a unique part; several matches are listed, never
       guessed), `/thinking [level]` (checked against Pi's levels for the model), `/name <x>`
       (Pi session name, tab title, and for a top-level agent the workspace title, locked as
       manual like a sidebar rename). Run in Pi: `/compact`, `/autocompact`, `/export [path]`
       (HTML through RPC; a `.jsonl` path copies the session file and never overwrites). Shown
       in the timeline: `/session` (state and stats), `/changelog` (newest section of the
       CHANGELOG.md next to the `pi` on PATH), `/hotkeys` (where Daseo lists shortcuts).
       Answered with where Daseo does it: `/tree` and `/fork` ("이 메시지로 되감기"; RPC `fork`
       and `clone` swap the session file under Daseo's record and timeline, so they never run),
       `/clone`, `/resume` and `/import` (세션 가져오기), `/copy` (the server cannot reach the
       device clipboard), `/share` (publishes outside; no confirmation route, so `/export`
       instead), `/settings`, `/scoped-models`, `/login` and `/logout` (`pi auth login`, plus
       the extension commands whose names hold auth, login, logout, or account), `/trust`,
       `/bug`. `/new` and `/quit` stay the client's aliases of `/clear` and `/exit`; the server
       answers only their argument forms.
     - **Unknown commands.** A prompt is a command candidate only when it starts with `/name`,
       the name an ASCII letter then letters, digits, `_`, `:`, `.`, or `-`, followed by
       whitespace or the end; `/Users/me/a.txt` and `/폴더` stay text. A candidate that is
       neither a built-in nor in the RPC list is stopped only when it looks like a typo: one
       edit (a changed, missing, extra, or swapped letter) from a known name, and four letters
       or more. It is answered "/x 명령은 없습니다" with "혹시 이 명령인가요: /y" and how to send
       it as text: a word before the slash, because the client trims a leading space. Every
       other unknown `/word` goes on as before: the Claude Code harness behind the Pi bridge
       answers its own commands (`/code-review`, `/loop`, `/init`, about 40), and `/tmp 봐줘` is
       text. Prefix and substring matches never stop a prompt (autocomplete offers those), and
       two edits were too loose (`/effort` hit `/export`, `/rename` hit `/name`). Claude Code
       commands that share a built-in's name (`/model`, `/resume`, `/export`, `/login`, `/bug`)
       are now Daseo's. The RPC names are cached at session start, on every autocomplete
       listing, and after a relaunch; before the first answer arrives the prompt goes to Pi as
       before. An extension, template, or skill whose name equals a built-in keeps running in Pi.
     - **Senders that are not the timeline.** Out-of-band handling sits in `startAgentRun`, so
       it sees the composer, MCP `send_agent_prompt`, and MCP or app `create_agent` initial
       prompts. Schedules, heartbeats, finish and recovery notices, and `wait_for` wakes never
       reach it: they arrive wrapped in `<paseo-system>` (wakes inside Pi), and a new-agent
       schedule runs its prompt through `runAgent`, so an extension command in a scheduled
       prompt runs in Pi as before. A command answered out of band starts no turn, so
       `send_agent_prompt` and `create_agent` now return its reply as `lastMessage` with
       guidance saying no turn ran, set up no finish watch, and do not wait for a run. Before,
       a blocking call waited for a turn that never came and a notified caller heard nothing.
       `tryRunOutOfBand` hands the replies to its caller through an optional callback.
     - **Also.** An out-of-band prompt no longer feeds workspace auto-naming (delta 37). Replies
       are Korean timeline messages. No protocol or client change: the out-of-band context
       gained an optional `host` inside the daemon only, so Mac, web, and phone behave alike.
     - **Upgrade check.** `~/ws/pi-local` `npm run doctor` imports this table and the installed
       Pi's `BUILTIN_SLASH_COMMANDS` and warns with the names Daseo lacks (2026-11-14: 24 of
       24). A doctor check, not a Daseo test: it reads the Pi that Daseo launches, which CI does
       not have, and doctor is what runs after a Pi upgrade.
     - **Tests.** `builtin-commands.test.ts` (table, parsing, typo rule),
       `builtin-command-runner.test.ts` (per-command behavior), Pi `agent.test.ts` (routing,
       Claude Code and path pass-through, the word-before-slash escape), one
       `agent-manager.test.ts` case for the host rename, and `mcp-server.test.ts` and
       `create.test.ts` for the reply to MCP senders.
     - **Key files:** `packages/server/src/server/agent/providers/pi/builtin-commands.ts`,
       `builtin-command-runner.ts`, Pi `agent.ts` (`tryHandleOutOfBand`), `agent-manager.ts`
       (`createOutOfBandHost`, `setWorkspaceTitleSetter`, `tryRunOutOfBand`), `agent-prompt.ts`
       (`OUT_OF_BAND_GUIDANCE`), `tools/paseo-tools.ts`, `create-agent/create.ts`,
       `bootstrap.ts`. Takes effect with the next release and daemon restart.

110. **Agents reach elements inside cross-origin iframes** — the lead's report on 2026-11-14: on
     Fly.io's Stripe Checkout the whole card form sits in one cross-origin iframe, the snapshot
     showed it as one line with no refs, `browser_find` found nothing, and keys sent after focusing
     the iframe never entered it, so no tool (and so no `browser_fill_secret`) could fill it.
     Payment forms, embedded sign-in widgets, and embedded editors all use this pattern.
     - **Snapshot and find.** A cross-origin iframe's content now appears under its iframe line,
       and its refs carry the frame: `@f1e3` (Playwright MCP's convention). The page's script marks
       each cross-origin iframe with its window path (its index in `parent.frames` at each level
       from the top, all readable across origins); the host matches the path to an Electron
       `WebFrameMain` by running the same path script in the frame, then runs the frame's own copy
       of the snapshot or find script there. Frames share the page's 1,500-node, 500-ref, and
       80,000-character limits in document order; frames under 2 px on a side or placed above or
       left of the page (Stripe's controller, invisible captchas) stay one line; at most four frame
       levels; a frame that does not answer in 3 s stays one line. A page without cross-origin
       iframes runs the same single script as before. Frame numbers stay with the frame
       (`frameTreeNodeId`) for the tab's life, like element refs.
     - **Actions.** click, fill, type, select, hover, keypress, scroll, evaluate and read with a
       ref, and `browser_find` work on frame refs; the element check runs in the frame, and each
       iframe boundary above it is crossed by the parent's script (finds the iframe element showing
       that window, checks it is visible, still, on screen, and not covered, and moves the point by
       its border and padding), so trusted input lands at tab coordinates. Background clicks and
       fill run in the frame with its own event classes. `browser_evaluate` without a ref stays in
       the main frame; no "run in any frame by URL" escape was added. drag, upload, styles, and an
       element screenshot refuse a frame ref with `browser_unsupported` (each needs DevTools
       access inside the frame that the main session does not have). `browser_wait text` also
       looks inside the tab's frames, every eighth poll (about 200 ms).
     - **Text and keys.** The tab's own input reaches every frame in the page's renderer, so a
       cross-origin but same-site iframe (js.stripe.com inside checkout.stripe.com) takes typed
       text as before. A frame in another renderer process (another site, so Stripe's form on a
       shop's page) gets nothing from `sendInputEvent`, and `webContents.insertText` while such a
       frame has focus crashed the tab's renderer (Electron 44.10.2, exit code 11, measured). Its
       text (`Input.insertText`) and keys (`Input.dispatchKeyEvent`) now go through its own DevTools
       target: attached with `Target.attachToTarget` for the one input and detached after, chosen
       among the browser-wide iframe targets by a random key the frame's own script set a moment
       before (a URL can be open in two tabs). No `Runtime.enable`. `browser_type` and
       `browser_keypress` without a ref, and the phone's streamed text and keys, follow the page's
       focus into such a frame the same way; before, the phone typing into a tapped card field hit
       the same renderer crash, and the phone's focus probe now asks the focused frame itself, so a
       tapped card field keeps the phone keyboard up. Focus in an iframe that cannot be matched
       fails with a message instead of risking the crash.
     - **Values.** A filled field inside a frame prints in a snapshot exactly as in the main
       document: the value is its name only when it has no label, aria-label, or placeholder
       (Stripe's fields have aria-labels). No special casing.
     - **Protocol.** The ref pattern widens from `@e\d+` to `@(?:f\d+)?e\d+` in
       `packages/protocol` and the server's tool schema; only a desktop with this delta hands out
       `@f` refs. `browser_snapshot`'s description says which tools take them; `browser_wait`'s says
       text includes iframes.
     - **Checks.** Capture harness group `cross-origin-frames`, 8 of 8 on 2026-11-14 (fixture, see
       `docs/browser-capture-harness.md`). The `frames-network` group now expects the cross-origin
       frame's content with frame refs. Stripe's public test-mode payments demo
       (`stripe-payments-demo.appspot.com`, card frame from js.stripe.com in its own process) in the
       compiled build: refs `@f1e1`-`@f1e3` for card number, expiry, CVC; typing 4242424242424242,
       1234, 123 by ref gave `4242 4242 4242 4242`, `12 / 34`, `123`, each `is-complete` with
       `aria-invalid="false"`. Unit tests: `frame-input.test.ts`, frame cases in
       `snapshot-engine.test.ts`, `aria-snapshot-script.test.ts`, `service.test.ts`,
       `trusted-input.test.ts`. Snapshot of pages without cross-origin iframes is unchanged:
       example.com, Wikipedia "Electron (software framework)", and Python's `json` docs gave the
       same node, ref, and character counts in 0.5.120 and this build (18/1/1,032,
       1,500/111/18,926, 1,500/23/6,300).
     - **Key files:** `packages/desktop/src/features/browser-automation/{frames,frame-input}.ts`
       (new), `snapshot-engine.ts`, `aria-snapshot-script.ts`, `actionability.ts`
       (`waitForActionableRefTarget`, frame carry), `service.ts` (`resolveRef`, `keyboardRoute`),
       `ipc.ts` (`listFrames`, `sendFrameInput`), `trusted-input.ts` (`planCdpKeySteps`).
       Already-open tabs need no reload.

111. **No Finder button** (its panel toggle went with delta 189) — the owner's ask on 2026-11-15
     ("맨 오른쪽 상단에 … task list로 바뀐거 아이콘이 와리가리하지 … 그 사이드 패널 아이콘? 그걸로
     해줘 어떨 땐 + - 그 코드 변화 보여주는 아이콘 되고", "finder 아이콘도 안떠도됨. 필요 없음").
     - **Open in editor.** The header's open-in-editor split button (Finder, VS Code, and the other
       desktop open targets) is not drawn. `workspace-open-in-editor-button.tsx` and
       `components/icons/source-control-panel-icon.tsx` have no caller left and stay in the tree
       for upstream cherry-picks; the former was deleted with delta 116. File links in answers and the file menu's reveal action are
       unchanged.
     - **Key file:** `packages/app/src/screens/workspace/workspace-screen.tsx` (`headerRight`).

112. **Terminal (tmux) tab row** — the owner's pick on 2026-11-15, option A of `~/paseo-builds/preview/daseo-tabs-terminal.html` ("세션 위 탭 … 너무 프로그램 같아서 … 편의성은 그대로 유지하고 닫기라던가 +").
     - **Tabs.** Wide tab rows (the desktop row and every split pane's row) read like a tmux status line. A tab is text: a faint mono `N:` index (one-based, per pane), the agent status mark when there is one (running ring, failed or attention dot, needs-input alert), and the title. Per-kind icons are gone from tabs; the subagents track keeps them. An untitled tab shows its kind word (`agent`, `term`, `web`, `file`, `diff`, `setup`). The active tab of the focused pane is reverse video: accent fill, accent-foreground bold text; in an unfocused pane it is reversed in the muted foreground. Idle tabs are muted text with the surface2 hover fill. On a reversed tab the status mark sits in a surface0 knockout, because the Daseo running colour is the accent.
     - **Close and add.** The close slot is always laid out; its × shows on the active tab and on a hovered tab, and a hidden × takes no presses (a tap there selects the tab). On touch with the wide layout × shows only on the active tab. `+` is a text glyph. The modified dot, middle-click close, drag reorder, rename, context menu and tooltips are unchanged.
     - **Narrow rows.** Tabs size to their content up to the old width budget. A narrow row truncates titles the way tmux does: equal shares first, then the active tab holds about 6 cells of title plus the ellipsis while inactive titles shrink to about 3 cells, then inactive tabs go to bare `N:`, then the row scrolls and keeps the active tab in view. The active tab is never index-only.
     - **Right-side words.** The controls are hint-line words: `▾` (the new-tab menu, with recently closed tabs), pinned launchers as `term`, `web`, `agent` or the profile's lowercased name, and `vsplit`/`hsplit`, with the same handlers, conditions, translated labels and shortcut tooltips. The icon-only pinned-launcher row is deleted.
     - **Compact.** The switcher trigger shows the active tab as `N:title` in the same reverse video, followed by `▾`; switcher rows show `N:title` with the status mark.
     - **Key files:** `screens/workspace/workspace-desktop-tabs-row.tsx`, `workspace-tab-presentation.tsx`, `workspace-tab-layout.ts`, `workspace-screen.tsx`, `components/split-container.tsx`, `workspace-pins/launch.tsx`; i18n `workspace.tabs.actions.moreActions`.

113. **Sidebar hierarchy, a two-word footer, the composer on the bottom edge** — the owner's asks on 2026-11-15 ("전체 경로가 오히려 indent가 들어가있고 세션이 … 왼쪽에 있어서 이 계층이 시각적으로 헷갈림", "help 필요 없으니 제거 … host랑 home도", "오른쪽 사이드바 열렸을 때 x도 없애줘 … 프로그램 전체 끄는듯한 오해", "입력창 하단에 푸터 기기 이름 … 세션 이름 … 모델이름 … 지금 시간 … 없애주고 입력창 인터페이스 하단에 잘 붙여주고").
     - **Hierarchy (amended 2026-11-19: everything flush left).** The owner asked for no visual hierarchy by empty space ("계층에 따라 빈공간으로 시각적 구분을 하지 말고 다 왼쪽으로 쫙 잘 붙이고 … 사이드바 너비 좀 더 좁히고 싶어서"). Every sidebar row (workspace, pinned, project header, status-grouped, `+ New workspace`, Show more) has the one left inset `SIDEBAR_ROW_INSET` (8 px), so a project header's `~/name`, a session's status dot or kind icon, a pinned row's project icon, and the `+` or chevron of the trailing rows all start at x 16, the x of New workspace and History above the list. The session title follows one 4 px gap right of the 16 px icon slot (x 36). The selection pointer `>` reserves no column: the selected row draws it inside that inset, left of the icon (x 9 to 15), and unselected rows render nothing there. The project header's leading slot (chevron on hover, aggregate status glyph, archive spinner) follows `~/name` instead of standing in front of it. The minimum sidebar width is 160 px (was 200). The `── label ──` rules keep their positions. Measured in the browser e2e at 320 and 160 px: header text x 16, icon x 16, title x 36. Before, in order: 2026-11-15 rows under a project stepped in one icon column (header text x 52, icon x 52, title x 76); the first 2026-11-19 pass removed the step but kept the pointer column and the header's empty leading column (icon x 36, title and header text x 52).
     - **Footer.** Only `add project` and `settings`, with their tooltips and shortcuts. `host`, `home` and `help` are gone, along with the help menu and the footer host picker. Hosts are in the Settings host picker, diagnostics in Settings, and shortcuts in the command center. The help menu's Discord, GitHub issue and changelog links and its host version list are no longer reachable from the sidebar.
     - **Status line removed** (lead, `e0dc10ec7`). The desktop line under the composer (host block, workspace, branch, model, clock; deltas 51 and 89) is deleted. On wide layouts the composer drops its outer bottom padding, so the prompt line's own padding is the bottom inset: the hint line ends about 20 px above the window edge, where a 16 px band plus the status line used to be. Phones are unchanged. The new-workspace screen and the setup dialog, which share the composer, also lose those 16 px on wide.
     - **Checks.** `e2e/browser/sidebar-workspace.spec.ts`: header text x equals session icon x within 2 px, the title sits to its right and at most 40 px from the sidebar's left edge; no `explorer-close` on wide; the header toggle closes the panel. `e2e/support/helpers/{hosts,startup-dsl}.ts` read the host from Settings. `sidebar-help.spec.ts` was deleted.
     - **Key files:** `packages/app/src/components/sidebar/sidebar-selection-pointer.tsx` (`SIDEBAR_ROW_INSET`, the overlaid pointer), `sidebar/sidebar-workspace-row-content.tsx`, `components/sidebar-workspace-list.tsx`, `sidebar/sidebar-status-list.tsx`, `sidebar/sidebar-workspace-row.tsx`, `components/sidebar/sidebar-group-toggle-row.tsx`, `components/left-sidebar.tsx`, `components/sidebar/footer-words.ts`, `composer/index.tsx`.

114. **Empty workspaces in git projects are deleted on leave too, and their row goes** — the owner's report on 2026-11-15 ("새 세션 만들었는데 아무 대화도 없이 다른곳으로 가면 … 아카이브 할필요 없이 없어져야 … 안그럼 내가 또 main 그거 아카이브하고"): an empty new workspace still stayed behind as `main` (git projects) or `ddgk`. Two causes.
     - **Kind exclusion.** Delta 70 never applied to `local_checkout`, which it took to be "the project checkout"; but every local-isolation workspace in a git project is a `local_checkout` at the project root, so none were deleted (production log: all 18 discards were `directory`; 19 empty `local_checkout` workspaces had been archived by hand). The exclusion is gone on both the app and the daemon; pinned, renamed, agents (archived too), terminals and worktree changes still keep a workspace, and only the record is removed, never the directory. A project with no workspaces left stays listed.
     - **Row stayed after reconnect.** A sync `fetch_workspaces_request` returns only workspaces changed since the cursor, and the session remembered only those as known to the client, so a later remove of an unchanged workspace was skipped and its row stayed until a full reload. The sync read now registers every workspace the client holds (also fixes stale rows after archive or remove on a reconnected phone).
     - Not covered: closing the app while inside an empty workspace leaves it until he opens it again and leaves. A startup sweep was not built: unsent drafts live only on the device, so another device's draft could be lost.
     - The protocol comment lists `main_checkout` as a reason only older daemons send.
     - **Key files:** `packages/app/src/workspace/discard-empty-rules.ts`, `packages/server/src/server/session.ts` (`findReasonToKeepWorkspace`, `readWorkspaceDirectoryPage`), `session.workspaces.test.ts`.

115. **Ubuntu bash prompt, prompt band, terminal prose, 24-hour transcript times** — the owner's picks on 2026-11-15 from `~/paseo-builds/preview/daseo-more-terminal.html` (items 1 and 5) and option B of `daseo-prompt-contrast.html` ("내가 보낸 메시지는 너무 눈에 안띄어서 … 가로 선 이런걸로 구분하지는 말고", "B로 진행"; font stays D2Coding).
     - **Prompt.** The composer and every sent prompt start with Ubuntu's default PS1 `user@host:path$`: `user@host` in bold accent, `:` plain, the path in bold `promptPath` (Tango bright blue `#729FCF` in Daseo), then `$`. `\h` is the daemon's `server_info.hostname` up to the first dot, falling back to the host label. `\u` is the home folder the working directory sits under (`/Users/<u>`, `/home/<u>`, `/root`, `C:\Users\<u>`); the daemon does not report its OS user, and outside a home the user is dropped. `\w` shows that home as `~`. Since 0.5.124 (owner, the same day on the Fold: "너무 길고 쓸때없는디", "안에 경로인사람은 더 기네") every layout shows only bash's `\W` form, the last folder and `$` (`office$`, `~$`); the `user@host` and full-path form stays in the code behind `compact: false` and has no caller. On native the composer's prompt is centred in the input's minimum height, because the input centres its line there and the prompt sat above the typed text. The prompt is `aria-hidden` and not selectable; copying a message copies only what was typed. In a narrow pane the composer prompt is capped at 60% width and cut with `…`.
     - **Prompt band.** A sent prompt is bold `userPromptForeground` (`#FFFFFF` in Daseo) on a full-width `userPromptBackground` band (`#45173A`, midway between surface2 and surface3; Tokyo Night `#24283b`), with no border or rule. It bleeds to the pane edges by the stream gutters, now named once in `agent-stream/spacing.ts`. The meta row (time, undo, copy) sits below the band.
     - **Assistant prose** uses `assistantText` (Tango normal white `#D3D7CF`, 12.1:1 on `#300A24`; Tokyo `#a9b1d6`, which equals that theme's muted colour). Headings, links, code and the prompt keep their colours. Other dark themes get the band and prompt but keep their prose colour.
     - **Headings and bullets.** In assistant replies every heading level is body size, bold, in the accent, with no rule under it, behind faint `#` marks equal to its level; copy skips the marks. File preview and PR markdown keep their headings. The list bullet is `-` everywhere.
     - **Times.** Transcript times (message meta rows, turn footers, response footers, system notification rows) are 24-hour via `formatTranscriptTimestamp`: `HH:mm` today, `MM-DD HH:mm` this year, `YYYY-MM-DD HH:mm` otherwise. History, schedules and settings keep `formatMessageTimestamp`.
     - **No rule above the composer.** Spacing and the prompt mark the input. A read-only composer lost its dotted top border; its muted text is the remaining cue.
     - **Key files:** `styles/theme.ts`, `styles/markdown-styles.ts`, `components/message.tsx`, `components/markdown/renderer.tsx` (`assistantProse`), `composer/input/{input.tsx,shell-prompt.ts,shell-prompt-view.tsx,use-shell-prompt-parts.ts}`, `utils/time.ts`, `utils/markdown-list.ts`, `agent-stream/{spacing.ts,view.tsx,strategy-web.tsx,system-notification-row.tsx}`.

116. **Nano key hints, header words, bracket buttons, checkbox tasks, no rules over the composer** — the owner approved items 2-4 of `~/paseo-builds/preview/daseo-more-terminal.html` on 2026-11-15 ("2번도 굿 3번도 굿, 4번도 굿") and asked for fewer rules ("가로선도 더 없애서 … 입력창 바로 위랑 서브에이전트 떠도 그 바로위 가로선. 경계를 없애야 더 터미널 같잖아").
     - **Hint line keycaps.** In the composer hint line only, a key is reverse video, the way nano and htop print their bottom line: bold dark text (`surface0`) on a light muted block (`foregroundMuted`), with no border, then the word (`⇧⏎ newline`, `⌘L focus`, `/ commands`, `@ files`). On macOS every modifier is its glyph, Shift included; other platforms keep their spelling. Only bound shortcuts show, and phones show none, as before. Tooltips and menus keep the bordered keycap. Contrast: 7.2:1 (Daseo), 8.5:1 (Tokyo Night), 4.8:1 (light).
     - **Header words.** The workspace header's boxed controls become words in the sidebar footer's style (mono, small, muted, brightening on hover or while open), English in every locale, with translated accessibility labels: `···` → `menu`; the scripts `▷ ▾` → `run ▾` (`run` in the accent while a script runs); the git `Commit ▾` box → the primary action's word plus `▾`. The git words are commit, pull, push, `sync`, `pr`, `merge`, `auto-merge`, `auto-merge off`, `update` and `archive`; a finished action shows `commit ✓`, pending shows the spinner. The narrow-header icon-only mode (`hideLabels`) is gone. The phone header gets `menu` too.
     - **Bracket buttons.** The app `Button` prints a labelled default, secondary, outline or destructive button as `[ Label ]`, with no fill or border: default in the accent, secondary and outline muted, destructive in the destructive colour, the light hover fill on hover and press, disabled at half opacity. Size, hit area, the loading spinner and the icon beside the label are unchanged. Ghost buttons and label-less (icon-only) buttons keep their look. The sidebar callout's actions use `Button` (the draft's "Import session" button was removed in delta 149). Icons that were coloured for a filled button take the variant colour.
     - **Task markers.** Task rows in the transcript's todo row use checkbox text instead of circle icons: `[>]` in progress (running colour), `[?]` needs a decision (warning colour), `[ ]` to do and `[=]` on hold (muted), `[x]` done and `[-]` dropped (faint), in the mono face at the row's text size.
     - **No rules.** No rule above the subagents track. The prompt line's own top rule went in delta 115. The rule between the subagents track's header and its list stays.
     - **Key files:** `composer/hint-line.tsx` (`HintKeycap`), `screens/workspace/header-word.tsx`, `screens/workspace/workspace-scripts-button.tsx`, `git/actions-split-button.tsx` (`GIT_ACTION_WORDS`), `components/ui/button.tsx` (`resolveBracketTone`), `components/sidebar-callout.tsx`, `components/task-list-row.tsx` (`TASK_STATE_MARKERS`), `subagents/track.tsx`.

117. **20 restart-ready chats without whole-cache writes** — the owner approved keeping 20 recently viewed timelines on disk on 2026-11-15, after an app update left all but five chats behind a first-open loading panel. Each timeline keeps at most 50 rows; the total UTF-8 cache budget remains 32 MiB.
     - **Per-chat storage.** Version 9 keeps the host directory, checkpoint and ordered timeline keys in the existing index, with one storage value per chat. A timeline-only change writes only that chat; the index is rewritten only when its directory or ordering changes. Size accounting stays in memory rather than changing the index on every streamed character. Eviction and host removal delete discarded keys; startup cleanup also removes keys left by an interrupted write. Native AsyncStorage and web IndexedDB share this layout.
     - **Focused-first restore.** Read and apply the focused chat before the registry becomes ready. Other cached chats hydrate in the background, only into a still-cold timeline: newer network history, authoritative empty history and live rows win. The five-agent hot subscription limit is unchanged.
     - **Migration.** Read version 8 once and publish version 9 only after writing its chat values, so an interrupted migration leaves the old cache readable. A corrupt chat is a cache miss, not a lost host directory. No protocol, daemon or dependency change.
     - **Key files:** `packages/app/src/runtime/replica-cache/{index.ts,index.test.ts,storage.web.ts}`, `packages/app/src/stores/session-store.ts` (`restoreCachedTimeline`).

118. **Drafts, queued text and element screenshots survive sends; a missing image is named** — the 2026-11-16 audit after the 2026-11-15 incident (three sends failed with `element-div.png` ENOENT) and a review of the composer send state. Nothing typed, queued or captured is silently lost.
     - **Element screenshots.** The annotate-element PNG gets its attachment id first and is retained for attachment garbage collection before it is written, then held while the note editor is open. Released on cancel, a new selection, unmount, a capture that finishes after its editor closed, and on submit once the workspace attachment store holds it. Before, any draft save during note typing ran a collection that could delete it. A failed capture (no bridge, zero-size element, capture error, over the image budget) shows a red line in the note card; submit still adds the note without an image.
     - **Missing image at send.** Images are encoded one by one; a missing managed file fails with "The image '<name>' is no longer on this device… Remove it and attach it again." (ENOENT, NotFoundError or the stores' missing-file messages anywhere in the cause chain). The attachment is not dropped.
     - **Older hosts.** On a host without `imageUploads` (before delta 46), inline images that would overflow the 32 MiB relay frame after encryption and base64 fail before sending and say to update the host (`COMPAT(imageUploads)`).
     - **Queue and outbox.** An unresolved queue head no longer takes the per-agent drain lock, so the queue drains again once the user resolves it (before: stuck until restart). Outbox replay holds later commands for an agent while an earlier one is in flight, delivery-unknown or still dispatching.
     - **Draft safety.** Text and attachments added while a send is in flight survive both outcomes: success marks the draft sent only when it is empty; failure restores the old message only into an empty draft, otherwise keeps it in a "Not sent" row above the input (put back, discard; its image files retained; in-session only, by decision). Queue clears only after the durable write, removes only what was queued, shows a failed write, and ignores a second press while the write runs. A failed client slash command puts its text back unless the user typed. The send error clears on the user's next edit, not on the automatic restore.
     - **Also.** No `agent.timeline.list_prompts` request for a draft tab's `draft_msg_…` id (the daemon logged "Agent not found" at error level). Send waits for the image picker to finish (delta 119); paste failures show their reason; an animated GIF sent as a still shows a notice.
     - **Key files:** `packages/app/src/desktop/browser/pane/{annotation-capture.ts,index.electron.tsx}`, `packages/app/src/composer/{submit.ts,draft-snapshot.ts,send-error.ts,client-slash-command.ts,index.tsx,actions.ts}`, `packages/app/src/runtime/host-runtime.ts`, `packages/app/src/agent-stream/view.tsx`.
     - **Not verified on a device:** the note-card failure line and the "Not sent" row in the packaged Mac app; typing during a send and the picker send block on the Fold (Android IME). Attachment collection across two desktop windows (each renderer keeps its own retention) is out of scope.
119. **Images are checked and converted when attached; lost uploads fail at once; host uploads are cleaned up** — the 2026-11-16 Android image-send audit: formats accepted then failing at send, unguarded paste decode, an oversized photo dropped by an early send, 60 s silent upload failures, silent stale expiry, `$PASEO_HOME/uploads` growing forever, PNG transparency and GIF animation lost.
     - **One gate at attach time.** Persisting an image reads its pixel size from the stored file's header (PNG, JPEG, GIF, WebP, BMP, TIFF, HEIC/HEIF/AVIF `ispe`) before anything decodes it, so a pasted photo gets the same 52M-pixel check as a gallery photo. HEIC, HEIF, AVIF, BMP and TIFF become JPEG there (Android: ImageManipulator; web and desktop: createImageBitmap and canvas, which decode BMP and AVIF only). A format the device cannot decode is refused when attached, with the reason; no attached image fails later at send. The native picker and paste intake label files by content and no longer decode; GIF and WebP stay as picked (before: PNG, losing animation).
     - **Over 8 MiB on Android.** PNG first so transparency survives, JPEG only when still over. An animated GIF over the limit goes out as its first frame and the composer says so.
     - **Picker.** `useImageAttachmentPicker` exposes `isProcessingSelection` and `withSelectionPending`; send is blocked while a selection is still read or persisted.
     - **Uploads.** Upload frames throw even with `suppressSendErrors`, so a lost frame fails the upload at once and drops its waiter (before: the 60 s RPC timeout); the delta 45 wait for a connection at upload start is unchanged. A transfer expired after 10 minutes without data answers its next frame with an error (before: silence). Image uploads are removed once read into the message; "Upload file" uploads a message references get an `.admitted` marker and are kept; unmarked uploads older than 7 days are swept at daemon start and every 6 hours. The first sweep on a home marks every existing upload kept (`uploads/.sweep-baseline`), so uploads from before this change are never removed. The receipt-hash retry path is unchanged: every dispatch uploads again.
     - Refusal and notice texts are i18n keys under `attachments.*`.
     - **Key files:** `packages/app/src/attachments/{service,image-budget,image-send-encoder*,image-send-encoder-prepare,image-send-encoder-formats}.ts`, `packages/app/src/hooks/{picked-image-normalizer,image-attachment-picker.native,use-image-attachment-picker}.ts`, `packages/client/src/daemon-client.ts` (`uploadFile`, `sendUploadFrame`), `packages/server/src/server/file-upload/{index,image-uploads}.ts`, `session.ts` (consume and mark), `bootstrap.ts` (sweeper).
     - **Not verified on a device:** HEIC, AVIF, BMP and TIFF decode by ImageManipulator on the Fold 7; partial base64 reads of picker and paste URIs (`content://` and `file://`); PNG-first sizes; Electron's createImageBitmap for AVIF; a real lost frame over the relay.
120. **Assistant images keep the picture they were written with; failed images retry** — the 2026-11-16 audit: an agent overwriting the same screenshot path changed what older messages showed, deleted files left blanks, images vanished offline after an app restart, and a failure was final until a remount.
     - **Snapshot at emission.** The daemon copies every local image an assistant message shows (`![alt](path)`, outside code) when the item is recorded into `$PASEO_HOME/assistant-images/blobs/<sha256>.<ext>`, and rewrites the source before the item is stored and sent. An old message shows the original bytes after the file is overwritten or deleted, after app and daemon restarts, and after history is rebuilt from the provider (resolved through `agents/<agentId>.json`: one entry wins; several pick the nearest emission time, else emission order). No wire change: clients read the blob through the existing file read RPC.
     - **Limits.** Only paths the file reader already allows (agent cwd, home, temp; realpath checked), only its image types (png, jpg, jpeg, gif, webp, svg), at most 16 MiB per image (above: live path as before). Messages from before this change keep the live path, except provider byte images, which are snapshotted on replay. The stream coalescer holds back an unfinished `![...](...` on a timed flush (at most 2,048 characters and 1 s; forced flushes release it).
     - **Retention.** Deleting an agent deletes its snapshots unless another agent references the same bytes; archive keeps them; daemon start sweeps unreferenced blobs.
     - **App.** A snapshot is keyed by host and hash; a durable copy (native cache directory or IndexedDB, index in AsyncStorage, at most 500 entries and 200 MiB, least recently used evicted) shows it after a restart without the host. A failed image placeholder retries on tap, and a host reconnect retries failed images on screen.
     - **Key files:** `packages/server/src/server/assistant-image-snapshots/`, `packages/server/src/server/agent/{agent-manager.ts,agent-stream-coalescer.ts}`, `bootstrap.ts`, `file-explorer/service.ts`, `packages/app/src/assistant-image/`, `packages/app/src/components/message.tsx`.
     - **Not verified on a device:** on the Fold 7 and the packaged Mac app, offline display after restart, the retry tap, reconnect retry, IndexedDB persistence in Electron, and the cache directory under Android storage pressure.
121. **`⌘U upload`: a key for the attach menu, and the word `upload`** — the owner's ask on 2026-11-16: the hint line showed a key for newline, focus, commands, files and dictate, but `attach` had none.
     - **Shortcut.** `Cmd+U` on macOS, `Ctrl+U` elsewhere (unbound before), with the dictation toggle's guards (not while the command center is open or the terminal is focused). It opens the same attach menu a press on the word opens (the menu root is now controlled from the composer input); it opens nothing while the word is hidden, disabled, or the host is disconnected, but the key is still consumed in the composer scope, like the dictation key. Listed in the shortcuts help as "Open the upload menu" (`settings.shortcuts.help.openAttachMenu`, nine locales) and rebindable like the others.
     - **Word.** The hint-line word `attach` reads `upload` on every platform, with the bound key in front on desktop (`⌘U upload`) and the word alone on phones. English in every locale (delta 89). The accessibility label, tooltip, menu items and test ids are unchanged.
     - **Key files:** `packages/app/src/keyboard/{actions,keyboard-shortcuts,route-shortcut,keyboard-action-dispatcher}.ts`, `packages/app/src/composer/{index.tsx,hint-line.tsx}`, `packages/app/src/composer/input/{input.tsx,state.ts}`.
122. **Cmd/Ctrl+Shift+M flips between the two primary models again** — the owner's ask on 2026-11-16: since Fable 5.2 was put first in the roster on 2026-11-10, the key flipped Fable 5.2 and Fable 5.1 (it took the top two rows of the model list) instead of Fable 5.2 and Opus 5.5.
     - **Pair.** The first row of the model list and its provider's default model (`isDefault`, from the provider's selection policy), so no model id is written into the app. When the default is the first row or none is marked, the second row is the partner (the old behaviour); from any other model the key goes to the first row. Key and help label unchanged.
     - **Effort.** The key uses the selector's own handler, so the target runs at its own default effort (Fable medium, Opus high today), on a running agent (`preferenceMode: "defaults"` sets the model's default thinking option) and on a draft (the form resolves an empty choice to the model's default). No change was needed there.
     - **Key files:** `packages/app/src/composer/agent-controls/{model-toggle.ts,index.tsx}`.
123. **New tabs register without waiting for their first page; navigate answers at its own commit** — the lead's report on 2026-11-16 (agent 980f213a, daemon 0.5.128): 7 of 10 `browser_new_tab` calls failed with "Timed out waiting for browser tab … to register", and none of the failed ids appeared in `main.log`; on Google Search Console every `browser_navigate` answered only "has been loading 45s/120s/209s … not finished loading", and a fresh tab listed `url: ""`, `title: ""` for over a minute. Reproduced in the capture harness group `tab-reliability` (Electron 44.10.2) before the change.
     - **Registration.** `getWebContentsId()` throws inside the webview's `did-attach` handler and its microtask and works one task later (`setTimeout 0`). Until now the renderer then waited for the guest's first `dom-ready`, which comes only after the first document commits and parses: a tab whose first page is slow (Search Console, a sign-in redirect) never registered within the 5 s and was rolled back, silently. Whether the identity was ready at `did-attach` depended on timing (it was when the host renderer was busy), so the failure looked random. The identity is now read again one task after `did-attach` and on a short backoff (16 ms to 2 s) as well as at `dom-ready`.
     - **Acknowledgement, not polling.** Each tab's registration has a stage (`waiting-for-attach`, `waiting-for-identity`, `registering`, `registered`, `identity-unavailable`, `rejected`, `removed`). `browser_new_tab` waits for that tab's own answer from main (the `register-attached` IPC resolving) instead of polling `list_tabs` every 100 ms, then checks `list_tabs` once. A failure names the stage ("the app's main process rejected the tab's registration (… guest destroyed, 12ms)"); main's rejection carries its reason (`attachedBrowserRegistrationRejection`). The 5 s deadline is unchanged. A tab removed while it opens settles its waiters as `removed`, and a registration answer that arrives later is dropped, so a rolled-back tab cannot come back. Re-materializing a parked tab for a command waits on the same answer.
     - **Navigate.** `loadURL` settles on `did-finish-load`, so a page holding one request open never answered (its document committed in 3 ms), and leaving such a page made `loadURL` reject with the old page's `ERR_ABORTED` although the new page committed 1 ms later (reported as "failed: (-3) loading '<old url>'"). `browser_navigate` now follows its own navigation (`requested-navigation.ts`): the first main-frame cross-document start after `loadURL`, its commit, and that document's `dom-ready`, or the finished load if that comes first. An abort of another load never ends it, a commit before its start is never taken for it, a non-abort error after its commit stays a failure, a navigation that replaced it before its commit is reported as before (success at the page the tab holds), and a download stays an `ERR_ABORTED` failure. The result keeps its HTTP status; the broker's 15 s and the "still loading" message are unchanged and now mean the main document itself is not arriving. Back, forward and reload already answered at their commit.
     - **Pending first page.** The renderer sends the URL a tab was opened with in its registration; until the first commit `list_tabs` reports it instead of `""` (`noteRequestedTabUrl`).
     - **Stage log.** Renderer lines `[browser-tab] new_tab received / layout tab created / webview inserted / waiting-for-identity / registering / registered / rejected / list_tabs seen / new_tab failed / rolled back / ok`, each with the browser id and elapsed ms, reach `main.log` through the app renderer's console forwarder; main logs `[browser-webview] registration rejected` with its reason and `[browser-nav] loadURL / did-start-navigation / commit / dom-ready / did-fail-load (code) / did-stop-loading / load-rejected-ignored / superseded / outcome` with browser id, request id and ms. URLs are logged as origin and path.
     - **Not reproduced:** `window.location.assign` that left the old Search Console page in place for 30 s (in the harness it commits in 53 ms), and tab lifecycle throttling or a second browser host as a cause; the stage lines are there for the next occurrence. A navigation a site's own service worker never answers still waits until the broker's 15 s (the harness shows the next navigate replaces it at once).
     - **Key files:** `packages/app/src/desktop/browser/{resident-webviews.ts,tab-stage-log.ts,automation/handler.ts}`, `packages/app/src/desktop/host.ts`, `packages/desktop/src/features/browser-automation/{requested-navigation,stage-log,load-tracker,service,ipc}.ts`, `packages/desktop/src/features/browser-webviews/index.ts`, `packages/desktop/src/main.ts`, `packages/desktop/src/preload.ts`; capture harness group `tab-reliability`.
124. **React Native's window size follows a fold** — the owner's reports on 2026-10-26 ("플러스 버튼이 없는 버전"), 2026-11-09 and 2026-11-17 ("점 3개 메뉴 없는 버전의 사이드바", always on the folded Fold 7). Delta 66 fixed another cause of the missing + and delta 86 found the row rule correct and did not reproduce it.
     - **Cause (read in the installed sources).** React Native 0.81.5 re-reads the Android display metrics only when the rotation changes (`ReactRootView.checkForDeviceOrientationChanges`); `ReactHostImpl.onConfigurationChanged` does it only behind `enableFontScaleChangesUpdatingLayout`, which is off, and facebook/react-native#53467 (issues #52952, #47080) was closed unmerged. The app is portrait-locked, so a fold never changes `Dimensions` or `useWindowDimensions`: a process started unfolded keeps 875 dp on the 480 dp cover screen. Unistyles reads the Activity's current window bounds on `ACTION_CONFIGURATION_CHANGED`, so `useIsCompactFormFactor()` is right while every width from React Native is stale. `MobilePanelOverlay` sizes the panel with that width: an 875 dp left panel on a 480 dp screen clips its right edge (row kebabs, project + buttons, the close X, the footer's settings word). A process started folded is correct, which is why the 2026-11-09 check on the cover screen passed.
     - **Fix.** `installWindowDimensionsSync()` (native only, called once from the root layout) compares `Dimensions.get("window")` with `UnistylesRuntime.screen` at start, on every Unistyles change, on resume and after every `Dimensions` change, and when the widths differ by more than 1 dp calls `Dimensions.set` with the real size, which notifies every `useWindowDimensions` subscriber (28 call sites read the window). A height-only difference is left alone. Each correction logs `[window-dimensions-sync] <reason>: react-native WxH -> WxH`, which `phone_logs` returns.
     - **Not changed:** no React Native patch, no change to the panel model (`docs/mobile-panels.md`), web and Electron (`index.ts` is a no-op).
     - **Key files:** `packages/app/src/runtime/window-dimensions-sync/{correction.ts,correction.test.ts,index.native.ts,index.ts}`, the call in `packages/app/src/app/_layout.tsx`.
125. **A bounded heartbeat outlives the archive of its session and reopens it** — the 2026-11-17 audit: archiving a session marked every heartbeat of that session `completed` at that moment, without running it and without telling anyone. 33 heartbeats were lost this way (29 since 2026-11-11; 14 of the 15 due more than a day ahead), among them an approved production cutover. The owner's decision the same day: a heartbeat continues the work of its session, so it runs in that same session; he archives only to keep the sidebar short. (A first version that converted the heartbeat into a new-session schedule was replaced before release.)
     - **Rule (`decideArchivedAgentHeartbeat`).** When an agent is archived, its pending heartbeats (`target.type: "agent"`, not completed) stay active and unchanged if the agent has no `paseo.parent-agent-id` label and the heartbeat is bounded (`maxRuns` or `expiresAt` set, not yet reached). Otherwise they complete as before: a deleted agent, a sub-agent's heartbeat, an unbounded loop (it would reopen the session forever).
     - **Fire.** A kept heartbeat that fires on an archived agent unarchives it with `unarchiveAgentState`, the primitive a prompt to an archived agent uses (`sendPromptToAgent`), then follows the ordinary heartbeat path: load, in-flight check, the prompt wrapped as a system notification. The session reappears and stays unarchived. A failed unarchive or load is an ordinary failed run with its reason, retried at the next slot; the heartbeat does not disappear. It unarchives the agent only: an agent whose workspace was archived with it gets its workspace back only through the workspace's own restore, the same as a typed prompt.
     - **Three places.** The archive callback (`releaseForArchivedAgent`, formerly `completeForAgent`), the fire path, and the startup sweep use the same rule; each decision runs inside one serialized store update per schedule, so a repeated archive or a restart changes nothing. Schedules already `completed` stay completed; the 33 lost ones were handled by hand.
     - **Tool text.** `create_heartbeat` says a bounded heartbeat still runs after archive by reopening this session and an unbounded one stops; `create_schedule` says the new agent has no memory of this conversation. `paseo heartbeat create --help` says the same in one line. No wire change.
     - **Key files:** `packages/server/src/server/schedule/service.ts`, `service.test.ts` (describe "heartbeats of an archived session (delta 125)"), `bootstrap.ts`, `agent/tools/paseo-tools.ts`, `packages/cli/src/commands/heartbeat/index.ts`.
     - **Not changed:** deleting an agent completes its heartbeats; new-agent schedules; the app UI.
126. **A daemon that is alive but does not answer is woken or replaced; a taken port backs off** — the 2026-11-17 incident: the Mac ran out of swap and the kernel suspended the daemon worker (10:39:51), the app (10:40:41) and the supervisor (10:41:27), and resumed only the app. The app started at 10:44:31 trusted the PID file ("Another Paseo daemon is already running"), and from 10:46:50 a new supervisor restarted its worker 161 times in 3 minutes on `listen EADDRINUSE 127.0.0.1:6767`. Every session was unreachable for about 10 minutes until a manual restart.
     - **The kernel's suspension.** `memorystatus` suspends with `task_suspend()` (a Mach task hold, `proc_dopcontrol` `P_PCSUSP`), not SIGSTOP: `ps` keeps showing `S`, the listen socket still completes TCP handshakes, and nothing lifts the hold when memory recovers. XNU `bsd/kern/kern_sig.c` calls `task_resume_internal()` on every SIGCONT, so SIGCONT releases both a SIGSTOP and this hold, without privilege for our own processes, and does nothing to a process that is not held. SIGKILL also unsuspends. The tests stand in for it with `kill -STOP`; the kernel case itself is not reproduced (it must not be, on this Mac).
     - **Recovery (`daemon-recovery.ts`, server package).** Given a daemon pid, it signals only processes whose command is `Paseo Supervisor` / `Paseo Daemon` (or the supervisor/worker scripts), never the caller: SIGCONT to the supervisor and worker, `GET /api/health` until 12 s pass, then SIGTERM, 6 s later SIGKILL of the whole tree. The bound: the worst event-loop stall in the daemon logs since 2026-09-27 is 5.05 s (12,290 runtime-metric samples) and worker start-up at most 1.6 s (69 starts); `/api/health` is answered on the event loop. Each step is logged once.
     - **Start-up.** The desktop no longer trusts a live PID whose API does not answer (`daemon status` reports `unresponsive`, desktop status `errored`): it runs the recovery on the pid-lock pid, then continues as before (a woken daemon is used; a replaced one is started fresh; a pid that is not a Paseo process falls back to the stale-lock reclaim).
     - **While running.** The daemon client already marks a connection dead after two missed 15 s pings. The app (Electron only) watches the managed host: 5 s after it leaves `online` (`connecting`, `offline`, `error`; not `idle`) it calls the new desktop command `recover_desktop_daemon`, at most once a minute. That command acts only on a live but unresponsive daemon, so it never races a stopped daemon an activation or `paseo daemon restart` is bringing back, and does nothing while built-in daemon management is off.
     - **Supervisor backoff.** A worker that crashes before it has run 60 s is restarted after 1, 2, 5, 10, then 30 s (5 restarts in the first minute of a loop, then 2 a minute); an IPC restart is still immediate. The worker reports `paseo:listen-in-use` with its listen address when `listen` fails with EADDRINUSE; from the third such worker in a row the supervisor looks up the port holder (`lsof`) and logs its pid and command. An old Paseo daemon there gets the same recovery (a woken one that lost the PID lock shuts itself down within 30 s); any other process is only named, never signalled.
     - **What a replacement loses.** `restart-recovery.json` is written on every change (300 ms debounce), not at shutdown, so a killed daemon leaves the journal as of its freeze and the next start prompts the affected agents and re-arms child watchers as after any restart. Lost: running turns and the commands of `wait_for` waits (the Pi processes die with the tree), as with a crash. A daemon that SIGCONT brings back loses nothing.
     - **Key files:** `packages/server/src/server/daemon-recovery{,.test}.ts`, `packages/server/scripts/supervisor{.ts,.port-in-use.test.ts}`, `packages/server/src/server/daemon-worker.ts`, `packages/desktop/src/daemon/daemon-manager{,.test}.ts`, `packages/app/src/desktop/daemon/daemon-liveness-recovery{,.test}.ts`, `packages/app/src/runtime/daemon-start-service.ts`, `packages/app/src/app/_layout.tsx`, `packages/cli/tests/39-daemon-frozen-recovery.test.ts` (a real supervised daemon).
     - **Not changed:** how agents run, idle unload, tab discard, memory limits; no prompt or dialog. The UI is unchanged.
127. **The pane shows the dialog that blocks the page, whichever of the tab or its popups holds it; the popup X proves its close** — the owner's report on 2026-11-17: page dialogs showed inside the tab, but "pressing X does not close the popup", and `main.log` had no line about dialogs to tell which X.
     - **Why.** Delta 93 showed only the dialog of the side on screen. A popup and its same-site opener share one script thread (measured on Electron 44.10.2: `executeJavaScript` timed out at 2 s both ways while either held a dialog), so an opener's confirm with its popup on screen, or an unselected popup's alert with the tab on screen, froze the visible page with no card and, for a person's dialog, no deadline. A card whose answer main no longer took kept its useless buttons. The popup X sent `contents.close()` and reported success without waiting; nothing proved the popup went.
     - **One card for the tab.** Each dialog event carries `rootBrowserId` for a popup (the tab it belongs to), and the store keeps it per entry; the pane shows one card: the side on screen first, then the tab, then popups in strip order, then the oldest. A card for the side not on screen says so in one line (`팝업 창의 메시지` / `원래 탭의 메시지`) and answers that side. A popup's native view steps aside for any card. The tab's needs-input mark lights for a popup's dialog too.
     - **Undeliverable answers and stale cards.** An answer main does not take (false or a rejected call) removes the card and puts `이미 닫힌 메시지입니다` in the pane's error row for 5 s. Main remembers where each card was sent and sends its hide there, so a popup that unregisters before its controller closes the dialog (the destroy path) leaves no card behind. A failed `watchPageDialogs` call is tried again at the next pane mount.
     - **Verified popup close.** The X and an agent's `browser_close_tab` on a popup dismiss the popup's held dialog (as a navigation does), close it, and wait for `destroyed` up to 1.5 s; then `close({ waitForBeforeUnload: false })` and another 1.5 s; a popup still alive answers false (`팝업을 닫을 수 없습니다`) and its expected-close mark is cleared, so a later close of its own is still reported to the agent. Measured: `close()` destroys a popup within about 50 ms even while it holds a dialog or is frozen.
     - **A person's navigation dismisses first.** Chromium does not start a navigation while the page waits on a dialog (`loadURL` did not finish, `reload` stayed loading). The pane's reload, back, forward, and address bar on the tab, and the same toolbar actions on a popup (`popup-target-action` in main), dismiss the held dialog first, as an agent's navigation does; it is reported to an agent only when the agent was waiting on it. Stop is not a navigation and is unchanged.
     - **Trail in `main.log`.** `[browser-dialogs] opened {contentsId, browserId, type, holder, host, shown, message}` (the first 80 characters), `[browser-dialogs] answered {by: agent|person|policy|timeout|page_left, accept, heldMs}`, `[browser-dialogs] answer-missed {reason: no_tab|no_dialog}`, `[browser-popup] close requested {browserId, by}` and `close result {destroyedMs | failed}`. No prompt answer is logged.
     - **Key files:** `packages/desktop/src/features/browser-automation/{page-dialogs,page-dialog-hook,ipc}.ts`, `packages/desktop/src/features/browser-webviews/popup-targets.ts`, `packages/desktop/src/main.ts`, `packages/desktop/src/preload.ts`, `packages/app/src/desktop/browser/{page-dialogs.ts,panel.tsx}`, `packages/app/src/desktop/browser/pane/{index,page-dialog-card}.electron.tsx`, `packages/app/src/desktop/browser/automation/handler.ts`; tests next to each, capture harness group `dialogs`.
     - **Not changed:** the alert, confirm, and prompt policy, the 60 s agent deadline, what an agent sees in tool results, the phone. The card has no X: a dialog is answered OK or Cancel.

128. **An open chat is current again within seconds of returning to the app** — the owner's report on 2026-11-18 (Fold 7, 0.5.130, relay): after the delta 86 optimizations an open chat sometimes showed an old state until the app was killed or the chat reopened. The daemon log (2026-11-09..18) had 140 of 1,182 phone sockets ended by the daemon as dead (1006 after an expired lease), sockets the phone never closed. Not reproduced on the device (no adb that day); the three causes below are proven in code and logs. Correction (delta 140, 2026-11-21): they were not the owner's symptom. With adb, every return that day reconnected within about 1 s and took the suspend/resume path; the starved timer and late dead-socket detection did not occur. The fixes stand for the cases they cover.
     - **Starved grace timer.** Delta 86's timer is a main-looper `postDelayed`, which counts `uptimeMillis` (stops in deep sleep) and does not run while the process is frozen, so the suspend often never fired and nothing checked the socket on return. The controller now records the wall clock when the app leaves. Back after at least the grace with no suspend fired and no hold: every host connection is cycled once (`cycleConnections`: suspend then resume on the same client, the normal online recovery, no memory release). A queued timer event that lands after the return is ignored by generation, in either order: one disconnect, one reconnect, never a suspend left standing while visible. A hold (dictation, voice) still never cuts the connection.
     - **Foreground liveness (upstream #8651 `412550c36` and #9086 `f539ccf1c`, hand-ported).** Every other return to visible on native runs a fresh liveness cycle (`ensureConnected({ verify: true })`): two 5 s windows, any validated inbound frame proves the socket, otherwise teardown and an immediate reconnect; a heartbeat probe that straddled the suspension and misses from before it do not count; a window whose timer fired late on the wall clock spanned another suspension and is discarded; latency measurements wait for the next pong with their own deadline. Not a cherry-pick: the fork has neither upstream's `verify` path (#4863, not adopted) nor the chunked transport (#8302), so "chunk progress" is any validated frame here and upstream's tests were ported on that rule. Two guards their tests need came along: frames from a replaced transport are ignored, and a connect attempt clears an armed backoff retry (it used to replace the connection it had just opened). Nothing runs while suspended; web and Electron are unchanged (`background-suspend/index.ts` stays a no-op).
     - **Timeline subscription follows the transport.** The viewed-timeline sync was told about connectivity by a React effect on a boolean; a drop and reconnect committed without a `false` in between kept the old socket's acknowledged membership, and the daemon forwards no `agent_stream` to a socket that never subscribed. The session context now subscribes to the host runtime directly and passes the connection epoch; a new epoch while connected resets the sync as a disconnect followed by a connect. Delta 47 fixed only the replaced-client variant.
     - **Overflow fallback.** A catch-up that falls back to the latest tail is a running tail while it waits, so a gap reported meanwhile parks behind it; when the tail returns it re-checks ownership (a reconnect during it owns the state) and drains the parked request like an ordinary completion.
     - **Key files:** `packages/app/src/runtime/background-suspend/{controller,index.native}.ts`, `packages/app/src/runtime/host-runtime.ts` (`cycleConnections`, `verifyConnections`), `packages/client/src/daemon-client.ts`, `packages/app/src/timeline/viewed-timeline-sync.ts`, `packages/app/src/contexts/session-context.tsx`; tests next to each.
     - **Not changed:** the 30 s grace, the five-chat hot set, the 20-chat disk cache, the 10 s / 15 s heartbeat cadence, the daemon lease, the protocol, any visible UI. Known limit kept from upstream: a single frame that takes longer than both foreground windows to arrive is torn down.
129. **Browser tools take the argument names agents send for the same thing; the rest of the refusals say what to do** — the 2026-11-18 worker tool-error audit (Pi sessions 2026-11-04..18): 27,864 browser tool calls, 467 refused for argument names, each a wasted model turn. Top names: `browser_find` `text` 123, `browser_evaluate` `expression` 26 and `script` 23, `browser_screenshot` `path` 43, `browser_wait` `timeout` 23, `browser_click` without `ref` 52.
     - **Where the refusal happened.** All 467 were `mcp`/`mcp__paseo` proxy calls, refused by pi-mcp-adapter's own Ajv check against the advertised schema before the daemon saw them; the daemon's hints (`path → savePath`, …) never reached an agent. pi-local's adapter patch (same day, separate change) forwards such a failure for the paseo server to the daemon, which is the single place that knows browser parameter names. On the daemon, McpServer validates with the same strict schema object it advertises, so renaming cannot live in the schema.
     - **Renaming before validation.** A tool config may carry `normalizeInput`; the tool catalog applies it before parsing, and `AgentMcpServer` (a McpServer subclass) wraps the transport's receiver after `connect` so `tools/call` arguments are normalized before the SDK validates them. Browser aliases, renamed only when the real parameter is absent: `browser_find` text/query → name; `browser_evaluate` fn → function, expression/script/code → function; `browser_wait` timeout/time/timeMs → timeoutMs, function/condition → script. A script-like value's form is decided by compiling it (Node `vm.Script`, never run): an expression or a function source (trailing semicolons dropped) becomes for evaluate `async (...args) => { const value = (<source>); return typeof value === "function" ? value(...args) : value; }` and stays as it is for wait (the wait page script calls a function and awaits the result); statements such as `return …` become `async (...args) => { <source> }` for evaluate and `async () => { <source> }` for wait (two expression statements are a body without `return`, so the result is undefined); a value that compiles as neither keeps the alias, and the strict refusal names the real parameter (0.5.137, after review of 0.5.136, which wrapped statements as an expression and failed them in the page); `browser_logs` and `browser_network` limit → maxEntries; `browser_screenshot` path/filename → savePath; `browser_snapshot` interactiveOnly → interactive. An alias equal to the real value is dropped; one that disagrees stays and is refused as before. Results do not mention the rename (they carry no notes of that kind).
     - **Refusals that say what to do.** click/hover/fill/select with selector, text, or x/y, and type with selector or x/y, end with where refs come from and to call browser_find (role, name) first (fill/select `text` → value; there is no coordinate click). wait loadState/waitUntil → load, urlIncludes → url; scroll x/y/direction/amount → deltaX/deltaY; snapshot scope/maxNodes → ref/interactive; find text/query → name when both are sent. A missing ref, evaluate function, or network action says what to pass (the actions listed). Every other unknown property is refused exactly as before.
     - **Key files:** `packages/server/src/server/browser-tools/tools.ts` (`BROWSER_PARAMETER_ALIASES`, `BROWSER_TOOL_PARAMETER_GUIDES`, `normalizeBrowserToolInput`), `packages/server/src/server/agent/mcp-server.ts`, `agent/tools/{types,paseo-tools}.ts`; tests in `browser-tools/tools.test.ts` (describe "argument aliases and refusal guidance (delta 129)") and `agent/mcp-server.test.ts` (through a real MCP client), and `packages/desktop/src/features/browser-automation/service.test.ts` ("wait script accepts an expression, a function source, or an async function body", the real wait page script run in a VM).
     - **Not changed:** what tools/list returns (byte-identical for all 29 browser tools, checked before and after), tool results, targeting by `selector` (refs stay the contract, 2026-11-14).

130. **Browser tabs paint their own page background** — the owner's report on 2026-11-18: some pages showed black patches with unreadable text, neither dark nor light. An Electron `<webview>` guest is transparent by default (`transparent` web preference, Electron 30+): the page's text follows its colour scheme, but a canvas the page leaves to the browser is not painted, so the pane's `surface0` showed through (dark text on aubergine for a light page, the app colour instead of `#121212` for a `color-scheme: light dark` page). `capturePage` of the guest returns those pixels as white, so an agent's screenshot of a dark-scheme text document was white on white.
     - **Fix.** `will-attach-webview` in `packages/desktop/src/main.ts` sets `webPreferences.transparent = false`. Measured on Electron 44.10.2 with a `#300A24` host and three pages (no background, meta `light dark`, dark-only text colour): transparent reproduces the report; opaque matches Chrome (white canvas, `#121212` canvas).
     - **Measured as no fix:** `setBackgroundColor("#ffffff")` on the guest in `did-attach-webview`; `nativeTheme.themeSource = "light"` (text turns black, canvas stays transparent).
     - **Not changed:** pages still receive the system `prefers-color-scheme` (Electron 44 has no per-webContents scheme; PR #52438 is open). A site that changes only its text colour in dark mode looks wrong here as in Chrome. An empty tab is now white or `#121212` before its page paints, not the pane colour.

131. **A research fan-out reaches its lead as one finish notice** — the 2026-11-19 usage audit: a lead that started N research workers was woken N times, each wake a full request on its large context, and the research-fanout skill already tells it to answer the early ones with a one-line status. 2026-11-15..19: 969 Fable lead turns were started by a worker's finish notice, 302M weighted units, 12.6% of all Fable lead usage. Fan-outs run up to 20 workers.
     - **Scope.** Children of one caller watched with `notifyOnFinish` and created with `archiveOnFinish` (research workers; implementers never set it). No new argument: the research-fanout launch shape is unchanged. A worker's normal finish is held while another such child of the same caller is still pending (running, holding its own waits, or deciding); the held notices go out as one message when the last one finishes. A worker with no pending sibling and nothing held is delivered at once, byte-identical to before (batch of one).
     - **At once, as before:** errored, needs permission, the 20-minute stall notice, `[lead review]` notices, was closed. An errored or closed sibling stops being pending, so it can complete the batch.
     - **Deadline.** `FINISH_BATCH_MAX_HOLD_MS` (10 minutes) after the first notice in the batch was held, everything held goes out even if siblings still run; the next finishes start a new batch.
     - **Message.** One `<paseo-system>` wrapper: a header (`N of your sub-agents created with archiveOnFinish finished. … in finish order.`, plus how many are still working on a deadline delivery), then each worker's ordinary notice body (`Agent <id> (<title>) finished.` and `<agent-response>`, 4,000-character cap each) in finish order. A batch of one with nothing pending is the plain single notice.
     - **Archive at hold, not at delivery (amends delta 103).** A held worker's report is read at finish, written to the restart journal (`heldFinishNotices` in `restart-recovery.json`, flushed before the archive), and then the worker is archived, so the sub-agent list empties as workers finish, as it did when each notice went out at once. Delta 103's rule that the report reaches the caller's custody before the archive still holds; the journal is that custody until delivery. While the daemon shuts down (journal frozen) nothing is held or archived; the watcher entry stays and the next start delivers it as before.
     - **Restart.** Recovery re-arms watchers first, then puts each live caller's held notices back in its batch with their original hold time: they go out at once when no sibling is pending, with the siblings a restart interrupted (their watchers are re-armed and woken), or at the deadline. A failed delivery is retried every 60 s; a caller that is gone drops its held notices (the workers are already archived). The delta 106 sub-agent hold on the caller's own finish lasts until a held notice is delivered.
     - **Live check (needs a built daemon).** From a lead session, `create_agent` three workers with `notifyOnFinish: true, archiveOnFinish: true` and prompts that sleep 20 s, 60 s and 100 s before replying a word; the lead ends its turn. Expected: one wake about 100 s in carrying all three replies in finish order; `daemon.log` has two `finish_batch.held` and one `finish_batch.delivered` (`delivered: 3`); each worker disappears from the sub-agent list when it finishes.
     - **Key files:** `packages/server/src/server/agent/{agent-prompt,restart-recovery,restart-recovery-runner}.ts`; tests in `agent-prompt.test.ts` (describe "one finish notice per research fan-out (delta 131)") and `restart-recovery.test.ts` (describe "held finish notices across a restart (delta 131)").
     - **Not changed:** implementer notices, `wait_for` wakes, heartbeat and schedule notices, the app UI, the tools' arguments and texts, the wire protocol.

132. **A closed page dialog's card leaves the pane** — the owner's report on 2026-11-19: the card stayed after OK, and every further press said "This message was already closed". `main.log` that day: two dialogs answered (one by the person, one by an agent's next command), then four `answer-missed no_dialog` presses on the same tabs.
     - **Cause.** `const { [event.browserId]: _closed, ...rest } = current` in the pane's dialog store. `babel-preset-expo` compiles a rest pattern whose computed key is a member expression and whose binding is unused to `_objectWithoutPropertiesLoose(current, [_temp].map(_toPropertyKey))` and drops the `_temp = event.browserId` assignment, so the shipped bundle removed the key `"undefined"`: nothing. Vitest does not run that transform, so the store's tests passed. With a plain identifier as the key there is no temporary and the output is right.
     - **Fix.** The key is read into a local name first in `packages/app/src/desktop/browser/page-dialogs.ts` and `passkey-choices.ts` (the passkey account card had the same defect) and in `consumePending` of `packages/app/src/stores/workspace-draft-submission-store.ts` (a consumed draft submission stayed pending). Checked by compiling the three files with the app's Babel config in production mode.
     - **Rule.** Do not write `{ [a.b]: _unused, ...rest }` in `packages/app`; name the key first. To find shipped cases: in the exported bundle, `_objectWithoutProperties…(x, [v].map(…))` where `v` is declared and never assigned.
     - **Not changed:** the same miscompile in `@react-navigation/core` `clearOptions` (a removed route's options stay in memory); the Babel preset itself.

133. **The sidebar order is the same on every device** — the owner's request on 2026-11-19: the order of projects in the sidebar could differ between the Mac and the phone. The order (projects, pinned rows, sessions within a project) lived only in each app's local store (`sidebar-project-workspace-order`).
     - **Daemon.** `$PASEO_HOME/sidebar-order.json` holds the whole order as the last client sent it (atomic write; an unreadable file is copied to `.corrupt-<timestamp>` and the daemon starts without an order). `sidebar.order.get.request` returns it (null when none is stored) and subscribes that session to `sidebar.order.update`; `sidebar.order.set.request` stores it and pushes it to every other subscribed session, never to the writer. Advertised as `server_info.features.sidebarOrderSync`. Keys are the app's own sidebar keys; the daemon does not interpret them.
     - **App.** The local store stays the cache the sidebar renders from, so it paints at once offline and before the daemon answers. Per connected host with the feature: after the local store has loaded, the app asks once. The daemon's order replaces the local one; a daemon without one gets the local order, which becomes the shared one; an empty local order is not uploaded. A drag end that changed the order sends the whole order to every attached host (no polling, last write wins); a drag made with no host attached is uploaded at the next connect instead of being replaced. On native, a push that arrives during a drag waits for the drag's end and is dropped when that drag stored its own order (released after 30 s if the end never comes); web lists keep their own copy while dragging and apply pushes at once. Keys the shared order does not know keep the existing append behaviour, locally.
     - **Version mixes.** An app without the feature never sends `get`, so it never receives the push; a daemon without the flag is never asked, and the app keeps its local order as before.
     - **Key files:** `packages/server/src/server/sidebar-order/{sidebar-order-store,sidebar-order-session-channel}.ts`, `packages/app/src/stores/sidebar-order-sync.ts`, `packages/app/src/components/sidebar-order-sync-subscriber.tsx`; tests next to each.
     - **Not changed:** how the sidebar looks or reorders; the collapsed sections and view mode stay per device.
134. **A tab that is awake and not on screen reports window focus** — the lead's measurement on 2026-11-20 (Claude CLI re-login in an agent tab): the Claude OAuth consent page keeps "Authorize" disabled until the page has window focus (an anti-clickjacking gate, enabled 700 ms after focus). In an agent tab `document.hasFocus()` was false forever; overriding it and dispatching `focus` enabled the button within 1.5 s.
     - **Mechanism.** Every plain tab now gets the focus emulation hold that delta 107 gave popups (CDP `Emulation.setFocusEmulationEnabled` on the tab's own debugger session): held while the tab is awake (lifecycle "active", which every command, capture and stream wakes into) and no pane presents it; released when a pane presents it, so a tab the person looks at keeps real focus and blur, and when the tab throttles after 2 idle minutes. Tabs keep calling `setBackgroundThrottling` as before; popups still do not. A tab counts as presented until main learns its presentation at registration, so a tab the person opens is never held on its way onto the screen.
     - **Hold changes for both kinds.** A hold starts from "not emulating" (a new debugger session has no emulation), so a target that never needs the hold is never attached; after a `detach` the hold is sent again only when still wanted, so a discarded tab's ending renderer is not re-attached.
     - **Why not `webContents.focus()`.** It moves real keyboard focus inside the app window, which steals the person's focus from the composer or the tab they are typing in, and does nothing while the app window itself is in the background. Emulation is per page and invisible.
     - **Limit.** A tab a pane presents while the app window is in the background still has no focus (real focus, as asked); an agent flow that needs focus runs in a tab not on screen.
     - **Key files:** `packages/desktop/src/features/browser-webviews/{popup-painting,index}.ts`; tests in `popup-painting.test.ts` ("holds a tab only once main reports it off screen", "sends nothing after a lost session") and `index.test.ts` ("emulates focus for an awake tab off screen, real focus while presented").
135. **The Schedules screen lists scheduled Slack messages, and the owner can cancel, move, or re-word an upcoming one** — the owner's request on 2026-11-20: Slack messages his agents schedule with pi-local `slack_post postAt` should be visible in one place, with what happened to them after their time. On 2026-11-23 he asked to read each message in full (mentions as names, not `<@U…>`) and to cancel one, change its time, or change its text from there, without making Daseo heavier. The record is pi-local's `~/.pi/agent/slack-scheduled.json` (its single source; the contract is pi-local's, not Daseo's: `~/.pi/agent/plans/-Users-ddgk-ws-hym/2026-11-20-verify-fix/slack-scheduled-contract.md`).
     - **Daemon.** `schedule.slack.list.request` (no arguments) returns the list. The daemon runs pi-local's `~/ws/pi-local/scripts/slack-scheduled-reconcile.mjs --json` with its own Node (20 s timeout), which checks past entries against Slack and writes their outcome back; when the script is missing, fails, or prints no list, it reads the record file itself and says so in `warning`. Results are cached for 60 s and concurrent requests share one read. Both paths are fixed under the daemon user's home. A `scheduled` entry whose time has passed is sent as `unverified`. Each entry carries the first non-empty line (80 characters) and, since 2026-11-23, the full `text` (cut at 40,000 characters, the most `slack_post` accepts; `SLACK_SCHEDULED_TEXT_MAX_CHARS` in `@getpaseo/protocol/slack-scheduled-limits` is the one cap the reader, the action check and the app read) and `mentions` (user id → name, only `U…`/`W…` ids that occur in the text, at most 50; pi-local looks the names up once and stores them, and the file fallback reads the stored `mentionNames`); permalinks only when `https://`. Advertised as `server_info.features.slackScheduledList`.
     - **App.** A third filter "Slack" next to Active and Ended, offered only when a host advertises the feature; the filter row shows even when the host has no agent schedules. Upcoming (soonest first), then the last 30 days (newest first); rows reuse the schedule row's card, spacing, `StatusBadge` colours and hover; time in Korea time plus the relative time the schedule rows use. A row press opens the row in place (one at a time) to the whole message in the body font, selectable, drawn by `slackDisplaySegments`: `<@U…>` as `@이름` from `mentions` (an unknown id stays as typed), `<#C…|x>` as `#x`, `<!here>` as `@here`, `<url|label>` as the label, entities decoded, mentions and links in the accent colour, no bold or italics. The closed row's title goes through the same function. A sent row with a permalink has a trailing open-in-Slack icon (hover-revealed on desktop web, always shown on native and compact) and a 슬랙에서 열기 button in the open state. Fetched when the filter opens and every 60 s while it is open; nothing is fetched while the filter is closed. The host filter applies; two hosts that read the same record show each id once.
     - **Slack app links (2026-11-20).** The owner asked that a sent row open the message in the Slack app (always running on the Mac; on the phone when installed) instead of the browser. pi-local stores the workspace `teamId` (from `auth.test`) per sent entry and prints a ready `appLink` (`slack://channel?team=…&id=…&message=<ts>[&thread_ts=<ts>]`); the daemon passes it on as an optional nullable `appLink` only when it has exactly that shape (`isSlackAppLink` in `@getpaseo/protocol/slack-app-link`, mirrored in the desktop opener, which has no protocol dependency). Both openers allow that one `slack:` shape beside http(s) and nothing else. The app tries the app link first and opens the https permalink when there is none, when an older daemon sent none, when the opener rejects it (no Slack app: Electron `shell.openExternal` or `Linking.openURL` rejects), or in a plain browser tab, which cannot tell whether a custom scheme opened. Android's `openInAndroidApp` routing applies only to web links, so a `slack:` link goes straight to `Linking.openURL`.
     - **The owner's buttons (2026-11-23).** An open upcoming row whose host advertises `server_info.features.slackScheduledActions` offers 취소 (after a confirm), 시간 변경 (one Korea-time field `YYYY-MM-DD HH:mm`, quick choices +1시간, 내일 09:00, 다음 영업일 09:00 with weekends skipped, an echo line such as "11/24 (화) 09:00 · 18시간 뒤" rounded like the row's relative time, past and more than 120 days refused in the UI), and 내용 수정 (a multiline editor where a mention shows as `@이름` and goes back to `<@U…>` on save through `toEditableSlackText`/`fromEditableSlackText`; a mention whose name is unknown, shared by two ids in the message, already typed as `@이름`, or that would read back as a longer name stays in code form, so the round trip is exact; new mentions cannot be added there; a text at the 40,000-character cap may have been cut, so 내용 수정 is disabled for it with a hint line). A change comes back under a new id (Slack cannot edit a scheduled message: pi-local deletes it and schedules it again), the old id reads as 바뀜, and the new entry stays open. A failure shows its reason under the row with the editor and input kept. His press in his own app is his approval (his decision that day, reversing the earlier read-only rule); no send-now.
     - **Action RPCs.** `schedule.slack.cancel.request` (`id`) and `schedule.slack.update.request` (`id`, optional `postAt` Unix seconds, optional `text`) answer `ok`, `error` (and `newId` for update). The daemon checks the id (`^Q[A-Z0-9]{6,}$`), a future whole-second time, and 1-40,000 characters of text, runs one action at a time, then runs pi-local's `~/ws/pi-local/scripts/slack-scheduled-act.mjs` with its own Node (request JSON on stdin, never text in argv, 30 s timeout) and drops the 60 s list cache after every action, so the app's refetch shows what happened; a list read that began before the action is not cached. A missing script answers a clear error. Message text is never logged. These are WebSocket requests only: no MCP tool, CLI command, or agent path reaches them, and the act script refuses to run when `PASEO_AGENT_ID`, `PI_CODING_AGENT`, or `CLAUDECODE` is set, so the daemon removes those three from its environment (a dev daemon started from an agent shell would pass them on). Daseo still holds no Slack token and makes no Slack call; the Slack calls and reconciliation belong to pi-local.
     - **Key files:** `packages/protocol/src/slack-scheduled-limits.ts`, `packages/server/src/server/slack-scheduled/{slack-scheduled-reader,slack-scheduled-actions,slack-scheduled-session}.ts`, `packages/app/src/schedules/{slack-scheduled,slack-message-text,slack-post-time}.ts`, `packages/app/src/hooks/use-slack-scheduled.ts`, `packages/app/src/components/schedules/{slack-scheduled-list,slack-scheduled-detail}.tsx`, `packages/app/src/screens/schedules-screen.tsx`; tests next to each.
     - **Version drift.** A new app against an older daemon gets no `text` and shows `firstLine` in the open row (`slackEntryText`, tagged COMPAT), and no action buttons because the host does not advertise `slackScheduledActions`. An older app against a new daemon ignores `text`, `mentions`, and the flag, and never sends the new requests.
     - **Upstream merges.** Keep the schedule.slack.list, cancel, and update schemas, both feature flags and the ledger entries; `status` and `as` stay open strings on the wire.

136. **Pi messages hidden with `display: false` stay hidden** — the owner's report on 2026-11-20: steering text meant only for the model showed on screen. pi-local's reply-language guard sends a `display: false` custom message asking the model to restate an English turn-ending answer in Korean; Pi hides it, but Daseo mapped every custom message to an assistant commentary row. Timelines since 2026-11-05: 104 such rows, and 19 sub-agent finish notices carried the text inside `<agent-response>` (the last-assistant-run reader joined it to the replies around it).
     - **Fix.** A custom message with `display === false` produces no timeline item, live (`message_end` in `providers/pi/agent.ts`) and on history replay (`mapCustomMessage` in `providers/pi/history-mapper.ts`). The model still receives it; only the display changes.
     - **Key files:** tests "does not show custom messages Pi hides with display false" in `agent.test.ts` and "does not replay custom messages Pi hides with display false" in `history-mapper.test.ts`.
     - **Not changed:** custom messages without `display: false` (extension command output, fetch notices) still show as commentary; rows already stored in old timelines stay until that session is replayed from its Pi transcript.

137. **An archived workspace's browser tabs give their memory back at once** — the owner's
     approval on 2026-11-20 ("브라우저 탭은 다 닫혀도됨"): he archives a workspace as soon as its work
     is done, yet its tabs kept their renderers, because a tab he had looked at is never auto-closed
     (delta 98) and a typed-into tab, agent-filled forms included, is never discarded (delta 43).
     Archived workspaces held 394 MB at 10:00 and 298 MB at 16:40 that day (`browser_tab_report`).


    - **Trigger.** The app's workspace directory replica reports each workspace the daemon
      removes with a `remove` update (an archive from this Mac, the phone, or any other client),
      once, whether the update arrives live or carried into a snapshot commit. A snapshot that
      merely no longer lists a workspace reports nothing: it can be partial or reconciled
      differently (paging, a legacy fetch, a store hydrated from a checkpoint), and discarding a
      live workspace's typed input cannot be undone; an archive missed during a disconnect leaves
      its tabs to the 3-hour idle discard (delta 97). This Mac's own archive button
      hides the workspace before the daemon answers; it is reported when the daemon's `remove`
      arrives, so an archive that fails and is restored discards nothing. An unarchive arrives as
      an upsert and reports nothing. In the Electron app the report goes to main
      (`paseo:browser:discard-archived-workspace-tabs`); elsewhere it does nothing.
    - **Discard.** Main discards every registered tab of those workspaces at once, whatever its
      lifecycle state, idle time, or holds (delta 43's mechanism: the renderer ends, URL, title,
      and history stay). Typed-into tabs and tabs with a network capture or page dialog are
      discarded too; unsent form input and scroll position are lost, as the owner accepted. Kept:
      a downloading tab (a download is not cut), a tab whose renderer also runs another page, and
      popups. Each tab logs `[browser-lifecycle] discarded on workspace archive {browserId,
      webContentsId, workspaceId}` or `kept on workspace archive {…, reason}`. It runs even with
      `browser.suspendIdleTabs` off; there is no setting.
    - **Unarchive.** Nothing is closed, so the tabs stay in the workspace's layout and reload when
      a pane shows them or an agent uses them (delta 97's wake). The local archive button's
      layout purge (upstream #2003) is unchanged: a workspace archived with it on this Mac comes
      back without its tabs, as before.
    - **Not changed:** the idle and pressure discards and their blockers, and the agent-tab
      auto-close (delta 98).
    - **Key files:** `packages/desktop/src/features/browser-webviews/{index,lifecycle,discard,registry}.ts`,
      `packages/desktop/src/{main,preload}.ts`, `packages/app/src/runtime/directory-sync/workspace-replica.ts`,
      `packages/app/src/desktop/browser/archived-workspace-tabs.ts`; tests in
      `archive-discard.test.ts` (edited tab discarded, downloading and shared-renderer kept),
      `lifecycle.test.ts` ("discardNow …"), `discard.test.ts`, `registry.test.ts`, and
      `workspace-replica.test.ts` (reported once, never on unarchive or a snapshot omission,
      local archive only once confirmed).

138. **The "/" command and skill list appears at once** — the owner's report on 2026-11-21: typing `/` in a composer, on the Mac and on the Fold, often showed the suggestion list late. The lead's measurement on 0.5.146 (loopback, `client.listCommands`): a session whose Pi is live answered in 1-3 ms; a session whose Pi the idle unloader had reaped took 3,359 ms on the first call (the request loaded the whole agent); a draft composer took about 1,300 ms on every call (a throwaway Pi session per request, nothing cached). The app fetched only on the `/` keystroke and showed nothing while loading.
     - **Daemon.** `list_commands_request` goes through `listAgentCommands`. A live agent answers itself and its list is written to a daemon-wide cache keyed by provider and resolved cwd; when that live listing fails or has not answered within 2 s (an agent being unloaded, or a Pi whose process died between turns would otherwise wait out the 60 s RPC timeout), the cache answers as for a stored agent and a late live answer is still stored (Pi's list comes from extensions, prompt templates, and skills, which depend on cwd and global config, not on model, mode, or thinking). A stored agent that is not loaded is never loaded for this any more: it answers from the cache, or on a miss through the existing throwaway listing (`listDraftCommands`, closed in `finally`) with its stored provider, cwd, mode, and model (default model resolved when it has none). A draft answers from the same cache; a draft without a model still answers an empty list and is not cached. Loading stays lazy on send. Response shape and error texts are unchanged; no protocol change.
     - **Cache.** `$PASEO_HOME/command-lists.json`, atomic writes, the 50 most recently used keys, written only when a list or the key set changes; a corrupt file is copied aside and the cache starts empty. A cached answer returns at once; a background refresh runs single-flight per key, at most once per 5 minutes per key (a failed attempt counts), through the throwaway listing only, and a failure keeps the old list (debug log). Concurrent misses share one computation. Created once in the websocket server next to delta 133's sidebar order store and handed to every session.
     - **App.** The commands query runs while the composer input has focus, not only after `/`, through the same key and fetch, so the first `/` reads a warm list; with the daemon change this never wakes an unloaded Pi. Lists are kept 30 minutes (`gcTime`); a draft list goes stale after 5 minutes instead of never. No loading row was added: the list stays hidden while loading, as before.
     - **Rows.** `AutocompleteRow` is memoized on what it shows (index, selection, label, detail, description, kind) with stable callbacks: the selected index is read through a ref, and a press selects the option currently at its index, so a row skipped by memo never selects a stale option object (a file mention's range changes with every keystroke). Arrow keys re-render only the two rows whose selection changed. Scroll pinning and keeping the active row visible are unchanged.
     - **Key files:** `packages/server/src/server/agent/{command-list-cache,list-agent-commands}.ts`, `session.ts` (`handleListCommandsRequest`), `websocket-server.ts`, `agent-manager.ts` (`listDraftCommands` option, `normalizeRequestedModelId`), `packages/app/src/hooks/{use-agent-commands-query,use-agent-autocomplete}.ts`, `packages/app/src/composer/index.tsx`, `packages/app/src/components/ui/autocomplete.tsx`; tests in `command-list-cache.test.ts`, `list-agent-commands.test.ts`, `session.test.ts` ("list_commands_request answers a stored, unloaded agent without loading it"), `use-agent-commands-query.test.ts`, `autocomplete.test.tsx`.
     - **Not changed:** the idle unloader, provider internals, protocol schemas, `@` file-mention autocomplete, the autocomplete visuals.
     - Takes effect with the next release, daemon restart, and app build.

139. **An existing chat's unsent draft follows the owner between the Mac and the phone** — the owner's request on 2026-11-21: attach a photo that exists only on the phone, finish the text on the Mac, send from either. Drafts were device-local (Mac web storage, phone storage). Research: `~/brain/Memory/Agent/personal-root/daseo-draft-sync-research-2026-11-21.md`; Telegram or other third-party storage was rejected (bot terms 5.2(e), 20 MB download limit).
     - **Scope.** Drafts of existing agent chats only (`agent:<serverId>:<agentId>`). New-workspace and new-agent draft tabs, quick ask, schedule forms, and review drafts stay device-local.
     - **Daemon.** `$PASEO_HOME/composer-drafts.json` (own file, not the agent record: drafts are written several times a second). `composer.draft.list.request` returns the stored drafts (cleared ones included) and subscribes the session to `composer.draft.update`; with `knownRevisions` (agentId -> revision the client holds) it leaves out drafts still at that revision, so a reconnect or foreground with nothing changed moves almost nothing. `composer.draft.set.request` stores a draft (last writer wins, per-agent revision, daemon-clock `updatedAt`) and passes on the writer's `baseRevision`, the latest revision its draft included; the daemon itself never merges; `composer.draft.clear.request` clears only while the stored revision is still the one given, so text written on another device during a send survives. Every change is pushed to every subscribed session, the writer's included; the draft carries the writer's sync client id. Set and clear for an agent that does not exist are refused with `errorCode: "agent_not_found"`; deleting an agent removes its draft, archiving keeps it. Advertised as `server_info.features.composerDraftSync`.
     - **Uploads and thumbnails.** An image of a synced draft is encoded exactly as a send would encode it and uploaded through `file.upload.request` when attached (ordinary files already were). Its JPEG thumbnail (at most 256 px, made by the attaching device) is stored once with `composer.draft.set_thumbnail.request` as `.thumbnail.json` in the upload directory (refused over 96 KB of base64) and removed with the upload; the draft carries only the upload id, the uploaded MIME type, and the thumbnail's type and size, so a text change, its push, and a listing move no image bytes. Other devices fetch it with `composer.draft.get_thumbnail.request` when they show the image. Uploads a stored draft references are pinned against the 7-day abandoned-upload sweep; the first reference writes `.draft` into the upload directory, and `consumeImageUploads` then reads such an upload without removing it (another device's draft, or a draft restored after a failed send, may still name it). When a write or clear drops an upload from a draft, its `.draft` marker is rewritten, so the 7-day rule restarts and a message queued from that draft still finds its upload when it is dispatched. A send passes `imageUploads` with the stored upload id; the sending device does not need the bytes.
     - **App.** The local draft store stays the cache the composer renders and edits, offline too. `ComposerDraftSync` (one per app, attached per connected host with the flag) sends a local change 400 ms after the last edit; an emptied draft (a send, a queue, deleting everything) is a conditional clear of the revision this device last saw, and a draft that survived the clear comes back here. An image picked on another device shows as `storageType: "host-upload"`; its preview is the thumbnail, fetched from that host once per upload id and kept in memory and in a persisted cache of the 40 most recent (`paseo-host-upload-thumbnails`); the lightbox shows the thumbnail only. Removing it removes it from the synced draft; deleting it never touches this device's attachment store. Images upload only for chats the host has accepted (it holds a draft for them or took a write); a chat refused as `agent_not_found` (a local draft of a deleted agent) is not pushed, cleared, or uploaded for again in this process. An image whose attach-time upload failed stays on this device only, is kept when another device's draft is applied, and uploads at send as before. On (re)connect and on app foreground the host's changed drafts are reconciled: same content adopts the host revision, otherwise the two are combined (below).
     - **Combining (2026-12-26).** Until 0.5.198 the later draft replaced the earlier one whole, so a photo attached on the phone while the Mac was typed in was lost on both. Now changes of both devices are combined three ways per attachment: additions of both stay, a removal stays, an order one side changed holds, and of two new orders the later revision's holds. The text the owner is writing wins here; otherwise the side that changed it, and if both did, the later. The base is the content at the writer's `baseRevision`, which each app keeps for the last 16 revisions it included, without any clock. A write names a revision as base only when nothing stored before it is missing from its draft. With an unknown base nothing counts as removed: a photo removed in the same round trip as a write of the other device can come back once, but none is lost. An image still uploading, or whose upload failed, keeps its place among its neighbours. After an app restart what the draft had included is unknown, so at first contact the later draft (`updatedAt`) wins whole; a later local one takes the host's attachments along. Taking those of an earlier local one along instead would bring back photos sent from the other device while this app was closed.
     - **Deferral.** A draft from another device never replaces the editor's value while the owner is writing in that chat's composer here: while dictation records or transcribes, and, with the composer focused, while an input method composes (web `compositionstart`/`compositionend`; React Native exposes none) or within 2 s of his last keystroke. Its text is applied when that ends (blur, `compositionend`, dictation end, or 2 s idle), its attachments with it or with this device's next write, whichever comes first; a device's own echo is ignored. A synced draft with the text already shown leaves the editor alone. Re-feeding the editor during a composition ends it and loses the syllable (upstream Paseo #3517). Applying goes through the existing replacement path (`textReplacementKey`, bumped by `applySyncedDraftInput`).
     - **Version mixes.** An app without the feature never sends `composer.draft.*`, so it never receives the push; on a host without the flag the app is never attached and drafts stay device-local with send-time image uploads, as before. A daemon from before 0.5.199 passes no `baseRevision` on; the writer is then taken to have seen the revision before its own, as until then (counting nothing as removed would put a photo back every time it is removed).
     - **Not changed:** composer layout and chips (no new uploading state: an image still uploading sends through the send-time upload as before), the relay, voice and dictation internals.
     - **Limits.** Keys match only when both devices know the host by the same server id.
     - **Key files:** `packages/protocol/src/messages.ts` (`ComposerDraft*`; wire ledger entries in `packages/protocol/wire-compat-ledger.json`), `packages/server/src/server/composer-draft/{composer-draft-store,composer-draft-session-channel}.ts`, `packages/server/src/server/file-upload/{index,image-uploads}.ts`, `bootstrap.ts`, `websocket-server.ts`, `session.ts`, `packages/client/src/daemon-client.ts` (`listComposerDrafts`, `setComposerDraft`, `clearComposerDraft`, `setComposerDraftThumbnail`, `getComposerDraftThumbnail`, `ComposerDraftRequestError`), `packages/app/src/composer/draft-sync/{draft-sync,merge,included-drafts,attachment-sequence,composer-draft-sync,wire,composer-activity,ime-composition,subscriber}.ts(x)`, `packages/app/src/attachments/{image-thumbnail,image-thumbnail-size,host-upload-thumbnails,service,types}.ts`, `packages/app/src/composer/actions.ts`, `packages/app/src/stores/draft-store/{index,state}.ts`, `packages/app/src/composer/draft/input-draft.ts`; tests: `messages.composer-draft.test.ts`, `composer-draft-store.test.ts` (sweep pin, `.draft` marker, conditional clear, age restart on clear and removal), `file-upload/index.test.ts` (thumbnail next to its upload), `composer-draft.e2e.test.ts` (two clients, thumbnail stored once and kept out of pushes, list with known revisions, send by upload id without the bytes, clear race, delete and `agent_not_found`), `draft-sync.test.ts` (deferral, echo, clear race, attach-time upload, refused chat, known-revision reconnect, changes on both devices, 300 seeded runs of two devices over slow links), `merge.test.ts`, `host-upload-thumbnails.test.ts` (fetch once, persisted, eviction), `composer-activity.test.ts`, `wire.test.ts`, `subscriber.test.tsx` (flag off), `actions.test.ts`, `service.test.ts`, `input-draft.live.test.tsx`.
     - Takes effect with the next release, daemon restart, and app build.
140. **An open chat stays at its newest row through a fold or a return, one socket per return, and breadcrumbs that tell a stale chat's cause** — the owner's report on 2026-11-21 (Fold 7, 0.5.147, relay): after the screen is locked or another app is used, the open chat does not update on return until the app is killed or another session is opened and closed again. Delta 128 had shipped in 0.5.135; the symptom stayed.
     - **Evidence (2026-11-21, daemon log and logcat pid 3498).** The socket reconnects about 1 s after `onHostResume`. Every return (most since 0.5.86) opened two relay sockets with the same client id at the same millisecond; one closed 0.3-1.4 s after its hello. The phone loses its socket about 5 s after `onHostPause` (20:03:38 -> :43, 20:06:47 -> :53, 20:08:19 -> :24, 20:30:11 -> :16) while Samsung's freezer (Freecess, MARs) is acting on the app; the client retries in the background without reaching the daemon; the background suspend fires about 33 s after pause. So every return that day took the suspend/resume path, not the verify or cycle path of delta 128. Several returns came with a fold (window 480 <-> 874 dp).
     - **The second socket.** `HostRuntimeController.resume()` (and `cycleConnection()`) reconnects the active client and runs a probe cycle at once. The probe used the live client only when the host already read `online`; right after resume it reads `connecting`, so it opened a second full client through `connectToDaemon` (same client id and capabilities), pinged once and closed it. Which hello said `resumed:false` was only arrival order after the 90 s session grace; the daemon's "Registered push token" line names the session creator's connection, not the sender's. The daemon keeps subscriptions and capabilities per socket, so the extra socket did not take the open chat's subscription away. Now a selected connection whose own client is `connecting` is not probed separately: that attempt is the probe, and its verdict stays pending (no failover, no ranking on it). A client waiting between retries (`disconnected`) is still probed separately, so failover is unchanged. Upstream probes the active connection only through its own client (#4160, not adopted).
     - **Stale cause on the drawing side: a scroll no gesture owned detached the chat.** The data path is sound: the resume path re-subscribes and catches up the open chat on the new connection epoch (sync dropped to the visible set at the hidden drop, `setActive(true)` on return, set_subscription, then an `after` catch-up), and no "viewed timeline synchronization failed" warning was in logcat around any return. The native chat list (`agent-stream/strategy-native.tsx`, inverted `FlatList`) follows the bottom through `bottom-anchor-controller.ts`. Its `handleScrollNearBottomChange` runs for every scroll event; a gesture (drag begin to drag or momentum end) returns early there, so it only acted on scrolls nobody's finger made, and one such event off the bottom with verified geometry detached the chat (`shouldDetachFromScrollAway`; a delta of 24 px or more detached even mid-relayout). Layout makes those events: a fold resize (480 <-> 874 dp) rewrapping every row, the layout and inset pass when the app returns, a keyboard hiding, content replaced by the disk replica or a tail replacement. Once detached, Android turns `maintainVisibleContentPosition` on (it is off only while sticky), which holds the old reading position while new rows arrive below it; opening another session and coming back remounts the list at the bottom, the owner's workaround. Now only a gesture detaches (a drag ending away from the bottom, or opening a search result); a scroll no gesture owns that leaves a sticky list off the bottom re-anchors it (verification and a scroll to the bottom), and a running request or verification keeps the viewport as before. Upstream has the same predicate (now on LegendList; not adopted). Upstream #8285 (Unistyles reading stale Application resources after a background fold) is not adopted; delta 124 already corrects React Native's window from Unistyles' size, and the logcat corrections that day had plausible sizes. Not confirmed on the device that this is the owner's case; the breadcrumbs below show it (`anchor mode=detached anchorReason=` and `list-settled anchor=`).
     - **Breadcrumbs.** Native only, info level, one line each, prefix `[return-sync]`, ids cut to 8 characters, no message text; read with `phone_logs` grep `[return-sync]`. `suspend|resume|cycle|verify awayMs=` (background-suspend controller), `connection change=connected|disconnected|transport-replaced epoch=`, `subscription-sent|acked|failed agents=`, `catch-up-start agent= direction= afterSeq=`, `catch-up-finish agent= outcome=complete|error|superseded pageEndSeq=` with the store's `store= storeEndSeq= storeItems= storeHead=`, `chat-shown` and 3 s later `chat-settled` for the focused chat (connection status, epoch, sync status, store fields), and from the list `list-resized from= to= anchor=`, `anchor mode= anchorReason=` on every attach or detach (`gesture-end`, `scroll-to-message`, `jump-to-bottom`, `message-sent`, `initial-entry`, `resume`), and 3 s after a return or resize `list-settled rows= liveHead= newestRowSeq= newestDrawnSeq= drawnIsNewest= offsetY= anchor= anchorReason= width=`. Data-stale: no subscription/catch-up lines or `storeEndSeq` unchanged between `chat-shown` and `chat-settled`. Render-stale: the store moved but `drawnIsNewest=false`, or `anchor=detached` with a large `offsetY`.
     - **Key files:** `packages/app/src/runtime/host-runtime.ts` (`runProbeCycle`), `packages/app/src/runtime/return-sync-trace.ts`, `packages/app/src/timeline/{viewed-timeline-sync,return-sync-breadcrumbs}.ts`, `packages/app/src/runtime/background-suspend/{controller,index.native}.ts`, `packages/app/src/contexts/session-context.tsx`, `packages/app/src/agent-stream/{strategy-native.tsx,bottom-anchor-controller.ts}`; tests: `bottom-anchor-controller.test.ts` ("scrolls no gesture owns (delta 140)": return, fold resize, replaced content and keyboard shift stay attached and scroll back to the newest row; a drag still detaches and is named), `host-runtime.test.ts` ("opens no second socket for the selected connection on a resume/cycle", "still probes the selected connection separately while its client waits to retry"), `viewed-timeline-sync.test.ts` (hidden drop then resume, traced), `controller.test.ts` (path per return), `return-sync-trace.test.ts`.
     - **Not changed:** relay, protocol, daemon, the 30 s grace, the heartbeat cadence; visible change only that a chat the owner had not scrolled away from stays at its newest row. Trade-off: an accessibility (TalkBack) scroll makes no drag events and is now re-anchored instead of detaching. Open: a reconnect attempt started in the background can stay `connecting` up to the 15 s connect timeout after a short (verify-path) return, because `ensureConnected` does not restart an attempt in flight.
     - Takes effect with the next app build.
141. **A scheduled run whose model is held back runs on the model the refusal names** — on 2026-11-20 09:00-09:30 KST five one-off schedules pinned to `pi-claude/claude-opus-5-5` never ran: pi-local's pi-claude router refused Opus to protect Fable's weekly share, the run was recorded `failed`, and a `maxRuns: 1` schedule has no second slot. About 30 active schedules were pinned to Opus. The owner's decision on 2026-11-21: such a run uses Fable at `low`. Fable never falls back to Opus.
     - **Contract with pi-local.** Only the message of a failed turn reaches the daemon. pi-local ends that refusal with `[fable-share-hold fallback=<model> thinking=<effort>]` for an Opus request (`fableShareHoldMarker` in `~/ws/pi-local/extensions/pi-claude/manager.ts`; the model and effort come from its model roster: the roster's Fable model at `implementer.fableOnlyEffort`) and with a bare `[fable-share-hold]` for any other family. The daemon holds no model id and knows no model mode; `parseHeldModelFallback` in `schedule/service.ts` reads the marker. Change both sides together.
     - **Runner.** A new-agent attempt that throws with the full marker is repeated once with `model` and `thinkingOptionId` replaced, same prompt, cwd, mode, and isolation, when the schedule's model differs from the named one and the failed agent's timeline holds no tool call (a refusal after work started is not repeated; an unreadable timeline counts as work). The refused attempt's workspace is archived with its agent whatever `archiveOnFinish` says; the fallback attempt gets its own workspace and follows `archiveOnFinish` as usual.
     - **Run record.** Still one run per slot, so a `maxRuns: 1` schedule ends `completed`. `agentId` and `workspaceId` are the fallback attempt's. `output` starts with `[Fallback: <held model> was held back, so this run used <model> (<effort>).]`; when the fallback attempt fails too, `error` starts with the same line. The daemon log has a warn line "Scheduled model is held back; running on the fallback model".
     - **Not changed:** agent-target schedules and heartbeats, schedules on other models, every other failure, interactive sessions, stored schedule files, the protocol, the app.
     - **Key files:** `packages/server/src/server/schedule/service.ts` (`runNewAgentAttempt`, `resolveHeldModelFallback`), `service.test.ts` (describe "a held-back scheduled model runs on the fallback the refusal names (delta 141)").
     - Takes effect with the next release and daemon restart. pi-local's marker is live for every Pi process started after its change.

142. **A running subagent looks like it is running; an empty chat is a login screen; a finished
     command says how it ended** — the owner's picks on 2026-11-21 after the sketch ("1. C",
     "3-1 동의", "3-2 굿"): the collapsed track was muted small text with no colour, motion or
     time ("실행 중인데 실행 중으로 안 보인다"), and the centred new-session composer he had removed
     before still came back on some paths ("아직도 종종 뜨는 경우 있어서 이번 김에 다 통일").
     Palette, D2Coding, 0 px corners and the vocabulary of deltas 53, 55, 57, 73, 89 stand.
     - **Subagents track (docker compose).** Header while anything runs:
       `[+] Running 1/3  2min 13s`: `[+]` in `promptPath`, `Running N/M` bold in the text colour
       (N = running, initializing or waiting in the background; M = every row), then the time
       since the oldest running row was created, on screen from the start. Nothing running:
       muted `[+] 3 subagents · done`, plus ` · 1 failed` in the destructive colour; when a row
       waits on the user the line says ` · 1 waiting` (warning colour) instead of `done`. Rows:
       a one-cell glyph, the label, the provider subtitle (now at most 30% of the row, was 45%),
       a state word, a time. Running: a braille spinner and `Running` in the accent, live time.
       Done: accent `✔`, muted `Done`. Error: destructive `✘` and `Error`. Needs a permission or
       other input: `?` and `Waiting` in the warning colour. A cancelled provider subagent:
       muted `-` and `Canceled`. A row's time counts from its creation; a finished row shows the
       total up to its last activity (managed agent) or last descriptor update (provider
       subagent) and no time when that end is unknown. The glyph replaces the provider icon and
       loader in the row; the running cell keeps the loader's role and name (`progressbar`,
       "Agent running"). Expand and collapse, opening a row's tab, archive, detach and
       archive-finished are unchanged.
     - **One timer.** `subagents/track-clock.ts` owns a single interval for every spinner and
       elapsed time: 100 ms while a spinner is on screen, 1 s when only times are (collapsed
       track, reduce motion), none without subscribers or while the panel is retained off
       screen. Under reduce motion the running glyph is a static `⠿`. Only the glyph and time
       texts re-render on a tick. The sidebar status loader and ring are untouched.
     - **Empty chat.** The new-workspace screen (`/new`: global button, a project's new
       workspace icon, worktree and local isolation, terminal launch, a host without worktree
       support, the error fallback) puts its title, pickers and composer on the bottom prompt
       line at the pane's left inset on every width; the centred 820 px column is gone
       (`contentCentered`, `MAX_CONTENT_WIDTH`). The new-agent draft tab, which quick ask also
       opens, already sat there. Both show the login banner at the top left of the empty
       transcript area, and it leaves with the first message:

       ```
       Welcome to Daseo 0.5.150 (Darwin 27.2.0 arm64)

         System load:  2.31          Agents running: 3
         Memory usage: 71% of 32GB   Swap usage:     4.2GB

       Last login: Sat Nov 21 14:02:11 2026 from android
       ```

       Muted, selectable, mono, no box; one pair per line on a phone. Every value is read when
       the banner appears: the version from the app, the rest from the daemon through
       `daemon.get_login_banner.request` (`server_info.features.loginBanner`; every payload
       field optional). A value the host could not measure is left out with its label, and an
       older daemon gives only the Welcome line. Memory is total minus what the kernel can hand
       out without swapping (`vm_stat` free, inactive, speculative, purgeable on macOS;
       `MemAvailable` on Linux; the free figure on Windows), not `os.freemem()`, which reads as
       a full machine. Swap comes from `sysctl vm.swapusage` or `/proc/meminfo`; Windows has
       neither swap nor load. `Last login` is the client connection accepted just before the
       asking client's own, kept in memory by the daemon (`ClientLoginLog`, 32 entries), so it is
       absent after a daemon restart; `from` is the platform the client declared in its
       `debug_collect` capability and is dropped when it declared none. No usage-limit numbers.

     - **Exit code and duration.** A finished shell row ends in `exit 0` (accent) or `exit N`
       (destructive) and then its duration in muted text; other tools show only the duration,
       after what they already show. The exit code is the provider's own number
       (`detail.exitCode`); null or missing shows nothing and success is never read as 0. Pi
       sends its result's `exitCode` or `code`, Codex its item's `exitCode`, Claude Code only
       when its tool output object carries one. The duration is the tool's own figure where it
       reports one (search, fetch); otherwise the time from when this app first saw the call
       running (delta 73's pin) to the timestamp of the update that ended it (`ToolRunClock`),
       so a call that was already finished when it arrived, every history row, shows none.
       Format: `41.2s` under a minute, `1min 05s`, `1h 02min`; the running row's elapsed time
       uses the same words (`13s`, `1min 05s`; it was `1m 5s`). Always visible, and the
       command text truncates before it.
     - **Screenshot note (for the task-rail delta).** The browser screenshot result has an
       optional `followsPane {width,height}`; the daemon adds one sentence to the text result
       when it is set.
       Checks: `subagents/track-presentation.test.ts`, `subagents/track-clock.test.ts`,
       `subagents/select.test.ts`, `agent-stream/terminal-duration.test.ts`, `motd/format.test.ts`,
       server `login-banner/login-banner.test.ts` and `browser-tools/tools.test.ts`,
       `e2e/browser/lane-a-running-rail.spec.ts` (mock provider prompt
       `emit synthetic shell commands`; `RUNNING_RAIL_SHOTS_DIR` saves screenshots).
       Key files: `packages/app/src/subagents/{track.tsx,track-presentation.ts,track-clock.ts,select.ts}`,
       `packages/app/src/agent-stream/{terminal-duration.ts,view.tsx}`,
       `packages/app/src/components/message.tsx`, `packages/app/src/motd/`,
       `packages/app/src/screens/new-workspace-screen.tsx`,
       `packages/app/src/composer/draft/workspace-tab.tsx`,
       `packages/server/src/server/login-banner/login-banner.ts`,
       `packages/server/src/server/{session.ts,websocket-server.ts}`,
       `packages/protocol/src/messages.ts`, `packages/client/src/daemon-client.ts`.

143. **A parked browser tab is 1280 wide again** — the lead's finding on 2026-11-21 that an agent's
     screenshot of a background tab came out as narrow as the pane that last showed it. (The same
     delta docked the task list as a rail; delta 189 removed it.)
     - **Browser tab size.** A Responsive tab follows its pane only while that pane presents it.
       When the pane hides it or unmounts, the tab returns to the resident 1280x800 instead of
       keeping the last pane size (`parkBrowserWebview`; an effect re-run while the pane still
       shows the tab keeps the size, so his view does not reflow). A fixed viewport, and
       `browser_resize`, are unchanged. A tab that returns to a pane reflows to that pane, as it
       did when the pane was resized.
     - **Screenshot note.** When `browser_screenshot` captures a tab that a pane presents in
       Responsive mode, the app adds `followsPane: { width, height }` to the result (an optional
       protocol field; an older daemon drops it) and the daemon's text says the viewport follows
       the visible pane (WxH) and that `browser_resize` gives a fixed size. No other change to the
       capture.
     - **Checks.** `desktop/browser/automation/screenshot-viewport.test.ts`; real Chromium:
       `desktop/browser/resident-webviews.browser.test.ts` (parked size reset, fixed kept).
     - **Key files.** `packages/app/src/desktop/browser/resident-webviews.ts`,
       `pane/index.electron.tsx`, `automation/screenshot-viewport.ts`, `automation/handler.ts`.

144. **The login banner says where the disk stands and when to act on the dev environment** — the
     owner's request on 2026-11-22: after delta 142 the banner showed load, agents, memory, swap and
     the last login, nothing he could act on. Plan and measurements:
     `~/.pi/agent/plans/-Users-ddgk/2026-11-22-daseo-motd-notes.md` and its research synthesis.
     The shape copies Ubuntu's landscape-sysinfo and update-notifier; his colour pick the same day.
     Delta 142's banner otherwise stands.

     ```
     Welcome to Daseo 0.5.151 (Darwin 27.2.0 arm64)

       System load:  13.92            Agents running: 10
       Usage of /:   73.0% of 460GB   Dev servers:    2 (3.1GB)
       Memory usage: 56% of 24GB      Swap usage:     2.4GB

     => Memory pressure is critical: next-server (office) 5.2GB
     => / is using 86.0% of 460GB

     *** Daseo 0.5.152 is installed; restart required ***

     Last login: Sat Nov 22 20:41:07 2026 from fold7
     ```

     - **Pairs.** System load, Agents running, `Usage of /`, each header from the motd file, Memory
       usage, Swap usage, so two columns give the rows above. `Usage of /` is the volume holding the
       daemon user's home (`fs.statfs`; on macOS the Data volume, since `/` is the sealed system
       snapshot), used = total - available as `df` shows it, one decimal as Ubuntu prints it.
     - **Notes.** `=> ` lines after the pairs, at most six, each cut to 120 characters with `…`,
       critical first and otherwise in the daemon's order: Daseo's disk note, then the motd file's.
       Disk: Ubuntu's 85% used (landscape `disk.py`) or under 40 GB free is a warning, under 25 GB
       free critical. A warning note is the normal foreground (one step brighter than the muted
       banner), a critical one the destructive red of a failed `exit N`. The lines are spans inside
       the one Text, so the banner stays one selectable block; on a phone notes wrap.
     - **The motd file.** `~/.cache/dev-motd/motd.json`, written every 120 s by pi-local's
       dev-memory-guard (update-motd.d model: the checks run there, the daemon only reads the file
       when a banner is asked for). Schema 1: `headers` [{label, value}] capped at 4, `notes`
       [{severity warning|critical, text}] capped at 6; unknown fields ignored, malformed entries
       dropped, line breaks folded, more than 64 KB or bad JSON is no file. A file whose
       `generatedAt` is over 10 minutes old shows none of its lines and one warning,
       `dev-memory-guard has not reported for N minutes`. No file (any host without the guard) adds
       nothing, so there the banner is delta 142's plus `Usage of /`.
     - **Restart required.** `*** Daseo X is installed; restart required ***` (normal foreground)
       when the newest of two bundles on disk is newer than the running daemon's version: the
       staged `~/Applications/Paseo Local Patch.app`, which is newer exactly while the idle-gated
       activation waits, and the daemon's own app bundle (the outermost `.app` of its executable),
       which is newer when the app was swapped but the daemon survived. The installed
       `/Applications/Daseo.app` alone is wrong for the first case (the script replaces it only at
       activation), and a running `daseo-activate-once` process is gone once the script detaches.
       A daemon outside an app bundle (a checkout's dev daemon) reports nothing.
     - **Protocol.** `daemon.get_login_banner.response` gains optional `disk`, `extraHeaders`,
       `notes` (severity an open string), `restartRequired`; no new feature flag, since delta 142's
       `loginBanner` already gates the request. An older app passes the fields through and shows its
       old banner; a newer app with an older daemon shows the old banner.
     - **Fixtures.** `DASEO_DEV_MOTD_FILE`, `DASEO_LOGIN_BANNER_DISK_PATH` and
       `DASEO_LOGIN_BANNER_APP_BUNDLE` on the daemon replace the motd path, the statfs path and the
       daemon's own bundle.
     - **Checks.** Unit: `packages/app/src/motd/format.test.ts` (order, colours, six-note cap, 120
       cut, stale note, no-file banner), `packages/server/src/server/login-banner/login-banner.test.ts`
       (disk thresholds, motd valid, malformed, missing, stale, oversize, restart signal),
       `packages/protocol/src/messages.login-banner.test.ts` (delta 142 payload, new fields, unknown
       severity through the generated validator).
     - **Key files.** `packages/server/src/server/login-banner/{login-banner,dev-motd,restart-required}.ts`,
       `packages/app/src/motd/{format.ts,login-banner.tsx}`, `packages/protocol/src/messages.ts`.

145. **Dictation reaches Azure from the office network** — the owner's report on 2026-11-22
     ("dictate가 왜 이렇게 실패를 많이함"): about half of all dictations failed with "Azure Speech
     transcription failed: request did not complete". The model was never the cause: requests that got
     through were transcribed in 0.3-0.9 s. The TLS connection to
     `southeastasia.api.cognitive.microsoft.com` was reset before the handshake finished: 4 of 8
     requests from the daemon's own runtime (Electron 44.10.2) and 6 of 6 from Homebrew Node 24.22.3
     on the Mac (office network behind its firewall), 0 of 4 from the same Node build on another
     network, 0 with classic key shares. The runtime's default ClientHello offers the post-quantum
     X25519MLKEM768 share (about 1.8 kB), which this endpoint does not take (it asks for secp384r1
     again) and which the office path resets; curl (LibreSSL) and `koreacentral` were unaffected.
     - **Change.** The Azure STT provider's default request path goes through its own HTTPS agent
       with `ecdhCurve: "X25519:P-256:P-384"` (keep-alive on), building the multipart body through
       `Request` so callers still pass a `FormData`; injected `fetchImpl` in tests is unchanged. A
       request that fails before an answer (anything but a timeout or abort) is sent once more with
       the same audio, so the owner does not speak again; the log line now carries the error code,
       attempt, and whether it retried.
     - **Measured after the change.** 10 of 10 real requests from Homebrew Node on the office Mac,
       0.25-0.8 s each, no retry needed.
     - **Not changed:** other HTTPS traffic of the daemon, the OpenAI provider, the dictation
       protocol, the 30 s timeout.
     - **Checks.** `packages/server/src/server/speech/providers/azure/stt.test.ts` (retry after a
       dropped connection with the same audio, failure after the second drop, no retry on timeout).
     - **Key file.** `packages/server/src/server/speech/providers/azure/stt.ts`.

146. **Archived agents' timelines can live in one file per agent** — measured 2026-11-22:
     `~/.paseo/timelines` held 4,160,174 files, 7.9 GiB of content on 21.0 GiB of disk, because
     every row is its own small JSON file and each takes a whole 4 KB block. 6,670 agents archived
     and unchanged for over a day held 4.06M of those files and 20.5 GiB.
     - **Format.** `<agent>/rows.jsonl`, one compact `JSON.stringify(row)` per line, ascending
       seq; `state.json` unchanged. Loose `<seq>.json` files stay valid and overlay the bundle
       (a loose file wins for its seq). Writes do not change: append, bulk insert, and row update
       still write loose files, so unarchive-and-continue needs no unpack step. The store, the
       uncached load, and History search's direct reader all go through one module
       (`timeline-row-files.ts`); History's reader streams the bundle line by line with the same
       256-character head test it uses on loose files, and keeps the same `maxSeq` cursor.
       Lines are split on `\n` bytes, never with `node:readline`: it also breaks at U+2028 and
       U+2029, which `JSON.stringify` leaves raw inside strings. The first real-data run hit this
       (a row with U+2028); the read-back check refused the bundle and left that agent untouched.
     - **Compaction.** `FileBackedAgentTimelineStore.compactTimeline` runs on the agent's mutation
       queue: load bundle + loose (a row that does not load fails the whole agent, nothing is
       deleted) -> write `rows.jsonl.tmp`, fsync -> read the temp back and compare every line with
       what was loaded -> rename over `rows.jsonl`, fsync the directory -> unlink exactly the loose
       files that were read, 32 at a time with an event-loop turn between batches. Rows, epoch, and
       nextSeq do not change, so the cache stays valid and no committed-change listener fires (no
       History re-index). A crash leaves the old state, or a bundle plus identical loose files;
       both load the same rows. A leftover temp is never read and the next compaction removes it.
       Re-compaction after unarchive merges bundle + loose the same way.
     - **Races fixed with it.** Whole-timeline delete now runs on the agent's queue, so a compaction
       never reads a half-removed directory and writes a bundle back into it. An uncached load
       or a History read that finds a listed loose file gone (moved into the bundle meanwhile)
       lists again, up to three times; History keeps its old behaviour (skip) on the last try,
       which is a deleted timeline. No path deletes an individual row (checked: every caller of
       `deleteAgent` removes the whole directory), so a bundled row cannot come back.
     - **Sweeper, off by default.** Environment only, like History search (a rollback meets no
       unknown `config.json` key): `PASEO_TIMELINE_COMPACTION=1` compacts, `=dry-run` logs what it
       would do (agents, loose files, allocated bytes) and writes nothing. Eligible: the agent
       record has `archivedAt` at least 1 day old (7 days until 2027-01-03; re-read right before each agent), the manager
       does not hold the agent, and it has at least 2 loose rows. Oldest archive first, one agent
       at a time, 250 ms between agents, at most `PASEO_TIMELINE_COMPACTION_MAX_AGENTS` (default 100) per run. First run 5 minutes after start, then once per start unless
       `PASEO_TIMELINE_COMPACTION_INTERVAL_HOURS` repeats it. One log line per run with counts and
       bytes reclaimed; one warning per agent it left unchanged. The packaged app's daemon inherits
       the login shell's environment, so the switch goes in the shell profile and takes effect at
       the next daemon start.
     - **Rollback.** A daemon older than this delta reads loose files only, so rows inside
       `rows.jsonl` would be hidden from it. Before starting an older daemon on a compacted home, run
       `npx tsx scripts/expand-timelines.ts --home <PASEO_HOME>` from `packages/server` (`--dry-run`
       lists what it would write, `--agent <id>` limits it, repeatable). It refuses while that home's
       daemon is alive (a live PID in `paseo.pid`, or anything answering on the listen address the
       home's config resolves to) unless `--force`. Per agent it runs
       `FileBackedAgentTimelineStore.expandTimeline` on the agent's queue: write a loose file, in
       `writeRow`'s format and fsynced, for every bundled row that has none (loose overlays are kept),
       re-read the loose files alone and compare them with what was loaded, then remove `rows.jsonl`
       last. A crash leaves bundle plus identical loose files; running it again finishes.
       Measured on the same 200 copied agents after compaction: 214,471 loose files written in
       620 s (one fsync per file), 0 failures; `diff -r` against an untouched copy of the originals
       shows no difference (every row file byte-identical, all mode 0600); a second run finds
       nothing to do.
     - **Rejected:** SQLite and zstd formats (bigger migration; another tool's SQLite move left old
       sessions invisible).
     - **Measured on copies.** 200 real archived agents copied from `~/.paseo/timelines` (the 5
       largest, up to 33,716 files, plus 195 at random), 214,471 rows: every agent compacted, rows,
       epoch, window, and History reader output (full and incremental) deep-equal before and
       after for all 200; 214,671 files -> 400; 1,037,780 KB -> 302,064 KB allocated (-71%);
       80 s for all 200 in one process.
     - **Checks.** `packages/server/src/server/agent/file-backed-agent-timeline-store.test.ts`
       (round trip, overlay after update and append, the three crash states, append racing a
       compaction, uncached load racing a compaction, re-compaction, delete, lone surrogate,
       malformed loose file and bundle line), `packages/server/src/server/history-search/history-indexer.test.ts`
       (same messages and cursor before and after, overlay, a read racing a compaction, index
       unchanged then appending), `packages/server/src/server/agent/timeline-compaction-sweeper.test.ts`
       (eligibility, cap and order, dry run changes nothing, a broken agent is left alone).
     - **Key files.** `packages/server/src/server/agent/{timeline-row-files,file-backed-agent-timeline-store,timeline-compaction-sweeper}.ts`,
       `packages/server/src/server/history-search/timeline-message-reader.ts`,
       `packages/server/src/server/{config,bootstrap}.ts`, `docs/data-model.md` section 8.

147. **The Composer comes back to the bottom after the app returns with the keyboard open (phone)**
     — the owner's report on 2026-11-23: now and then, after leaving Daseo with the keyboard open
     and coming back, the Composer floated in the middle of the chat and overlapped it. The
     Composer is translated up by the keyboard offset (`KeyboardShiftProvider`); the report fits an
     offset left at the open-keyboard value with no keyboard on screen. Two known causes match:
     Reanimated 4.3 can restore stale animated props after an Android pause
     (software-mansion/react-native-reanimated#9574, a keyboard-sticky chat composer stranded about
     1 in 3 cycles; fixed by #9527, backported to 4.3.3, which we ship since delta 178), and the
     keyboard library can miss the hide while the app is in the background.
     - **Change.** On every Android resume the provider checks twice (400 ms and 1200 ms after
       `active`): when React Native's own keyboard state (read from the root window's IME insets on
       each global layout) says closed but the offset still holds a height or progress, it writes
       0 to both. Each check also sets a 0.01 dp nudge (on, then off) inside the shifted styles so
       Reanimated sends the live value to the native views again. One `[keyboard-resume]` console
       line per check shows what it found in `phone_logs`.
     - **Not changed:** iOS, the keyboard-open path, the Reanimated and keyboard-controller
       versions, the `FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS` flag (turning it off would leave
       settled styles out of the shadow tree that Pressability measures; see delta 87).
     - **Checks.** `packages/app/src/hooks/use-keyboard-shift-style.test.ts`
       (`shouldResetKeyboardOffsetOnResume`).
     - **Key files.** `packages/app/src/hooks/{use-keyboard-shift-style,keyboard-shift-policy,keyboard-shift-context}.ts`.

148. **Re-parenting an agent moves it into the new parent's workspace** — on 2026-11-23 a lead
     handed implementer 23a9581a to a scheduled session (53e0fe80) by setting
     `paseo.parent-agent-id` with `update_agent`, as the global agent rules now require. The
     implementer showed under the new lead but stayed in the old lead's workspace
     (wks_ea2a207f0d602a71, archived), so opening it asked to unarchive every time, and archiving
     the old workspace would have archived it.
     - **Change.** `AgentManager.updateAgentMetadata` (the one path behind the MCP tool and the
       update-agent RPC): when the label patch sets `paseo.parent-agent-id` to another agent, the
       agent's `workspaceId` becomes the parent's, the placement `create_agent` gives a new
       subagent of that parent. It also runs when the label already names that parent (agents
       re-labelled before this delta move by re-applying it). Live agents change in memory and are
       persisted and emitted with the label in one write; unloaded agents change in storage and
       are dispatched. Descendants that still sit in the old workspace (same workspace, parent
       chain through the moved agent, not archived) follow, each in its own lifecycle lane.
       Bootstrap gives the manager a host that checks the target workspace is active and then
       re-emits both workspaces' descriptors to every client.
     - **Edge cases.** No move, label change kept (the behaviour before this delta), when the
       parent is unknown, internal, archived, has no workspace, or its workspace is archived or
       missing; also for an archived or internal agent and for a parent equal to the agent. A
       running agent is not interrupted: only the ownership field changes, no reload, no
       interrupt, background waits untouched; its `cwd` and the `PASEO_WORKSPACE_ID` in its
       already-started process stay as they were (Paseo tools read the workspace from the manager,
       so its next `create_agent` lands in the new workspace; the env value refreshes at its next
       resume). The old workspace is left as it is, even when empty; nothing is auto-archived.
     - **Checks.** `packages/server/src/server/agent/agent-manager.test.ts`, block "re-parenting
       moves the agent into the new parent's workspace": live move persisted and emitted, re-apply
       of the same parent, archived target workspace, unknown and archived parent, unrelated
       labels, a running agent keeps its turn and `archiveWorkspaceContents` on the old workspace
       leaves it alone, an unloaded agent moves with its subagent while one in a third workspace
       stays.
     - **Key files.** `packages/server/src/server/agent/agent-manager.ts`
       (`resolveReparentWorkspaceMove`, `finishReparentWorkspaceMove`, `moveDescendantsWithParent`),
       `packages/server/src/server/bootstrap.ts` (`setAgentWorkspaceMoveHost`),
       `packages/server/src/server/agent/tools/paseo-tools.ts` (`update_agent` description),
       `docs/agent-lifecycle.md`.

149. **A new session's Composer no longer covers the welcome area (phone)** — the owner's report on
     2026-11-24: on the phone, once the draft text grew, the Composer and the `[ Import session ]`
     button above it overlapped the login banner at the top of a new session. The owner has never
     used that button.
     - **Change.** The draft tab drops the import button (import stays in the workspace's new-tab
       menu and on the open-project screen). The Composer is translated up by the keyboard offset
       without changing layout, so the welcome scroll area now takes the same offset as bottom
       padding and shrinks or scrolls instead of sitting under the Composer.
     - **Key files.** `packages/app/src/composer/draft/workspace-tab.tsx`,
       `packages/app/src/panels/agent-panel.tsx`; `composer/draft/import-pill.tsx` deleted.

150. **An opened chat is always live after folding, unfolding, or resizing (phone and desktop)** —
     the owner's report on 2026-11-24: opening a session sometimes showed an old screen that only
     refreshed after switching to another session and back. Phone logs matched it to returns after
     a window-size change: 6 of 10 such returns took more than 2 s (shown to acknowledged median
     8.5 s, p90 11.3 s) against a 1.25 s median for returns without one. - **Root cause.** The app surface used different wrapper elements in the compact and the wide
     layout (the agent-list gesture wrapper and the compact explorer host only when compact), so
     crossing the compact width (fold 480 <-> 874 dp; desktop 720 px) remounted every routed
     screen. The workspace screen published its visible agents under the workspace key, shared
     by the old and the new instance: the new instance's layout effect published, then the old
     instance's passive cleanup cleared the same key. The sync then had no visible source, and
     the next disconnect reset the hot set to that empty set, so after reconnect the shown chat
     was neither subscribed nor caught up until the visible set changed. - **Change.** Each workspace screen instance publishes under its own source id (workspace key
     plus an instance token) and clears only that id on unmount, key change, or sync replacement;
     ordinary re-renders publish the new ids without an empty step. The server-keyed focused
     agent and terminal are cleared on cleanup only while the store still holds the value this
     instance set. The surface (`AppSurfaceFrame`) renders the same element chain in both
     layouts, with both compact gestures disabled when wide, so a layout flip no longer remounts
     the routed screens. The hot set grows from 5 to 10 agents. A `[return-sync]
visible-sources agents=<short ids> sources=<n>` line is logged on native when the published
     sources change while the app is active. - **Edge cases.** The pinned sidebar still moves between the row (wide) and the surface
     (compact) and remounts on a flip; it holds no routed content. On web a disabled gesture
     detector restores the view's own `user-select` and `touch-action` and removes its pointer
     listeners, so desktop text selection and scrolling are unchanged. Content corners are as
     before: `both` when compact with chrome, the layout's content corners otherwise. - **Checks.** `packages/app/src/timeline/use-publish-visible-agent-ids.test.tsx` (remount
     under another parent in one commit, two instances on one key, no empty step on re-render,
     sync replacement), `packages/app/src/components/app-surface-frame.test.tsx` (routed content
     keeps one mount across compact flips, gesture flags), `viewed-timeline-sync.test.ts` written
     against `VIEWED_TIMELINE_HOT_AGENT_LIMIT`. - **Key files.** `packages/app/src/timeline/use-publish-visible-agent-ids.ts`,
     `packages/app/src/components/app-surface-frame.tsx`, `packages/app/src/app/_layout.tsx`,
     `packages/app/src/screens/workspace/workspace-screen.tsx`,
     `packages/app/src/timeline/viewed-timeline-sync.ts`, `docs/timeline-sync.md`.

151. **One braille spinner for every loading and running motion** — the owner's request on
     2026-11-21 ("not terminal-like") and his scope on 2026-11-25 ("이쁜것보다는 리소스 최적화가 더
     중요함 점자 로딩도 ssot화하고 daseo 전체에서"): the rotating status ring, the six-dot synced
     loader and the platform activity indicator are replaced by the subagents track's braille
     spinner (`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`, 100 ms a frame, static `⠿` under reduce motion or while hidden).
     Resource cost comes before looks. This amends delta 142's "The sidebar status loader and ring
     are untouched" and supersedes the ring of deltas 87 and 88.
     - **Where.** Sidebar workspace rows (running and loading), the project row's flat status
       glyph and its corner badge, the tab status mark and the tab agent icon badge (the spinner
       in the same knockout frame, now square like the rest of the theme), subagents track rows,
       the track header (`[⠹] Running 1/3  2min 13s`, spinner in the accent between `promptPath`
       brackets; the done line stays `[+] 3 subagents · done`; the header's accessible name drops
       the moving glyph: `Running 1/3`), the turn footer, and every `LoadingSpinner` (47 files;
       the box keeps the activity indicator's 20/36/n footprint and `progressbar` role). Left as
       they are: the block cursor (delta 73), the context-window meter (a real percentage), the
       volume meter (an audio level) and the startup shimmer (a skeleton). No lucide loader icon
       was in use.
     - **One source.** `components/braille-spinner/`: one frame table and period
       (`frames.ts`), one component with platform files, `RunningSpinner` for "an agent is
       running" in the running colour, and `LoadingSpinner` on top of it. Web and iOS share one JS
       timer (`clock.ts`, generalised from the track clock): 100 ms while a spinner is subscribed,
       1 s when only elapsed times are, none without subscribers or while the document is hidden.
       On web the timer writes the frame straight into each spinner's text node (no React render
       per tick). Android draws the 2 x 3 dots natively (`modules/daseo-braille-spinner`, replacing
       `daseo-status-ring`): D2Coding has no braille block. One process-wide ticker on the main
       looper wakes on 100 ms boundaries of `uptimeMillis` only while a spinner is spinning and
       visible (JS `spinning` = retained panel active and no reduce motion, plus view, ancestor
       and window visibility and attachment) and invalidates just those views; with none it posts
       nothing. No Android spinner runs on the JS clock. `native-contract.test.ts` pins the Kotlin
       frame masks and period to `frames.ts`. Every spinner on a platform shows the same frame.
     - **Removed:** `components/status-ring/` (ring, Reanimated and WAAPI clocks, the
       AnimatedVectorDrawable), `synced-loader*`, `utils/status-loader.ts`, the
       `data-daseo-round` exemption in `terminal-chrome.web.ts`.
     - **Measured 2026-11-25, web** (Playwright Chromium at 1440 x 1000, 6 running sidebar rows,
       an expanded track with one running row, 30 s of `Performance.getMetrics`; ring build →
       spinner build, two runs): task time 1.03 s → 0.86 / 1.09 s, script time 0.40 s →
       0.19 / 0.26 s, layouts 302 → 301 / 301, style recalculations 1,232 → 1,085 / 1,051. The
       spinner writes 249 text nodes in 3 s (8 spinners at 10 Hz) and 0 in 10 s with the document
       hidden (script 0.04 s).
     - **Measured 2026-11-25, phone (before only).** On the installed 0.5.160, cover screen,
       sidebar open with one running ring: process 30.4 CPU-s/min, RenderThread 27.1, main 1.9,
       7,642 frames with 0 janky. The after run on the profileable build of this change did not
       happen: the phone was in use and then in a pocket (cover display off during minute 2).
     - **Key files:** `packages/app/src/components/braille-spinner/`,
       `packages/app/modules/daseo-braille-spinner/`, `packages/app/src/components/ui/loading-spinner.tsx`,
       tests `clock.test.ts`, `frames.test.ts`, `native-contract.test.ts`,
       `subagents/track-presentation.test.ts`, `agent-stream/turn-footer.test.tsx`.

152. **A burst of `.git` writes no longer freezes the daemon; recovery notices outlive the
     cooldown** — on 2026-12-02 the desktop app killed the production daemon as unresponsive 6
     times (08:50 to 11:54 KST). Each time the daemon was alive at 100% CPU with a small heap,
     and a native sample of the 11:53 stall showed the main thread inside one timer callback
     looping over synchronous `realpath` and `lstat`. The trigger was the HYM push gate renaming
     about 196,000 `node_modules` files in and out of `~/ws/hym/.git/hym-gate-cache` (moved out of
     `.git` on the HYM side). The common git-dir observer prunes only `hooks`, `logs` and
     `objects`, and routed every other event through the realpath-aware path helpers, which
     resolve both the root and the event path: 22 + 6W realpath calls per event (W = workspaces on
     the repository), synchronously inside the observer's 10 ms batch timer.
     - **Fix.** `resolveRealpathAwareRoot` (`utils/path.ts`) resolves a root once; event paths are
       compared as strings against the root as given and its realpath, which are the two forms an
       observer reports. Workspace Git builds one batch view per observer batch (the common dir
       and each workspace's git dir, resolved once), drops every event no routing rule acts on
       before routing (paths outside `HEAD`, `index`, `config`, `info/exclude`, `config.worktree`,
       `packed-refs`, `refs/`, `reftable/` and the workspaces' private git dirs), and routes the
       rest by string prefix. The working-tree filter resolves its watch root, `.git` and ignored
       directories once per batch the same way. The refreshes triggered for refs, `HEAD`,
       `index`, config and excludes are unchanged.
     - **Measured** (5,000 events x 30 linked worktrees on a `/var` → `/private/var` symlinked
       temp root, one observer batch, the synchronous callback timed): 26,735 ms before; after,
       53 ms for gate-cache files, 55 ms for 5,000 remote refs, 59 ms for files inside the
       worktrees' private git dirs. Slicing the batch was not needed. The before CPU profile had
       `routePrivateGitDirEvent` 14.7 s and `refreshWorkingTreeIgnoresFromRepoMetadataEvents`
       10.5 s inclusive, almost all in native `realpath` and `lstat`.
     - **Stall log.** `event-loop-stall-watch.ts`: a 1 s unref'd timer that runs more than 5 s
       late logs one `event_loop_stall` warning (`stalledMs`, memory) as soon as the loop runs
       again. The 30 s `ws_runtime_metrics` flush never ran inside a stall, so today's kills left
       no line in the daemon log. It names no subsystem; the stalled callback is not cheaply known.
     - **Recovery notices.** 10 of 24 notices on 2026-12-02 hit the 10-minute cooldown and were
       dropped (`notice_skipped_cooldown`); an agent whose turn or wait the second restart cut
       sat idle and its parent's finish watcher never fired. Now the notice is deferred: merged
       with any notice already owed to the agent (lost waits add up, labels deduplicated, turn
       interrupted if either was, the earlier loss names the time), persisted under
       `deferredNotices` in `restart-recovery.json` and carried across starts like
       `recoveredAt`, and delivered by one unref'd timer per agent when its cooldown ends, or in
       the normal recovery pass of a later start. Still at most one automatic notice per agent
       per window. At delivery an archived, internal, missing or closed agent is dropped; an agent
       running a turn someone started meanwhile gets the notice when that turn ends if waits were
       lost, otherwise it is dropped. Logs: `restart_recovery.notice_deferred`, `notice_sent`,
       `notice_dropped` with `reason`.
     - **Key files:** `packages/server/src/utils/path.ts`,
       `packages/server/src/server/workspace-git-service.ts`,
       `packages/server/src/server/event-loop-stall-watch.ts`,
       `packages/server/src/server/websocket-server.ts`,
       `packages/server/src/server/agent/{restart-recovery,restart-recovery-runner}.ts`; tests
       `utils/path.test.ts`, `workspace-git-service.observation.test.ts`,
       `event-loop-stall-watch.test.ts`, `agent/restart-recovery.test.ts`.

153. **A History search and a large deletion under a watched root no longer stall the daemon**
     (delta 154) — after delta 153 two `event_loop_stall` lines remained on 0.5.165. 2026-12-02
     15:47: 9,043 ms while the Mac app's `fetch_agent_history_request` took 11,454 ms; a native
     sample had the main thread inside `node::sqlite::StatementSync::All` (pread-bound, the Mac
     was swapping). 2026-12-03 09:31: 16,231 ms after `rm -rf` of the HYM push gate's
     `.git/hym-gate-cache/install` (about 190,000 entries), with every main-thread sample in JS
     after a `readdir` resolved. 12 s of either kills the daemon (delta 126). - **History search.** `node:sqlite` is synchronous, and a query's keyword ranking and its 200
     snippets ran on the daemon's own connection: a 1–2 character token is a LIKE scan of all
     message text, so a cold or swapped page cache turned one search into seconds on the loop.
     Making the statements cheaper cannot bound cold I/O, so the reads moved to a worker
     thread (`history-search/history-query-worker.ts`, client `history-query-client.ts`) with
     its own read-only connection (`HistoryIndexStore.openReader`; WAL gives it committed
     state while the daemon's connection keeps every write). The worker ranks content,
     builds the snippets for the described rows, and builds the AI re-rank cards. It starts
     on the first query, ends after 5 idle minutes, and is restarted after a crash. Results
     are the same statements on the same file; the query worker's output is tested equal to
     the daemon's connection. - **Subtree removal.** `native-recursive.ts` removed a deleted directory by scanning the
     whole inventory for paths under it, once per removed directory: thousands of package
     directories x 160,000 files. It now walks the directory index (each tracked entry is
     listed in its parent's entry; an unknown directory is scanned from its topmost untracked
     ancestor and a re-scanned subtree is re-linked, so the walk reaches everything).
     `paths.collapse` (sort, then `slice().some()` per path) and the change-scope coverage
     check were O(n²) in scopes; both walk a path's ancestors against a set now
     (`paths.coveredBy`), as does the observation's per-event ignore check. One callback
     receives at most 5,000 events; a larger burst goes out in chunks with a turn of the loop
     between them, and close and ignore updates still stop delivery. - **Measured** (longest event-loop block, 10 ms ticker). History search on a copy of the live
     index (1,725 sessions, 53,390 messages), cold page cache: 1,048 ms → 6 ms; same rows, search
     time unchanged (about 1.1 s cold, 0.1–0.3 s warm). On a synthetic index of the same size:
     471 ms cold and 78–118 ms warm → 1–2 ms. Deleting a 190,000-entry tree under a watched root
     (`npm run measure:file-observer-subtree-delete`): 50,398 ms → 25 ms; through Workspace Git
     on a real repository's `.git`: 61,537 ms → 171 ms, and before the fix 107,741 files were
     still tracked 45 s later (after: the 8 git files that remain). Moving the same tree out in
     one rename: 53 ms. - **Key files:** `packages/server/src/server/history-search/{history-query-client,
history-query-worker,history-query-protocol,history-search-service,history-index-store}.ts`,
     `packages/server/src/server/file-observer/internal/{native-recursive,paths,observation}.ts`,
     scripts `measure-history-search-loop.ts`, `measure-file-observer-subtree-delete.ts`; tests
     `history-query-client.test.ts`, `file-observer/index.test.ts`,
     `file-observer/internal/{paths,observation}.test.ts`.

154. **The empty composer's prompt sits on the placeholder's line (phone); the sidebar "+" takes
     a real press** (delta 155) — the owner's report on 2026-12-05: "`$` and the input are offset
     when empty" and "the sidebar new-workspace + barely presses". - **Prompt.** Reproduced on the
     Fold 7 (0.5.167): with the input empty, `~$` sat about one line (about 16 dp) above
     "Message, @files, /commands"; on desktop web both start on the same y with line height 22.
     Delta 115 centred the native marker in `MIN_INPUT_HEIGHT` assuming the input centres its line
     in a 30 dp box, but the composer's input is the paste input (not React Native's TextInput),
     which sets no padding, gravity or font padding of its own, centres multiline text on Android,
     and measures an empty input by its placeholder. The input now draws its first line at the
     top (`textAlignVertical: top`, padding 0, `includeFontPadding: false`), the marker is
     top-aligned too, so the input's height no longer moves the line. The paste input never got
     the patched default font (delta 53), so typed text and placeholder were in the system face
     beside a D2Coding `$`; it now names the UI font, but on the Fold 7 (0.5.168) the placeholder is still drawn in the system face (typed text not checked), so the font half is open. Device check 0.5.168: `~$` top 1359 px, input top 1359 px with the placeholder showing (before: about one line apart). - **Sidebar "+".** The project row's "+" was
     a 24 px target that only took a press on the icon square: in a real-mouse test (Playwright,
     dev web) 2 of 7 presses opened New workspace (centre, and after the context menu); presses
     16 px above or below centre, 13 px left, and any 10–20 px drift failed (the row is a dnd-kit
     drag handle, 6 px activation). Now the hit box is the row's full 40 px height and 28 px wide
     on desktop (look unchanged), 40 x 40 on touch (Android delivers a touch only inside every
     ancestor, so the trailing actions stretch through the row padding instead of overhanging),
     and a mouse press on the "+" or kebab no longer starts a row drag: 7 of 7 after. The
     auto-create screen the "+" opens showed only a header until the workspace existed; it shows
     a braille spinner. - **Key files:** `packages/app/src/composer/input/input.tsx`,
     `packages/app/src/components/sidebar-workspace-list.tsx`,
     `packages/app/src/screens/new-workspace-screen.tsx`.

155. **The phone composer's placeholder is drawn in the interface font** (delta 156) — delta 155
     named D2Coding on the paste input, yet on the Fold 7 (0.5.168) the hint "Message, @files,
     /commands" was still in the system face beside a D2Coding `~$`. Typed text is styled per span
     from the attributed string; the native hint uses the EditText's base typeface, which did not
     become D2Coding on this device (cause inside the paste input or Samsung's font handling not
     isolated). The composer no longer passes `placeholder` to the native input; it draws the
     hint as a `Text` with the input's own style over the first line (the input is top-aligned
     with no padding since delta 155), `pointerEvents="none"`, and shows it only while both the
     composer's value and the native text are empty. The input keeps its accessibility label.
     Web keeps the native placeholder. - **Key files:** `packages/app/src/composer/input/input.tsx`.

156. **Escape interrupts on the second press; every interrupt names its cause in the chat**
     (delta 157) — the owner kept finding sessions "stopped for no reason": on 2026-12-06 01:35
     KST the daemon logged `Cancel request received` from the Mac app 20 s after a message was sent,
     one of 32 cancel requests in 8 days, none with a known source. A single Escape anywhere in
     the pane (focus scope `message-input` or `other`) interrupted with no confirmation. -
     **Double Escape.** The first Escape while the agent runs arms the interrupt for 2 s and the
     hint line's `interrupt` word turns into `esc again to interrupt` (accent); a second Escape
     inside the window interrupts. The window ending, the run ending, another agent, or the pane
     losing focus disarms. The pure unit is `composer/interrupt-arming.ts` (clock injected). The
     interrupt word, the send button while running, and the MCP tool stay one press; phones have
     no Escape. - **Escape another surface takes.** The global shortcut listener and the web
     overlay listener (menus, lightbox, modal sheets) are both window capture listeners, so an
     overlay's `stopImmediatePropagation` did not reliably keep Escape away from the interrupt
     binding: Escape that closed a menu also interrupted. The dispatcher now leaves Escape to an
     open web overlay; an Escape the open autocomplete takes neither arms nor counts and clears
     an armed interrupt; IME composition was already skipped. - **Source on the wire.**
     `cancel_agent_request` gains an optional `source` (an open string: `escape`, `button`,
     `voice`, `tool`, `other`; normalized after validation in `protocol/agent-interrupt.ts`).
     The daemon logs it as a structured field (`source: "unknown"` from older clients). - **The
     line in the chat.** When a client or the MCP tool interrupts and the turn ends canceled,
     the daemon appends one marker row: an assistant row with empty text, `turnOutcome:
"canceled"`, and `interrupt: { source }`; the app shows it as a muted system line
     `interrupted (esc)` / `(button)` / `(voice)` / `(tool)` / `(other)` / `interrupted`. It is
     a timeline row, so a reload or another device shows it. A new item type would make an
     older app reject the whole timeline page; an older app already reads an empty canceled
     assistant row as "mark this turn's answer canceled" and shows nothing. The daemon's own
     cancels before reload, replace, or rewind add no marker. The marker row is never merged
     into the answer before it, and the last-answer pick (`lastAssistantRun`) skips an empty
     run, so a parent's finished notice still quotes the real answer. - **Key files:**
     `packages/app/src/composer/{interrupt-arming,index,actions,hint-line}.ts(x)`,
     `packages/app/src/hooks/use-keyboard-shortcuts.ts`, `packages/app/src/types/stream.ts`,
     `packages/protocol/src/{agent-interrupt,messages,agent-types,wait-noted}.ts`,
     `packages/server/src/server/agent/{agent-manager,lifecycle-command,timeline-projection}.ts`,
     `packages/server/src/server/session.ts`.

157. **Coupang opens instead of its block page: Daseo tabs, and product and search links on the
     phone** (delta 158) — the owner's report on 2026-12-06: Coupang links from
     agents ended on "요청하신 페이지의 사용권한이 없습니다", and agents' browser tabs were blocked too.
     - **Daseo browser tabs.** A product page in a Daseo tab with Electron's user agent was 403;
       the same tab with a plain Chrome user agent set through `browser_resize` was 200 (lead,
       2026-12-06). Delta 81 keeps Electron's user agent for every other site. `CHROME_IDENTITY_DOMAINS`
       lists the sites (today `coupang.com` and its subdomains). A tab whose main frame is on one
       presents Chrome's reduced desktop user agent for the same engine
       (`Chrome/<major>.0.0.0`, no `Daseo`/`Electron` tokens) and client hints with the
       `Google Chrome` brand in Chromium's seeded order, in the headers and in `navigator.userAgent`
       and `navigator.userAgentData`. Two parts, because neither covers everything alone: the
       profile session's one `onBeforeSendHeaders` listener (delta 65) rewrites the headers
       synchronously, so a new tab's very first request already carries them; a CDP
       `Emulation.setUserAgentOverride` per tab, set from main-frame navigation events from the
       moment the WebContents exists (`web-contents-created`), gives the page the same values. A
       tab's own document follows its URL alone. Its other requests follow the tab, and a request
       without a tab (service worker) follows its URL. Leaving a listed site removes the override at
       navigation start; that lands after the next site's document request has already taken the
       override's user agent (measured), so the listener puts the profile's own user agent back on
       any unclaimed request that still carries the Chrome one. `browser_resize` emulation wins:
       while it is on, this feature sends nothing; clearing it lets the tab's site decide again.
     - **Measured** in a bare Electron 44.11.6 with the compiled modules wired as `main.ts` does,
       9 Coupang page loads in total: a fresh tab's first request to the home page and to a product
       page carried the Chrome identity; the CDP override landed 65 ms after navigation start, 300 ms
       before commit; `navigator` read Chrome at dom-ready. The home page and then a product page in
       the same tab loaded the real product ("힘내바 초코 스니커즈, 480g, 1개", buy buttons). No
       Coupang request carried the Electron user agent. A fresh profile that went straight to a
       product page got 200 first, then the block page after the page's own reload. This is the
       cold-profile behaviour real Chrome shows as well (next point). Example.com in the same tab
       and a new window on iana.org kept the Electron identity in the header and `navigator`. An
       explicit iPhone user agent stayed in force on Coupang.
     - **Links clicked on the Mac: removed on 2026-12-24.** Until 0.5.197 the opener looked for the
       clicked tab and, when it showed the block page (title `쿠팡!`), sent it to the Coupang home
       page and back with one AppleScript. That passed the block in cold Chrome profiles in early
       December. By 2026-12-24 every product page on the office line stayed 403 after the round
       trip, so it only made the tab jump back and forth, and the owner asked for that to stop.
     - **Links clicked on the Mac go to the signed-in Chrome profile (2026-12-31).** Chrome history:
       signed out, every product page was 403; seconds after sign-in the same page was 200 (12-24
       09:29, 12-31 14:49), and 403 again once the sign-in had lapsed (12-28). A link otherwise lands
       in the profile whose window was used last, and only `Default` is signed in, so `openWebUrl`
       opens Coupang links with `--profile-directory=Default`. When that fails the link opens in the
       default browser like any other. Key file: `packages/desktop/src/features/opener.ts`.
     - **Phone search and product links.** The Coupang app (9.5.3) takes only `link.coupang.com`
       among https links. The share link opens a list headed "고객님을 위한 상품", not the product.
       `toAndroidAppUrl` now gives the app its own links. A search page (`/np/search` on
       `coupang.com`/`www`, `/nm/search` on `m`) becomes `coupang://search?q=<words>`, with
       `q` read from the raw query (`+` as space), decoded and re-encoded; a missing, blank or
       malformed `q` leaves the URL as it is. Filters, sorting and page are dropped. A product page
       becomes `coupang://product?pId=<id>` with all-digit `itemId` and `vendorItemId`. Found in the
       app's dex strings on the 4th of up to 8 adb tries; `detail?productId=`,
       `detail?coupangSrl=` and `product?productId=` open the home screen, and the
       `coupang://deeplink/...` paths take no BROWSABLE intent. On the Fold 7, the strings the code
       produces for two searches (one with a space) opened `SearchRedesignActivity` with the words
       in the box, and the one for product 6500589649 with its 골드 option opened
       `ProductDetailActivity` (its text was not read). The hand-written tries opened product
       7335597976 with its title, 바로구매 and 장바구니 담기, and 6500589649 with "색상 화이트"
       selected for its 화이트 option. `openExternalUrl` still refuses
       non-web input; the browser fallback keeps the original https URL.
     - **Not verified:** the change inside the packaged app (needs a release) and on the owner's
       own taps; the phone's Chrome is still blocked (cause unknown), which the app route avoids.
     - **Key files:** `packages/desktop/src/features/browser-automation/site-identity.ts`,
       `device-emulation.ts` (`applyUserAgentOverride`), `ipc.ts`
       (`preparePaseoBrowserSiteIdentity`), `packages/desktop/src/features/browser-profile.ts`
       (`browserProfileRequestHeaders`, product brand in `chromiumBrandVersionList`),
       `packages/desktop/src/main.ts`, `packages/app/src/utils/android-app-links.ts`, with tests in
       `site-identity.test.ts`, `browser-profile.test.ts`,
       `android-app-links.test.ts`, `open-external-url.test.ts`. Desktop changes need a Mac
       release; the phone change needs an APK.

158. **The phone composer is empty and one line tall after a send** (delta 159) — the owner's
     third report of this family on 2026-12-06 (Fold 7, 0.5.171): after a long typed or dictated
     prompt was sent, the input stayed at the prompt's height. Not reproduced on a device; the
     cause below is the best-supported one. The native input is uncontrolled and its height is
     whatever Fabric measures. A send cleared it with one replace command, which ReactEditText
     drops when its event count is stale, and an accepted command sets text without the watcher
     that asks Yoga to measure again; delta 96 re-sends on a recognised late IME event but never
     confirms the field is empty. Ports upstream #4946 (`0e8a71a5f`) as restored in `e3e96b6b6`
     into the native leaf: - **Per-edit render.** The leaf renders again after every edit, so
     `defaultValue` carries the current text and Fabric measures the input again. Upstream
     measured an emptied Android composer at 649 px before and 217 px after (Gboard
     hold-to-delete). The written value is exactly the current text: an equal text keeps the IME
     composing span, so Korean composition is not ended. - **Reset on a clear.** When the
     composer empties a native input that holds text (send, queued send after its durable write,
     slash command, a draft switch to an empty draft), the leaf's `reset()` swaps the input for a
     new empty one through a leaf-level `key`. Focus is carried by the new input's `autoFocus`:
     Fabric runs view commands before mount items, so a focus command sent with the swap is lost.
     A change event from the input being replaced is dropped (it can only be the IME's late
     commit of the sent text), and the delta 96 guard is cleared after a reset: the new input
     never reports the empty text that used to settle it, and a guard left pending threw away
     the same prompt pasted again. Every non-empty replacement, and a clear where `reset` is
     unavailable, keeps the delta 18/96 command and guard. Preserve-and-lock does not clear and
     is untouched. Dictation keeps its own remount
     (the composer's `inputGeneration` key, delta 18): it needs the transcript as initial text,
     the cursor at the end, and a refocus after the remount, which that path has shown on the
     device; the send reset needs only empty text and carried focus, which the leaf owns without
     waiting for the parent's `value` prop. The two keys sit on different elements and do not
     compete: a dictation remount mounts a fresh leaf. - **Phone log.** 500 ms after each native
     clear, `[composer-clear]` logs the text length the leaf holds, the last content-size height,
     whether the reset ran, and whether the input instance changed, for `phone_logs`. Web and
     Electron keep their input (the handle's `reset` is native only). - **Device check (2026-12-08 03:00, Fold 7 folded, Samsung
     Keyboard, 40-line prompt typed with `adb shell input text` or cut and pasted):** the
     symptom did not reproduce on 0.5.171: 0 of 5 sends (plus one send tapped in the same
     command as the typing) left the input tall; each went from 707 px with 1,570-1,668
     characters to 68 px and empty within 3 s. On 0.5.172 (installed on the phone that night)
     all 13 sends of the same kinds also ended at 68 px and empty, the keyboard stayed up, the
     next character landed in the field, and the placeholder came back. The fix is therefore
     unverified against the owner's symptom, which may need real IME typing or dictation. One
     0.5.172 run sent a garbled prompt (6,516 characters: every typed character doubled and
     interleaved, the block twice) after a run whose field read empty in `uiautomator` while
     holding text; 12 later runs of the same sequence were clean, so the cause (the per-edit
     render, or injected input racing) is open. `phone_logs` held one `[composer-clear]` line
     (`native text length 0, content height 21.3, reset ran, input remounted`) for 14 sends,
     so later sends did not reach the logged native-clear branch. (Delta 178: the text itself was
     clearing, 19 of 19 emulator sends on 0.5.193; the log line was cancelled whenever the
     focus callback changed identity, and the prompt that seemed to stay was the composer stranded
     at the open-keyboard offset.) - **A replacement
     renders too (2026-12-27).** Text written on the Mac showed one update behind in a chat open on
     the phone until its input was tapped (Fold 7, 0.5.204): a synced draft renders the composer
     first and sends its replace command from an effect, and since the per-edit render that first
     render carries the old text as `defaultValue`. Fabric runs the command before the render's
     mount items, so the old text landed last. `replaceText` now renders the leaf again. The draft
     itself was always right. - **Key
     files:** `packages/app/src/components/ui/text-input/{text-input.tsx,types.ts}`,
     `packages/app/src/composer/input/input.tsx`, test `text-input.native.test.tsx`.

159. **Agents hold at most 20 open browser tabs per workspace; agent-tab auto-close is on**
     (delta 160) — on 2026-12-08 one workspace's agents opened 46 tabs in 10 minutes (48 open at
     once, shop storefront pages). Daseo's renderers went from the usual 2-3 processes
     (0.7-1.2 GB) to 11-12 (5.9-7.1 GB), the GPU process from 0.3 to 1.3-1.9 GB, and the 24 GB
     Mac froze for 7 minutes until it was power-cycled. Nothing limited how many tabs agents kept
     open, and delta 98's auto-close was still rehearsing: turning it `on` was approved on
     2026-11-20, but main's cached settings document was written back over the edited file the
     same afternoon, so it stayed `rehearse` for 18 days (76 `would close` tabs that day, up to
     590 idle hours).
     - **Rule.** An agent's `browser_new_tab` is refused when its workspace already holds
       `browser.maxAgentTabsPerWorkspace` (default 20, whole number from 1; file-only, no UI)
       open tabs that delta 98 provenance says an agent opened and no person has seen or used,
       in any lifecycle state (throttled, frozen, and discarded tabs count). Not counted: agent
       tabs a person has looked at (they are never auto-closed, so in a long-lived workspace
       they pile up for weeks and would hold the limit for good, and closing them would take
       pages from the owner), tabs a person opened (the phone's remote open, reopening from
       Recently closed), and tabs of unknown origin. The limit is for bursts of unseen
       background tabs. The default is 20, not the first build's 8 (David-Daniel 2026-12-08):
       sub-agents share their lead's workspace, so five parallel lanes with a few tabs each need
       more than 8; accepted cost: about 20 heavy storefront tabs can still take several GB on the
       24 GB Mac. A request
       without an agent id (the phone) and a person's open in the app are never refused. Other
       workspaces are not counted.
     - **Refusal.** A `browser_denied` error, not retryable as is, that gives the count and the
       limit, says to close the tabs it no longer needs with `browser_close_tab` and retry, and
       lists the workspace's unseen agent-opened tabs with id, host, and age ("opened 42 min
       ago"), the caller's own first (oldest first), naming the agent of each other tab. It says
       another agent's tab may be closed when that agent has finished or the tab is older than
       30 minutes: an idle agent's unseen tabs stay for 24 hours, an archived one's marked tabs
       for the 6-hour grace (delta 175; unmarked ones close within about a minute), and the
       caller cannot see the other agent's state. An existing error
       code on an existing call, so no protocol change. `browser_new_tab`'s description states
       the limit.
     - **Concurrency.** The app's handler reads the limit from main
       (`paseo:browser:agent-tab-limit`; the app's own default 20 when main cannot read its
       settings), then counts and records the new tab's provenance with no await in between, so
       two concurrent opens at one free slot cannot both pass. The provenance is recorded with
       the layout tab, before registration, and forgotten when the open fails.
     - **Auto-close on.** The default of `browser.autoCloseAgentTabs` is `on`. A settings file
       that still holds `rehearse` is moved to `on` once at load (migration flag
       `agentTabAutoCloseOnApplied`) and written back at once; `off` stays `off`, and a
       `rehearse` set after the migration ran stays.
     - **Checks.** `handler.test.ts` (the 21st agent tab refused and nothing opened, closing one
       frees a slot, a person's open never refused and not counted, seen agent tabs not counted
       or listed and marking one of 20 seen frees a slot, another workspace not counted, two concurrent opens at one slot, the limit setting and the list order) and
       `desktop-settings.test.ts` (fresh install `on`, `rehearse` migrated and written once,
       `off` kept, limit default and validation). The desktop browser E2E opens at most two
       agent tabs per workspace and is unchanged.
     - **Shipped** in 0.5.174 (2026-12-08), Mac only from ebdfb4e7, staged for the idle swap;
       0.5.173 was cut with the first default of 8 and never shipped. Android has no change
       here and stays at the 0.5.172 APK.
     - **Key files:** `packages/app/src/desktop/browser/automation/handler.ts`,
       `packages/app/src/desktop/browser/provenance/state.ts`, `packages/app/src/desktop/host.ts`,
       `packages/desktop/src/{main,preload}.ts`, `packages/desktop/src/settings/desktop-settings.ts`,
       `packages/server/src/server/browser-tools/tools.ts`.
160. **A closed or unloaded agent gives its timeline rows back to the daemon heap; the
     browser broker forgets tabs that are gone** (delta 161) — on 2026-12-09 the 0.5.174 daemon
     went from about 0.2 GB of heap to 2.2-2.5 GB during one agent's browser burst (01:36-02:03
     KST, up to 2,168 `browser.automation.execute.response` per 30 s) and stayed at 1.33-1.49 GB
     from 03:00 to 07:00 with no browser traffic, logging `daemon_heap_high` every 30 s. That
     agent's committed timeline was 35,871 rows, 884 MB on disk (11,436 `codemode` calls carrying
     758 MB of output, 10,921 `browser_evaluate`).
     - **Cause.** Two copies of an agent's rows outlived it. The durable timeline store cached
       every committed row of every agent it had read and dropped the cache only on agent
       delete; and closing an agent (unlike an idle unload or an archive) kept its in-memory
       timeline, which `timelineStats` did not count because the agent is no longer loaded. The
       browser-tools path itself holds nothing: an isolated daemon answering 3,000 browser tool
       calls from 4 agents (400 KB screenshots, 40 KB snapshots) peaked at 1,074 MB heap before
       GC and was back at 167 MB after forced GC (173 MB before).
     - **Timeline store.** `retainAgent` (called when the manager registers an agent) keeps a
       loaded agent's rows cached whatever their size; `releaseAgent` (idle unload and close)
       drops them after the agent's queued writes settle. Timelines read for agents that are not
       loaded share a budget of about 256 MB (estimated as characters of the rows' JSON, option
       `maxCachedChars`), least recently used out first. The most recently used one stays even
       when it alone is over the budget, so paging a large archived timeline does not reload it
       per page, and goes 60 s after its last use (`oversizedIdleMs`). Evicting is safe at any
       time: every committed row is on disk before its write settles.
     - **Agent manager.** On close, once in-flight timeline writes settle, the in-memory
       timeline is dropped when a durable store exists, and a reopen seeds from disk as after an
       idle unload. Without a durable store a closed agent keeps it, as before.
     - **Browser broker.** The tab-to-host map forgets a tab when the host reports a
       `tab_closed` event, when the tab's own host answers a command on it with
       `browser_tab_closed` or `browser_tab_not_found`, and when an unscoped `list_tabs` (no
       workspace) from that host leaves it out; a workspace-scoped list removes nothing, since it
       is not the host's whole list. A disconnected host's tabs are remembered 30 minutes for its
       reconnect (`strandedTabTtlMs`), then forgotten, so such a tab answers like any unknown tab.
       A host answer that fails the daemon's WebSocket validation is handed to the broker, which
       fails the waiting command at once with "Browser automation response is invalid: …"
       instead of a 15 s timeout. No protocol change.
     - **Metrics.** `timelineStats.durableCache` in the 30 s runtime metrics line gives
       `cachedAgents`, `retainedAgents`, and `cachedChars`.
     - **Measured.** One agent with 4,000 rows of 70 KB, then closed, forced GC: old code
       58 → 333 → 333 MB (276 MB retained); new code 58 → 333 → 59 MB. Paging the 884 MB
       timeline (an APFS clone, 10 pages of 50): first page 4,715 and 4,014 ms old vs 4,013 and
       3,696 ms new, later pages about 155 ms both; heap 787 MB while paging, and 3.5 s after the
       last page (idle set to 3 s for the measurement) 787 MB old vs 56 MB new. Single runs on the
       loaded Mac varied from 3.7 to 27 s for the first page.
     - **Checks.** `agent-manager.durable-timeline-release.test.ts` (release and reload from
       disk; close and idle unload leave no cached agent, both fail on the old manager with
       "expected 1 to be 0"; a closed agent reopens with the same epoch and rows; the size
       budget, the retained agent, the oversized timeline's idle expiry),
       `browser-tools/broker-affinity-cleanup.test.ts` (tab_closed event, tab-gone error,
       unscoped list, stranded expiry, invalid answer), and
       `websocket-server.browser-tools.test.ts` (an invalid answer over the real WebSocket fails
       at once; it waited out the timeout before). That file's storage stub also gained
       `onRecordChanged`: every test in it had failed since delta 139 called it.
     - **Shipped** in 0.5.175 (2026-12-09), Mac only from 7a13eb6c, staged for the idle swap
       (activation script `~/.paseo/activate-daseo-0.5.175.sh`, predecessor 0.5.174). Android has
       no change here and stays at the 0.5.172 APK.
     - **Key files:** `packages/server/src/server/agent/file-backed-agent-timeline-store.ts`,
       `packages/server/src/server/agent/timeline-row-files.ts`,
       `packages/server/src/server/agent/agent-timeline-store-types.ts`,
       `packages/server/src/server/agent/agent-manager.ts`,
       `packages/server/src/server/browser-tools/broker.ts`,
       `packages/server/src/server/websocket-server.ts`.
161. **A settings-scope provider refresh reloads the workspace snapshots it empties** (delta 162)
     — on 2026-12-11 switching Opus Only Mode from the menu bar (pi-local live policy sync, a
     reload followed by a cwd-less `refresh_providers_snapshot` for Pi) left every open and new
     composer on "Loading..." for 40 s and more: `refreshSettingsSnapshot` clears the provider in
     every cwd snapshot and pushes that, but reloaded only the global one. Clients keep pushed
     snapshots without re-reading (replica query, `staleTime: Infinity`), so a workspace stayed
     empty until its model selector was opened or something read that cwd. The refresh now warms
     every workspace snapshot it cleared after the global reload. pi-local also stopped sending
     the refresh when the reload alone fixes the policy (pi-local 4a47981).
     - **Shipped** in 0.5.176 (2026-12-11), Mac only from 52629379, staged for the idle swap
       (predecessor 0.5.175); 0.5.177 superseded it before activation and carries this delta to
       the Mac. Android has no change here and stays at the 0.5.172 APK.
     - **Key files:** `packages/server/src/server/agent/provider-snapshot-manager.ts` (+ test
       "settings refresh reloads the workspace snapshots it emptied").
162. **Cmd+[ / Cmd+] walk every visible workspace** (delta 163) — on 2026-12-11 David-Daniel
     found Cmd+] wrapping back to the top after the ninth sidebar row. Relative navigation read
     the same list as Cmd+1-9, which `buildSidebarShortcutSections` capped at nine. The list now
     holds every workspace of the expanded sections in sidebar order; only the number badges and
     Cmd+1-9 stop at nine. Collapsed sections are still skipped.
     - **Shipped** in 0.5.176 with delta 162 (Mac only), reaching the Mac through 0.5.177, which
       superseded 0.5.176 before activation. The phone has no Cmd shortcuts, so the 0.5.172 APK
       stays.
     - **Key files:** `packages/app/src/utils/sidebar-shortcuts.ts` (+ test "numbers only the
       first 9 but keeps every workspace for relative navigation").

163. **Closing a browser tab no longer opens a browser profile** (delta 179) — on 2026-12-22 new
     tabs crashed at once (renderer exit code 6, `spawn EBADF`) after the app had run for 3.9 days:
     it held 11,810 open files, about 18 to 20 for each of some 640 closed tabs.
     - **Cause.** Upstream #2089 moved every tab to the shared `persist:paseo-browser` profile and,
       on tab close, cleared the tab's old per-tab profile (COMPAT browserProfile, due 2027-01-15).
       `session.fromPartition("persist:paseo-browser-<id>")` creates a profile that does not exist,
       and Electron keeps every profile open until the app quits. "Clear browser data" did the same
       for each tab it knew.
     - **Fix.** The shim is gone from the desktop main process. The app still passes tab ids to
       `clearProfile` and the registry keeps `hasBrowserInOtherHostWindow`, both unused by us, so
       upstream cherry-picks around them still apply.
     - **Leftovers.** 10,517 per-tab profile folders (about 2.5 GB, created 2026-08 to 2026-12) held
       no cookie, IndexedDB or local storage row; they are deleted by hand with this release. Do not
       add a `fromPartition` call with a per-tab name.
     - **Key files:** `packages/desktop/src/main.ts`, `packages/desktop/src/features/browser-profile.ts`.

164. **The background line shows evidence, not a spinner** (delta 180) — on 2026-12-23
     David-Daniel could not tell from `Waiting in background · <label>` whether a script or deploy
     moved or was stuck. Of 53 times he had asked in ten weeks, 36 were about subagents, and in 19
     the work was in fact dead, blocked, idle, or finished and unreported. - **What shows.** The line under a finished turn reads `<label> 4/7 · 3min 12s · 8s ago <last
output>` and opens to all waits. Words are English in every locale; labels and output stay as
     they are. States come from timestamps in the app, so passing time needs no message: moving,
     working (CPU or repeats only), same output (5 min, 15 min inside a reported stage), no change
     (5 min), a timed sleep's countdown, not checked (host offline, or nobody looked for 90 s),
     lost. Only the first two and the countdown spin. Subagent rows add the last action, its age,
     and plan steps; one without any sign for 10 min turns to the warning colour. One
     line shows the wait that needs a look first (lost, no change, same output), and a deliberate
     timer only when nothing else waits. - **Why no percentage or ETA from past runs.** A backtest of 2,536 runs: a bar at 50% meant 14
     to 95% real, and 59% of runs reached 100% before they ended. A number shows only when the
     work counts itself. - **Where the facts come from.** pi-local's `wait_for` publishes them with
     `ctx.ui.setStatus("wait_for", <JSON>)` (its README, "Progress facts"): last change, last
     output, last sign of life, latest line, and what a command reports in a
     `::progress done=4 total=7 stage=building` line. They are three separate times because a
     wasted scan ran 21 min at 99.6% CPU and a broken check printed `parse-error` for 25 min. - **Traps.** Progress travels as the manager event `agent_progress`, never `agent_state`: a
     report about a wait must not touch `updatedAt`, the idle unloader's clock (delta 33), or the
     20-minute silence notice (delta 54). `backgroundWaits` can now be present with `pending: 0`
     and `lost` entries, so test `pending`, not the object. Lost waits clear when the next turn
     starts. - **Plan steps** are the checkboxes of the file named in `Implement the plan at <path>` (with
     `Lane: X`, `progress-X.md` beside it), read only under `~/.pi/agent/plans`; without a plan
     file, the agent's task list. - **Key files:** `packages/app/src/background-progress/`, `packages/app/src/subagents/`,
     `packages/server/src/server/agent/{work-pulse,plan-steps,lost-background-waits}.ts`,
     `providers/pi/wait-status.ts`, `packages/protocol/src/messages.ts`.

## Local reliability contracts

- The generated WS outbound validator must accept every `AgentAttachmentSchema` branch, including
  the `.transform()`-wrapped text attachment. zod-aot 0.20.4 dropped transformed members from the
  generated discriminator dispatch, so any timeline page holding a browser-element, workspace-file,
  PR-context or chat-history attachment failed validation and took the whole page with it. The pin
  stays at or above 0.20.5 and `packages/protocol/tests/validation/ws-outbound.test.ts` covers both
  the compiler behaviour and every attachment branch on real timeline messages.
- Compaction progress never becomes permanent scrollback. The provider closes an open compaction on
  a second start, a terminal turn, and process exit; the daemon closes rows still marked `loading`
  when it seeds a timeline from durable storage; the app closes only the rows owned by the turn that
  ends and renders only terminal rows, showing a live compaction as turn-footer status instead. A
  terminal row carries `outcome` (`failed`/`canceled`, absent for success) while the wire `status`
  stays `loading | completed`, so an interrupted compaction stops reading as a successful one without
  breaking an older app. This is the fix for a Mac that halted mid-compaction leaving "압축하는 중"
  on screen indefinitely. See [docs/timeline-sync.md](docs/timeline-sync.md#compaction-progress-is-not-history).
- A manual `/compact` is visible for its whole duration and does not reject the next prompt. The
  turn footer mounts on an active compaction even with no foreground turn, so the spinner, the
  "압축하는 중" label, and the compaction's own elapsed clock stay on screen; the completed marker
  then carries the duration. Pi rejects a prompt outright while it compacts, so the daemon parks it
  in a single slot and sends it at `compaction_end` — including a failed or canceled one, because Pi
  is idle again either way. `startTurn` still returns its turn id immediately, so the daemon opens
  the turn and records the submitted prompt as usual: the user's row clears "보내는 중" and reads as
  an ordinary sent message while the footer shows "압축하는 중". There is no queued state. Turn
  cancellation and process exit clear the slot through their existing terminal paths. Key files:
  `packages/app/src/agent-stream/view.tsx`, `packages/app/src/types/stream.ts`, and
  `packages/server/src/server/agent/providers/pi/agent.ts`.
- Transcript file links open the file the agent named. Reads through the file explorer service may
  leave the workspace root as long as they stay under the daemon user's home directory or the OS temp
  directory (`~/.pi/agent/plans/…`, `~/brain/…`, `/tmp/…`); a symlink or path into anything else
  is still refused, and every write, rename, create, and delete stays confined to the workspace
  root. Outside paths are echoed back in absolute form. On the app side, inline-code tokens may
  contain spaces when they still read as one path (`docs/최종 보고서.md`, never a command line),
  document/data/media extensions link like source files and any short extension counts once a
  directory is named, and a directory-qualified relative path that the gitignore-aware suffix
  search cannot find (`tmp/report.md`, `.secrets/x.env`) opens directly instead of toasting "no
  file found". A genuinely missing file shows "파일을 찾을 수 없습니다: <path>" in the file pane rather
  than a raw ENOENT. Relay/mobile clients share this read scope: a phone with the E2E key can read
  the same home files the agent already can. Key files:
  `packages/server/src/server/file-explorer/service.ts`,
  `packages/app/src/assistant-file-links/{parse,resolver}.ts`, `packages/app/src/file-pane/pane.tsx`.
- One prompt is one row even when a provider forgets it. A respawned Pi process re-delivers the
  running prompt as a fresh user message with only its own entry id; the daemon absorbs that echo
  into the unacknowledged submitted row it duplicates instead of appending a second row after the
  response, which is what made a sent message appear to slide down the transcript. Pi pairs a
  delivered mid-turn entry with its steer by text, never by queue position alone: a wait_for wake
  delivered between a steer and its entry used to take the steer's identity, so the user's row
  jumped up to the wake, the wake boundary vanished, and the steer was recorded again below
  (delta 152, 2026-11-27). Submitted rows
  awaiting delivery are marked in the transcript rather than looking already delivered. Key files:
  `packages/server/src/server/agent/{agent-manager,agent-timeline-store}.ts` and
  `packages/app/src/components/message.tsx`.
- A turn started by a Paseo system prompt (subagent finish/error/permission/close notification,
  schedule fire) begins at a visible boundary row. The daemon records the provider's echo of the
  `<paseo-system>` envelope as a `user_message` with `origin: "system"` on live stream, history
  rebuild, and import, instead of dropping it, and absorbs a same-turn re-delivery. System prompts
  have no submitted row, so the echo is the only source. The app renders the row as a divider with
  what triggered the turn and when, body folded until tapped; it starts a turn for folding and page
  alignment and never groups with user bubbles. Titles, the prompt outline, submitted-prompt
  lookups, `get_agent_activity`, fork chat history, and `lastUserMessageAt` skip system rows, and
  the agent still receives the same prompt text. Sessions recorded before this have no such rows.
  Key files: `packages/server/src/server/agent/{agent-prompt,agent-manager,activity-curator}.ts`
  and `packages/app/src/agent-stream/system-notification{,-row}.ts{,x}`.
- A page of older history that fails to load is remembered by its cursor. Returning to the history
  start does not silently re-request it; the history-start slot offers an explicit Retry instead,
  and the block clears as soon as the start cursor moves or a retry succeeds. Key files:
  `packages/app/src/hooks/use-load-older-agent-history.ts` and
  `packages/app/src/agent-stream/older-history-error-row.tsx`.
- Opening a session folds a long last turn at once. The client folds only turns whose user message
  is on screen, so projected `tail` and `before` pages that would open mid-turn extend back to the
  nearest non-steering user message, at most 400 extra entries; past that cap the page keeps its
  normal size and its leading slice stays open. `after` pages and canonical projection are unchanged.
  The daemon projects from the full timeline whenever the control page cannot reach that
  boundary. Key files: `packages/server/src/server/agent/timeline-projection.ts` and
  `packages/server/src/server/session.ts`.
- Advisor, committee and handoff skills are manual-only in the bundled source. Startup skill
  synchronization must retain `disable-model-invocation: true`; editing installed mirrors is not
  a durable customization.
- Transient catalog startup failures (SQLite lock, connection reset/refused, RPC deadline) get
  one read-triggered recovery after a one-second cooldown. Auth/model errors do not auto-retry;
  healthy catalogs and running agents are not reset.
- Daily retry schedules can use the daemon-local `schedule-retry-policies.json` sidecar:
  `{ "version": 1, "retries": { "bbbbbbbb": { "sourceScheduleId": "aaaaaaaa", "timezone": "Asia/Seoul" } } }`.
  The source must be a daily fixed-time cron. The daemon checks the local calendar day before
  starting a model: successful output, a running/inactive source, a not-yet-due source or an
  already-attempted retry skips execution with a recorded reason. Failed/empty/missed due runs
  permit one retry. Missing sources or malformed policy fail visibly without starting a model.
  Existing schedules without a policy keep their behavior; this is not a workflow engine.

## Upstream adoption policy

The last full upstream merge was 2026-08-16 (`4748aad10`). Daseo's timeline, replica cache,
Explorer, mobile keyboard/composer, and popup ownership have since diverged on purpose, so a
whole-branch merge is no longer possible without discarding fork deltas. Judge each upstream
commit by, in order: does it fix a problem Daseo actually has; has Daseo already solved it its
own way; is the root cause the same, not just the symptom; does it keep Daseo's current
workspace, browser, composer, and model-selection behavior; can the needed part be taken
without dragging in a new platform. Prefer `git cherry-pick -x` when the commit applies; hand-port
with the upstream hash in the commit body when it does not. Never resolve a conflict by taking
upstream wholesale.

Adopted since the last merge (upstream PR → Daseo commit subject):

- #4208 disable repository `core.fsmonitor` in daemon git commands (cherry-pick).
- #3909 forward-compatible `desktop-settings.json` (cherry-pick).
- #4283 reject pending Codex app-server requests on dispose (cherry-pick).
- #4068 stop reporting new agent work as "reopened" (cherry-pick).
- #4008 Pi RPC deadline 30s → 60s, `params.rpcTimeoutMs`, phase-attributed timeout errors
  (hand-port, Pi + JSONL transport only; OMP part not carried).
- 11e76f665 resume agents cleanly after a failed turn (hand-port).
- #4332 preserve unchanged provider registry/client/catalog state across config reloads
  (hand-port without plugin providers).
- #4170 completion timestamps for turns without a visible prompt (hand-port adapted to
  Daseo's user-message turn boundaries).
- #4228 react-native-unistyles web registry leak patch (patch + postinstall entry only).
- #4066 readable Paseo tool-call details (cherry-pick; real-Codex e2e not carried).
- #4032, #4049, #4064, #4161 zoomable image previews, Android lightbox gestures, gesture
  stabilization, Escape-first overlay dismissal (cherry-picks; Daseo-local
  `components/ui/icon-button-chrome.ts` provides the small toolbar chrome).
- #4107 fullscreen Mermaid viewer on web (cherry-pick).
- #4048 keep daemon alive when JSONL RPC stdin hits EPIPE (cherry-pick).
- #4742 keep incomplete Markdown formatted while streaming (hand-port; Daseo message.tsx keeps
  its collapsed-work structure).

Reviewed and deliberately not adopted: #4353 (reload ordering change targets Codex's exclusive
session writer; Daseo reloads only on user refresh and voice mode), #4190 / 140b0bb71 / #3907
/ #3975 / #4210 / #4033 (assume upstream's timeline, replica-cache, and navigation
architecture), #4044 / #4051 / #4090 / #4275 (overlap delta 18's native composer replacement
and need device QA), #3411 and #4277 (depend on the plugin timeline/tool platform), #4166
(32k-character answer cap conflicts with delta 5), #3826 Explorer pane host, #4214 tab
tooltips, #3945 / #3825 / #4025 GitHub polling changes (no observed rate-limit pressure).

Reviewed for 0.5.31 and deliberately not adopted:

- #5040 (Daseo resumes only opened chats already — daemon log shows 2 of 481 persisted agents
  resumed at start).
- #3849 (Daseo settles autonomous Pi turns its own way, 0.5.28–0.5.30).
- #4413 (roster pins supported thinking levels; Daseo derives options from thinkingLevelMap).
- #4444 (Daseo never disabled reconnect while backgrounded).
- #4838 / #4863 / #5079 / #5189 / #5013 / #4765 (assume upstream timeline, replica-cache, and
  subscription architecture; no observed Daseo symptom).
- #4676 (adds a native C++ Expo module — new platform).
- #5007 (Electron main RSS 276 MB on a 24 GB host with 54 % free; 38-file entrypoint split not
  worth the port).
- #4442 / #4844 / #4839 / #4895 / #4926 / #4737 (creation, layout, catalog, and older-host paths
  Daseo replaced in deltas 7 and 9; no observed symptom).
- #4646 (overlaps delta 1's hidden-pane unsubscribe). Revisited and adopted for 0.5.43, below.
- #4824 / #4902 / #4845 / #4958 / #4927 (composer and voice paths overlap delta 18/native
  composer). #4946 was adopted later, below.
- #4596 / #4470 / #4575 (213-/31-/195-file architecture changes).

Adopted for 0.5.32 (upstream 0.9.1–0.9.2 plus 2026-09-25 main, reviewed 2026-09-25):

- #5190 cheaper Add Project directory scan, #5383 Pi rewind after an earlier rewind, #5322 reject
  missing/non-directory paths from agent-created local workspaces, #5388 OSC 8 terminal links,
  #5341 weekday-last-week dates, #5281 voice thinking tone between reply segments, #5227 keep
  workspaces on an unmounted disk, #5245 Android Back closes a bottom sheet, #5320 multi-select
  question answers, #5272 / #5287 multi-step and rebound shortcuts (clean cherry-picks).
- #5301 invalid schedule file no longer blocks daemon start (cherry-pick; constructor conflict
  with the retry-policy `paseoHome` field resolved by keeping both).
- #5170 degraded Git polling backs off 5s → 60s while a repository is unchanged (hand-resolved:
  only the backoff; the watcher constants and `recovery.establishedAt` that belong to c3e1e084a
  were dropped in a follow-up commit).
- #5332 background daemon start names its failure cause (cherry-pick without the CLI lifecycle
  e2e test Daseo does not carry).
- #5224 modified Backspace as a custom shortcut (source only; Daseo's desktop e2e spec kept).
- #5317 chat uploads keep Korean/CJK and parenthesized file names, capped at 255 bytes
  (hand-resolved alongside Daseo's `upload_<requestId>` directory ids).

Reviewed for 0.5.32 and deliberately not adopted:

- c3e1e084a (bound watcher work for late ignored directories): Daseo's `native-recursive.ts`
  lacks three intermediate upstream commits, and 4 of the 58 upstream tests fail on the port.
- 9978988e3 (heap growth after sessions close): `session/owned-subscriptions` does not exist in
  Daseo (it came with the rejected independent-subscription work).
- #5306 / #5277 (empty or recycled `paseo.pid`): Daseo's pid-lock already reclaims through
  heartbeat freshness and treats an unreadable file as no lock.
- #5315 / #5337 (config.json BOM and error naming): depend on `readPersistedConfig` from the
  rejected #4575; Daseo writes its own config.json.
- #5235 (Stop settles an exited Pi runtime): Pi `cli-runtime`/`jsonl-rpc-process` diverged for
  delta 12 steering; no observed symptom.
- #5343 (delta 20 already starts on Pi's runtime default), #5372 (delta 16 owns updates),
  #5168 / #5286 / #5290 (timeline and replica-cache architecture), #5255 (525-line shortcut hook
  rewrite around a file Daseo lacks), #5205 (test-infra heavy; no trailing-space project names),
  #5146 / #5129 / #5167 (chat Find depends on the rejected #4765).
- Claude, Codex, OMP, OpenCode, Cursor, ACP, plugin, Hub, sponsor, CLI-message, and store-build
  items (#5200 #5285 #5289 #5240 #5206 #5326 #5273 #5239 #5274 #5296 #5338 #3628 #3258 #5243
  #5248 #5253 #5231 #5298 #5302 #5219 #5297 #5258 #5358 #5310 #5335 #5305 #5347 #5174 #5249
  #5221 #5238 #5229 #5374 e3c853df5): paths Daseo does not use.

Adopted for 0.5.57 (reviewed 2026-10-21, 395 upstream commits since 2026-10-04):

- #6334 (`0fc6bf0c9`) and #6532 (`ee0d901ef`), hand-ported around Daseo's retry-policy skip and
  delta 44: a scheduled slot is claimed and its cursor advanced in one serialized store update,
  and the in-memory running mark is cleared even when the run record cannot be written. On
  2026-10-17 two overlapping ticks after a 4-hour daemon stall ran the weekly memory curator's
  slot twice (22:13:56Z and 22:13:57Z) and each finish advanced `nextRunAt`, so the 2026-10-25
  run was skipped (repaired by hand the same night). Upstream's tests came along; five of them
  fail on 0.5.56.

Reviewed for 0.5.57 and deliberately not adopted: #7528 (detached-creation finish notice; Daseo
agents are created parented), #7535 (CLI archive past 200 agents; about 17 live), #7546 (already
delta 45), #7561 (in-memory batched delivery that an abrupt crash can lose, overlaps delta 5),
#7573 (stale running status after restart; delta 44 recovers turns, no incident recorded),
#7532 and #7369 (no Daseo symptom reproduced), #7256 and #6316 (timeline paths Daseo replaced),
#6379 and #6373 (creation and agent-message projection overlap deltas 9 and 5).

Adopted for 0.5.43 (reviewed 2026-10-04):

- #4646 (`16d932651`) capture-time frame production and paint wait (hand-port into delta 33:
  `withFrameProduction` holds the tab in the lifecycle instead of toggling background throttling,
  and the two-frame paint wait is capped at one second and never fails the capture). On its own it
  does not help Daseo: an Electron 41 PoC showed a parked 1×1 tab keeps 75 fps with throttling on
  while the window is visible; only freezing stops it.

Reviewed for 0.5.103 (2026-11-10, upstream link fixes after the last adoption). None of them
cherry-picks: each builds on #6520 (href decoding) and the #6973 renderer rewrite, which Daseo
does not take. Hand-ported into delta 90 (commit `6c420edc4`):

- `fa70b215a` #7205: a folder link expands Files down to that folder, hidden ones included
  (`file-explorer/tree.ts` `revealExplorerDirectory`). The listing probe is replaced by the
  daemon's path resolve, which already knows file from folder.
- `06cdc5a0b` #7210 and `a0aeca967` #7233: an authored markdown destination is taken as
  written, bare and extensionless names included, and only inferred text uses the filename
  heuristic. Daseo differs on one case: a destination that reads as a web address
  (`example.com/guides`) opens over https instead of as a file.
- `a8032a150` #7726: a folder outside the workspace shows "outside this workspace" on the phone
  instead of opening Files on an access error. The desktop editor-target part is not carried:
  the Mac app already opens any folder in Finder (delta 56).
- `0e5bcbd9f` #8361: a relative link written against a nested repository falls back to a
  suffix search when the workspace-root path is missing; Daseo runs it for inline code and
  markdown links alike, through the daemon path resolve.

Reviewed for 0.5.103 and deliberately not adopted: `5384abdba` #7229 and `c70a6cfb9` #7538
(folder and document-relative links in the Markdown preview). Daseo's file-pane preview renders
links through the plain Markdown renderer, not the assistant link opener, so neither problem
exists here; carrying them means routing the preview through the opener first.

Adopted for 0.5.125 (reviewed 2026-11-15, 521 upstream commits since 2026-10-21; five read-only
research passes, then each candidate proved first: the upstream test ported and run red on Daseo
before any production change, adopted only when it went green with no Daseo delta changed, no new
dependency, and no protocol break):

- #8107 keep probing the macOS watcher liveness canary until native event delivery starts
  (cherry-pick of canary and tests; integration-test diagnostics not carried).
- #8421 close the service socket when a proxied client disconnects, for event streams and
  WebSocket upgrades (cherry-pick; teardown tests use a local fixture because Daseo lacks #6753).
- #8462 stop Git polling while a workspace folder is missing and resume when it returns
  (hand-port; Daseo keeps its 3-attempt watcher recovery, so a returned folder stays on fallback
  polling).
- `0952ddbd4` retry Git watcher setup after a subscribe timeout inside Daseo's limited retry
  count; ignore callbacks from expired watchers (cherry-pick, two hunks by hand).
- #8939 agents get `PASEO_WORKSPACE_ID` on create, resume, import and reload; a daemon-restart
  resume reads the workspace from the stored record (hand-port; OpenCode key change not needed).
- #8607 reject cron numeric steps like `0/15` on create and update; saved schedules keep their
  old match (cherry-pick). #8611 a cron with both day-of-month and day-of-week restricted runs
  when either matches (cherry-pick; no saved schedule used that form on 2026-11-15).
- #9680 the CLI treats a full agent UUID as an exact id, never a title match (cherry-pick).
- #8714 child creation accepts a caller that is stored but not loaded; an archived caller is
  still rejected (hand-port of the caller lookup only).
- #9753 reconciliation re-reads a workspace and skips it once archived, so an archive racing
  worktree removal stays restorable (hand-port into Daseo's older reconcile loop).
- #8903 archiving a parent publishes the update for a closed child it detaches (hand-port).
- #9210 unarchiving a workspace restores only agents carrying that archive's exact server-only
  batch stamp; individual archives stay archived, even in the same millisecond. Pre-adoption
  archives have no batch marker and keep workspace-only restoration; no timestamp-window
  fallback, undo toast, or protocol change (hand-port of semantics only).
- #9506 Pi: null optional tool arguments are treated as omitted, so typed tool cards stay
  (Pi-only hand-port; OMP not carried).
- #8523 Pi imports and empty-timeline hydration read the complete active transcript ancestry
  across compaction with native rewind identities (hand-port; delta 58's committed timeline and
  idle-unload route stay).
- #8972 rich-text paste keeps link destinations as Markdown (hand-port; image paste keeps delta
  15's path). #9079 closing an agent tab keeps its unsent text and attachments; only agent
  deletion clears the draft (hand-port into Daseo's agent-directory-sync). #9015 a mouse click on
  Send gives focus back to the composer; touch layouts keep the keyboard dismissed (port).

Adopted with delta 159 (2026-12-06), hand-ported: #4946 (`0e8a71a5f`, with the per-edit write
as restored in `e3e96b6b6`), the native leaf's per-edit render and its `reset()` swap, used for
every native clear of a non-empty composer; Daseo's late-IME guard (delta 96) and dictation
remount kept.

Adopted with delta 128 (2026-11-18), hand-ported: #8651 (`412550c36`) and #9086 (`f539ccf1c`),
the foreground liveness cycle, on the fork's transport without upstream's chunked transport or
#4863's `verify` path; the backoff-retry clear in `attemptConnect` came from upstream's own code
for the same tests. Upstream's tests are carried, chunk frames read as any validated frame.

Reviewed for 0.5.125 and deliberately not adopted: #8485 (Daseo's markdown-it 10 already lets a
table interrupt a paragraph; upstream's 8 cases kept as a guard test) and #8453 (Daseo has no path
that clears pending requests on agent messages; reproduction kept as a guard test), both not
needed. #8442 (archived Pi chat with a missing working folder): trade-off, its temporary session
copy accepted a later interactive turn, so a turn could be written to a disposable copy after
unarchive; patch and proof under
`~/.pi/agent/plans/-Users-ddgk/2026-11-15-daseo-upstream/proofs/`. #8717 (rebuilt native chat
list, 67 files and native modules, anchoring not open speed), #8906 / #8744 / #7645 (plugin
sidebar and composer surfaces, 106 / 305 / 38 files on upstream's architecture), #7644 (terminal
worker that outlives the daemon, about 100 files and one more resident process), #7785 / #8109
(folded turns and tool grouping, replace Daseo's terminal tool rows), #8554 / #7848 / #8718 /
#7782 (Daseo's own idle unload, compaction queue and dead-runtime recovery cover them), #8575 /
#9109 (multi-host paths Daseo does not use), and the upstream advisor, committee and handoff
skills (not substitutes for pi-local's research-fanout and delegate-implementation). Still open,
each needing its own measurement first: #9175 + #9242 (skip the catch-up fetch for an unchanged
chat), #8683 (background helper agents), #8904 (workspace archive undo UI; #9210 server restoration
adopted separately above), #8735 (fewer full agent scans).

## Product version policy

- Every Daseo release is a pair: the Mac app and the Fold APK ship together under one new product
  version, even when only one of them changed (David-Daniel, 2026-12-14). Before that rule a
  Mac-only change left the phone on an older number for days, and catching it up depended on
  someone remembering. You pay the APK build (about 2 minutes on the Mac, 13-17 on GitHub) on
  every release; there is no Mac-only or phone-only release.
- Cut one version with `npm run version:all:patch` (or the other version:all scripts), not bare
  npm version. Preparation requires a clean main, validates version-only manifest/lock changes,
  commits explicit release paths and tags the resulting commit; it never stages the whole tree.
- Build both signed artifacts from that same clean release commit (see "Build & ship"). Publish
  both to `~/paseo-builds/`: `Daseo-<version>-mac-arm64.zip`, `Daseo-<version>.apk`, the
  `Daseo-<version>-release.json` manifest with a `mac` and an `android` entry (file, source
  commit, build number or `versionCode`, sha256), and a link to both files in `index.html`.
  Never relabel an older artifact with a new version.
- Arm the Mac activation only through `daseo-activate-once.mjs` (see "Build & ship"). It refuses,
  before arming and with or without `--force-now`, unless the staged Mac app, both published
  files, the manifest, the download page, and the APK's own identity and signer check
  (`verifyDaseoApk` in `scripts/build-daseo-android.mjs`) all name this version and its release
  commit. `node scripts/daseo-paired-release.mjs check <absolute activation script>` runs the
  same check without arming.
- An accepted pair also goes to the Fold. Before the Mac activation starts, the launcher writes
  the APK as the Fold's target in `~/.paseo/daseo-phone-release.json` (version, `versionCode`,
  sha256) under the file's lock, so an interrupted launcher cannot leave a Mac-only release. It
  refuses, with nothing armed, when another step holds the lock, the write fails, or the queued
  target is newer. If the activation process does not start, the previous target is restored.
  After arming it tries the Fold once. `node scripts/daseo-paired-release.mjs phone-sync`
  retries; `~/.local/bin/phone-keep` calls it every 10 minutes, so a phone that was offline
  catches up on reconnect. It installs only the queued APK whose sha256 still matches, only on
  `100.125.123.120:5555`, only over an installed Daseo with a lower `versionCode` (never `-d`,
  never an equal reinstall), and waits while Daseo is the app in use on an awake phone or that
  cannot be read. It prints one JSON line with `state`: `idle`, `busy`, `queued` (offline or in
  use), `installed` (that `versionCode` and `versionName` are on the phone), `skipped` (the phone
  already has a newer `versionCode`; this release was not installed), `withdrawn` (its Mac
  activation never started), or `error` (exit 1, retried on the next call).
- The release is live only when both are installed: the Mac activation log ends in `activation
complete` and `phone-sync` reports `installed`. Until then report it as pending, naming the
  half that is not live. The two installs need not happen at the same moment: the Mac waits for
  idle agents, the phone for adb.
- Android `versionCode` and macOS `CFBundleVersion` both derive from the product version
  (0.5.181 → 5181).
- Historical exception, not a precedent: 0.5.180 shipped the Mac from 35fc31652 on 2026-12-14
  and the Fold was backfilled the same day from e07800c55, which differs only in `DASEO.md`. The
  pairing check accepts that exact pair and no other split.
- `0.4.0-local.23` was the final `local.N` artifact. New releases use ordinary SemVer.

163. **A workspace whose agent is still being created is never discarded as empty** (delta 164)
     — on 2026-12-11 David-Daniel found scheduled sessions vanishing from the sidebar when he
     opened one and left right away. A schedule run records its workspace, then spends 6-9 s
     spawning the agent (`paseo run --new-workspace`, used by the Slack inbox poller, about
     2.5 s). Leaving the workspace in that window sent `workspace.discard_empty.request`, the
     daemon found no agent yet and removed the record; the agent then ran attached to a deleted
     workspace and never showed in the sidebar. The production logs had 6 such schedule runs
     (12-07..12-11) and one Slack inbox session. The agent manager now counts agent creations
     in flight per workspace (every `createAgent` with a workspaceId, and a schedule run from
     the moment its workspace exists), and the discard check keeps such a workspace with reason
     `agent_starting`. The 6 lost rows were not restored (owner, 2026-12-11).
     - **Shipped** in 0.5.177 (2026-12-11), Mac only from 31fc238f, staged for the idle swap
       (activation script `~/.paseo/activate-daseo-0.5.177.sh`, predecessor 0.5.175; 0.5.176 was
       superseded before activation and its watcher stopped). Daemon-only change, so Android stays
       at the 0.5.172 APK.
     - **Key files:** `packages/server/src/server/agent/agent-manager.ts`
       (`markAgentCreationPending`), `packages/server/src/server/schedule/service.ts`,
       `packages/server/src/server/session.ts` (`findReasonToKeepWorkspace`, + test "discard
       empty workspace keeps a workspace whose agent is still being created").

164. **Session titles follow the language of the latest prompt** (delta 165) — on 2026-12-12
     David-Daniel, who writes to agents in Korean or English, found English prompts getting
     Korean sidebar titles ("Pi update proceed" became "Pi 업데이트 진행", an English Meta
     schedule prompt got a Korean title) and an English title cut mid-word ("…Titles and Repli").
     Both title prompts (the prompt-path sidebar title and the first-agent title/branch prompt)
     now share one language rule: the language of the latest message's own sentences; Korean
     terms quoted in an English sentence, or English identifiers in a Korean one, do not switch
     it, and earlier messages and the current title do not decide it. A/B on Luna low, 6 real
     prompts x 2: old rule 8/12 in the right language, new rule 12/12. A title over 40
     characters is now cut at the last word boundary (when it falls in the second half).
     - **Shipped** in 0.5.178 (2026-12-12), Mac only from 52308e3f, staged for the idle swap
       (activation script `~/.paseo/activate-daseo-0.5.178.sh`, predecessor 0.5.177). Daemon-only
       change, so Android stays at the 0.5.172 APK.
     - **Key files:** `packages/server/src/server/workspace-title-generator.ts`
       (`TITLE_LANGUAGE_RULE`, `cleanGeneratedWorkspaceTitle`),
       `packages/server/src/server/worktree-branch-name-generator.ts`, and their tests.

165. **Fork-added screens and notices are English; dictation keeps `ko`** (delta 166) — on
     2026-12-12 David-Daniel, who now writes to agents mostly in English, asked for every Daseo
     screen he sees to be English. The app's own i18n already ran in English; the Korean left was
     hard-coded in fork additions. Those strings are now English only, not i18n keys (his choice:
     one language is less to maintain): the Pi slash-command replies and guides (/model,
     /thinking, /name, /session, /export, /reload, /changelog, unknown command, unsupported Pi
     commands, shortcuts hint; UI names quoted from the English locale, such as "Rewind to this
     message" and "Import session"), the Slack scheduled-sends tab (status badges, sender "HYM bot" /
     "Me", buttons, cancel dialog, time editor with weekday names, relative times in the row's
     `in 18h` form, quick choices, errors; the editor still reads and writes Korea time, labelled
     "Send time (KST)"), and the browser-stall push. Korean stays where it is matched or is data:
     Hangul composition handling, Korean path parsing, the Coupang blocked-page title, test
     fixtures, the ko locale, the Android `values-ko` assistant label, and comments.
     Dictation was tested for Korean plus English with real audio (macOS `say`, 14 clips, two
     rounds, MAI-Transcribe-2): enhanced mode refuses more than one locale (HTTP 400 "requires at
     most one locale"); forced `ko` already returns English speech as English (5 of 5); omitting
     the locale (auto-detect) matched on long Korean but turned short Korean into Japanese
     ("좋아" → "そわー。") or French, and "Pi 업데이트 진행해 줘" into "BI 업데이트 1.2.". So
     `features.dictation.stt.language` stays `ko`; the app sends no language of its own, so the
     phone uses the same setting.
     - **Shipped** in 0.5.179 (2026-12-12), Mac and Android from d65904ba; Mac staged for the idle
       swap (activation script `~/.paseo/activate-daseo-0.5.179.sh`, predecessor 0.5.178), APK at
       `~/paseo-builds/Daseo-0.5.179.apk`. The download page `~/paseo-builds/index.html` was rewritten
       in English the same day.
     - **Key files:** `packages/server/src/server/agent/providers/pi/builtin-commands.ts`,
       `builtin-command-runner.ts`, `packages/app/src/schedules/slack-post-time.ts`,
       `slack-scheduled.ts`, `packages/app/src/components/schedules/slack-scheduled-detail.tsx`,
       `slack-scheduled-list.tsx`, `packages/server/src/server/browser-tools/host-stall.ts`,
       `packages/server/src/server/speech/providers/azure/stt.ts` (comment only), and their tests.

166. **Finished schedules leave the live folder; `list_schedules` shows what can still run**
     (delta 167) — the 2026-12-13 environment audit found 556 new-agent schedules (461 completed,
     81 active, 14 paused) in 627 files. Nothing ever removed a completed schedule, so the MCP
     `list_schedules` answer was 1.9 MB and an agent saw only the ten oldest (September) before
     its output limit, which made "is a schedule registered?" and "is it safe to archive?" checks
     blind; and `ScheduleStore.list` re-read and re-validated every file on the once-a-second tick.
     - **Archive.** A schedule (new-agent or heartbeat) that has been `completed` for 14 days
       (`COMPLETED_SCHEDULE_RETENTION_MS`, by `updatedAt`, no run still `running`) moves to
       `~/.paseo/schedules/archive/<id>.json` at daemon start and hourly from the tick
       (`ScheduleService.archiveCompletedSchedules`, `ScheduleStore.archive`). `list` reads only
       regular files of the live folder, so the tick, the app's schedule screen and every
       listing no longer see it; `inspect` (MCP `inspect_schedule`, the RPC, the CLI) falls back
       to the archive (`getArchived`). Nothing is deleted.
     - **Listing.** MCP `list_schedules` takes `status` (`open` default = active and paused,
       `completed`, `all`) and `includePrompt` (default false: prompts cut to 160 characters),
       orders by next run (no next run last), and returns one text line per schedule
       (its fields: delta 177) next to the structured list
       (`selectSchedulesForListing`, `formatScheduleListing` in `agent/mcp-shared.ts`).
     - **One-time move** on 2026-12-13, before the release, by hand with the same rule: 321 files
       (1.9 MB) moved, 304 left (82 active, 14 paused, 208 completed within 14 days). Until the
       daemon carries this delta, `inspect_schedule` cannot read those 321.
     - **Not changed:** the app's schedule screen and the `schedule/list` RPC (they list what is
       in the live folder), the CLI, heartbeats' rules, the wire protocol.
     - **Key files:** `packages/server/src/server/schedule/store.ts`, `service.ts`,
       `service.test.ts` ("a schedule that completed 14 days ago leaves the list and stays
       inspectable"), `packages/server/src/server/agent/mcp-shared.ts`, `mcp-shared.test.ts`
       ("schedule listing"), `agent/tools/paseo-tools.ts`.
     - **Shipped** in 0.5.180 (2026-12-14), Mac only from 35fc3165, staged for the idle swap
       (activation script `~/.paseo/activate-daseo-0.5.180.sh`, predecessor 0.5.179; held a day by
       swap pressure on 2026-12-13). The Fold followed in the 0.5.180 backfill (see "Product
       version policy").
167. **Cmd/Ctrl+Shift+M walks three models: first row, the other model family's first row, the
     partner** (delta 168; two models again since 2026-12-16, see the last bullet) — the owner's ask on 2026-12-13, after GPT-6.3 Astra became a lead
     choice next to Fable and Opus: "3개 순환으로 바꿔주고". Delta 122 flipped only the first row and
     its partner (Fable and Opus), and from Astra the key went back to Fable.
     - **Ring.** First row (roster order), then the first row of the same provider whose model id
       has another family prefix (the part before "/": `pi-codex/...` next to `pi-claude/...`),
       then the delta 122 partner (the provider default, or the second row). Today: Fable 5.2 →
       GPT-6.3 Astra → Opus 5.5 → Fable 5.2, in every model mode. No model id is written into
       the app. Without a second family (ids without "/", or one family only) the key is the old
       two-way flip; from a model outside the ring it goes to the first row. Effort follows the
       selector as in delta 122.
     - **Fix 2026-12-14 (owner: "sol도 들어갔던데 없애주고 … opus 5.5 high는 또 없앴지").** When the
       new-session default became GPT-6.3 Astra, the provider default was itself the other
       family's first row, so the partner slot took Astra and the other-family slot fell to the
       next GPT row: Fable → Sol → Astra, without Opus. The partner is now the provider default
       only when it is in the first row's family, else the next row of that family, and the
       other-family slot no longer skips the default. Fable 5.2 → GPT-6.3 Astra → Opus 5.5
       whichever of the three is the default. Shipped in 0.5.181 (2026-12-14), Mac and Fold from
       aaaa0acf8 (activation script `~/.paseo/activate-daseo-0.5.181.sh`, predecessor 0.5.180).
     - **Known cost, accepted by the owner:** switching a running session between Claude and GPT
       re-reads the whole conversation uncached, and Astra's window (272k) is smaller than the
       Claude models'.
     - **Key files:** `packages/app/src/composer/agent-controls/{model-toggle.ts,model-toggle.test.ts}`.
     - **Shipped** in 0.5.180 (2026-12-14) with delta 167 (same activation script); the Fold
       followed in the 0.5.180 backfill.
     - **Back to the two-way flip 2026-12-16 (owner: "astra 빼주고 걍 fable opus만 왔다갔다하게
       해줘 astra만 목록에서 제거").** The other-family slot is gone: the key flips between the
       first row and its same-family partner (Fable 5.2 and Opus 5.5). A row of another family is
       never the partner, even as the provider default; with no same-family partner the key does
       nothing. Astra and Sol stay in the selector, and from them the key goes to the first row.
       Shipped in 0.5.184 (2026-12-16), Mac and Fold from cc67c4011 (activation script
       `~/.paseo/activate-daseo-0.5.184.sh`, predecessor 0.5.183).
168. **Scheduled runs land in the home or company project; enrolled read-only checks finish
     without a model** (delta 169) — the owner's ask on 2026-12-15: "hdex-cafe24같은 경로에 계속
     안생기도록 프로젝트들도 없애주고", with no Automations folder.
     - **Why.** Every new-agent run made a workspace in its own cwd, so each cwd became a sidebar
       project (hdex-cafe24, folnua-cafe24, hym/apps/office and more).
     - **Policy file.** One optional local file, `~/.paseo/automation-policy.json`, drives all of
       this. It is read on every fire, so an edit applies to the next run without a restart.
       Without it, or when its `home` is not this user's home, nothing changes.
     - **File keys.** `version` (1), `home`, `company`, `companyRoots` (folders),
       `landingByScheduleId` (schedule id to `hym` or `ddgk`), `hideEmptyProjects` (folders),
       `quietChecks` (schedule id to the lowercase sha256 of the stored prompt). Unknown keys,
       relative paths or bad hashes make the file invalid.
     - **Invalid file.** Runs behave as if it were absent, and the owner's phone gets one push per
       distinct error; the push names no path, the daemon log names the problem.
     - **Landing order.** Local-isolation runs only, decided at run time before any workspace
       exists: the `landingByScheduleId` entry; else an exact first prompt line
       `Daseo landing: hym` or `Daseo landing: ddgk`; else `company` when the cwd is inside
       `company` or a `companyRoots` folder (whole path segments); else `home`.
     - **Landing line check.** Any other first line starting `Daseo landing:` is refused on
       create, createOrReplace and update.
     - **Agent folder.** The agent keeps the schedule's own cwd inside the landing workspace, so
       relative commands and repo rules work as before. The stored cwd, cadence and status are
       never rewritten. A missing landing folder fails the run instead of falling back to the cwd.
     - **Untouched.** Worktree schedules, heartbeats, manual opens and the Slack inbox poller.
     - **Quiet checks.** Only a schedule listed in `quietChecks` whose stored prompt still has
       that sha256 runs the fixed `/opt/homebrew/bin/node` with
       `~/ws/pi-local/scripts/quiet-checks/check.mjs`, the id and the hash as arguments: no
       shell, 45 s, stdout capped at 4096 bytes, after the run is recorded and before any
       workspace or provider.
     - **Normal.** Only the exact JSON contract with `outcome` `normal` ends the run there:
       succeeded, no agent, no workspace, no push, and the summary in the run history
       (`inspect_schedule`, schedule logs) as `[Quiet check: normal] ...`.
     - **Everything else.** `action`, a changed prompt, a timeout, a bad exit or bad JSON launch
       the full task once. The reason (`[Quiet check: action] ...` or
       `[Quiet check failed: ...; ran the full task instead]`) is written on the run before the
       launch and stays at the head of its output or error.
     - **Stays visible.** A session launched after a quiet check is never archived by
       `archiveOnFinish` or by the held-model retirement (delta 141), and restart recovery does
       not archive an enrolled schedule's interrupted session.
     - **Run guidance.** With the policy on, the agent's first turn is the stored prompt plus a
       short `[Daseo scheduled run]` block: schedule and slot, the previous run (status, time,
       session), and how to open the report (why it needs the owner, what changed, the cost of
       doing nothing). The check's summary is not copied in; the block points to the run history
       and calls it data.
     - **Nothing fails out of sight.** With the policy on, a new-agent run that fails with no
       session (launch failure; a missing cwd, which also completes the schedule) and runs that a
       restart interrupted or skipped are told once by push. The body carries only schedule ids
       and a reason category, never errors, names or prompts. Restart notices wait until the
       WebSocket server is up.
     - **Hiding empty projects.** `hideEmptyProjects` soft-archives a listed project (project
       registry `archive`, which the sidebar already treats as removed) only while it has no
       active workspace (pinned or not), at start and every ten minutes. An archived
       workspace's old `pinnedAt` is history and counts for nothing. Archived workspaces and
       history stay; restoring one brings the project back.
     - **Never hidden.** `home`, `company`, `company/hym-feedback`, and any folder containing
       them are refused in the list.
     - **Ledger.** `~/.paseo/automation-hidden-projects.json` records what the policy hid. The
       entry is written before the archive, so a crash leaves nothing to undo. Unlisting a
       folder or removing the policy unarchives exactly those.
     - **Races.** Workspaces are read again right after each archive; a project that gained
       work meanwhile is restored at once, and every pass restores a hidden project with an active
       workspace, listed or not (also under an invalid file). `project.remove` stays the
       hard delete it was.
     - **Not changed.** The wire protocol, the app, cadence and retry rules.
     - **Key files.** `packages/server/src/server/automation-policy.ts`,
       `automation-hidden-projects.ts`, `schedule/service.ts`, `bootstrap.ts`,
       `websocket-server.ts` (`sendUserNotice`), and the tests `automation-policy.test.ts`,
       `automation-hidden-projects.test.ts`, `schedule/service.automation-policy.test.ts`.

169. **The browser host survives a closed window; a missing host says since when** (delta 170) —
     the owner's ask on 2026-12-16 after agents' `browser_*` tools answered `browser_no_host`
     from 18:12 to 20:48 KST: "궁극적으로 해결해줘".
     - **Cause.** A click on the app window's close button at 18:12:14 (unified log:
       `trackMouse send action on mouseUp`, then `ElectronNSWindow … windowShouldClose`; the
       daemon logged the desktop client's close code 1001, page going away). On macOS the app kept
       running without a window, and that window's renderer is both the daemon client and the
       browser automation host. Nothing reconnected because nothing was left to reconnect; a dock
       click at 20:45 created a new window (`webContentsId` 45) and the host came back. Not a
       frozen or throttled renderer and not display sleep.
     - **Last window hides.** On macOS closing the last main window hides it instead
       (`window/host-keep-alive.ts`); a full-screen window leaves full screen first. A dock click
       (`activate` with no visible window) shows that window as it was. `before-quit` and
       `before-quit-for-update` mark the app quitting, after which windows close for real. Other
       windows still close normally while one main window remains. Windows and Linux are
       unchanged: their last window quits the app.
     - **Renderer crash.** A main window's `render-process-gone` reloads it after 1 s, at most three
       times in ten minutes, so a crashed renderer reconnects by itself.
     - **Daemon side.** `browser_no_host` says whether a desktop app was the host before and how
       long ago it disconnected (with the ISO time), or how long the daemon has run without one.
       The broker logs one warning per absence when a host that was connected stays gone over
       60 s while agents exist; a daemon no desktop app ever joined stays quiet.
     - **Measured on the dev stack (2026-12-16).** Clicking the dev window's close button (System Events)
       hid it (`document.visibilityState` `hidden`) and `browser_new_tab` kept working. After 10 min
       hidden, `kill -9` of the dev daemon worker: the supervisor's new worker listened at
       21:11:12.109, the hidden window's renderer reconnected at 21:11:12.229, and a new tab
       opened at 21:11:14.166 KST (4 s after the kill). No main-process reconnect nudge was
       needed: the renderer's own backoff ran while hidden.
     - **Not changed.** The wire protocol, the renderer's reconnect backoff, background
       throttling.
     - **Key files.** `packages/desktop/src/window/host-keep-alive.ts` (and its test),
       `packages/desktop/src/main.ts`, `packages/server/src/server/browser-tools/broker.ts` (and
       its test), `packages/server/src/server/bootstrap.ts`.

170. **English in the interface was drawn in JetBrains Mono** (delta 171, superseded by delta 172) — the owner's call on 2026-12-17, after English read poorly in D2Coding. Web and
     Electron put JetBrains Mono (Latin subset) before D2Coding; Android kept D2Coding. Delta 172
     removed it and its files on 2026-12-18.

171. **SUIT for the interface and the conversation, D2Coding for code and machine text**
     (delta 172, font choice superseded by delta 174) — the owner's call on 2026-12-18: the developer look of a monospace body read
     worse than a sans in both Korean and English ("가독성을 최우선"), so "SUIT로 통일하고 코드
     관련은 다 D2Coding", and later "D2Coding이 나은 건 다 D2Coding".
     - **What changed.** Interface and conversation text is SUIT 2.0.5 (SIL OFL 1.1, unmodified,
       `assets/fonts/SUIT-*`), one family for Hangul and Latin: the variable woff2 on web and
       Electron, static 400/500/600/700 TTFs on Android through expo-font, where SUIT is the root
       family (React Native there has no per-glyph fallback, so it must cover Hangul itself). On
       web D2Coding and Pretendard stay after it as glyph fallbacks. iOS still uses the system
       face.
     - **Stays D2Coding.** Code blocks, inline code, diffs, the terminal and tool output and logs,
       and the grid-dependent terminal-look pieces: the `folder$` prompt (also where it runs into
       a sent prompt), the tmux-style tab line (`N:name`, title included, and the phone's tab
       switcher), bracket buttons `[ Label ]` (label included), task and subagent state glyphs
       and state words, section rules, keycaps and the hint line. Machine-shaped text too: file
       and folder paths (project rows `~/name`, the header's project name, command-center file
       paths, link tooltips, import-session folders), branch names, short hashes, raw model ids,
       agent ids, shell commands and tool names, transcript times, elapsed times and the sidebar's
       right-hand times. Plain words stay SUIT: messages, session titles in the sidebar and header, menus,
       settings labels, tooltips, host names, and model display names ("Claude Opus 5.5").
     - **Web gotcha.** The root font rule (`apply-root-font.web.ts`) beats a component's
       `fontFamily` from Unistyles, so a mono style alone renders in SUIT on web. Every Text that
       should be mono needs both `fontFamily: theme.fontFamily.mono` (Android) and
       `dataSet={CODE_SURFACE_DATASET}` (web). Before this delta the UI font was monospace too, so
       a missing tag did not show.
     - **Line breaks.** The root rule sets `word-break: keep-all`, so Korean wraps between words
       instead of inside one; Android has no such control in React Native.
     - **Prose measure.** `proseMeasureWidth` is 34 em of the chat font (544 px at 16 px): about 80
       English characters or 48 Korean characters (36 syllables) per line, measured with SUIT's
       advance widths. Before: 104 English and 72 Korean characters on web, 104 and 60 on
       Android. The user-prompt fold counts 80 columns. Images in the conversation follow the
       measure, so they are narrower too.
     - **Key files:** `packages/app/src/styles/bundled-fonts.web.ts`, `styles/theme.ts`,
       `app.config.js`, `constants/layout.ts`, `screens/settings/appearance/apply-root-font.web.ts`,
       `components/ui/button.tsx`, `composer/input/shell-prompt-view.tsx`.
172. **The dev stack's heavy start waits in the Mac's heavy-check line** (delta 173) — the
     owner's ask on 2026-12-18 after the Mac stopped answering at load 41: "서로 막 겹쳐서 폭주하는
     일 없도록". An implementer's `npm run dev:server` and `dev:app` (four tsc builds, the
     watchers' first compile, Metro's first bundle of 5,016 modules with its transform
     workers) had run beside every other session's type checks and tests with no limit.
     - **What changed.** On the owner's Mac `scripts/dev-daemon.sh`, `scripts/dev-app.sh` and
       `packages/desktop/scripts/dev.sh` start their command through `scripts/heavy-line.sh`,
       which runs HYM's `~/ws/hym/scripts/heavy/run.mjs --dev`: one ticket of the Mac-wide
       heavy-check line for the start, given back when the daemon listens (dev:server) or on
       Metro's first `Bundled` line, else 30 s after Metro listens (dev:app; dev:desktop, whose
       ticket also covers `build:main` and the same size as dev:app's, added after the
       2026-12-18 re-check found it outside the line). The stack keeps running; the tsc builds
       it starts meanwhile run under that ticket. Ticket sizes come from the measurements in
       the scripts' comments.
     - **Budget and idle stop.** The `--dev` runner is the top of the stack's process tree, so
       HYM's dev memory budget counts the stack as an outside dev server and pi-local's dev
       memory guard stops it after 2 hours idle.
     - **Elsewhere.** Without `~/ws/hym` (any other machine, CI, upstream) the scripts run the
       command exactly as before. Contract and numbers: `~/ws/hym/scripts/heavy/README.md`,
       "Long commands with a heavy start".
173. **D2Coding again for Korean and English on Mac and Fold** (delta 174) — after seeing SUIT
     in the installed Mac app, PO said "걍 다 d2coding으로 통일하자". D2Coding is the default for
     both interface and code, including chat, settings, and the composer. Desktop appearance
     overrides still work; the Fold has no font-family picker. Keep the 80-column prose target by
     sizing it in D2Coding cells, and keep the existing word wrapping and missing-glyph fallbacks.
174. **Browser calls of one turn run in order, a failed choice says so, and a finished agent's tabs
     close at once** (delta 175) — the 2026-12-22 browser study: a click and a read sent in one turn
     read the old page 10 of 10 times (navigate and read 5 of 10), an unknown option blanked a
     dropdown and answered success, a snapshot threw on a tab that had just opened, and 606 of
     2,147 agent-opened tabs were never closed by their session.
     - **Order.** `browser-tools/call-queue.ts`, one lane per calling agent and tab, held by the
       broker because the MCP endpoint builds a new catalog per request. Snapshot, find, read,
       logs, screenshot, styles, and network list or export overlap each other; every other call,
       wait and evaluate included, waits for the earlier ones and holds back the later ones. Never
       queued: `browser_handle_dialog`, `browser_close_tab`, list_tabs, tab_report, passkeys,
       new_tab, and everything without an agent id (the phone). A lane over the whole broker was
       rejected: it would block the phone's input, dialogs, and closing. A Pi `tool_call` hook was
       rejected: it deadlocks when Pi runs a turn's calls in parallel.
     - **Failure.** A failed action, a failed wait, or a dialog left open drops the actions behind
       it ("Not executed: an earlier action in this turn failed (browser_select @e3)"); reads and
       waits still run. A call that fails sooner answers 50 ms after it arrived, so siblings still
       on their way are dropped too, and the dropped calls answer at the same moment, so a script
       that retries on a failure is never dropped. The spread of same-turn calls from Pi's MCP
       client was at most 14 ms (p99 0.4 ms) with no reordering in 2,500 batches. A call the input
       schema refuses counts as a failed call since delta 176.
     - **Time limits.** The broker's timeout starts when a call is sent, not queued. A waiting call
       sends an MCP progress notification every 10 s, which restarts the 60 s limit of Pi's
       adapter. A call given up while it waited (stop, timeout, closed connection) never runs: the
       client cancels by POSTing `notifications/cancelled`, which on the stateless endpoint reached
       another server instance, so `agent/mcp-calls-in-flight.ts` ends the response of the call it
       names, and that aborts the call's signal.
     - **Select.** Exact value first, then the exact label (trimmed, whitespace collapsed, any
       case). An unknown, ambiguous, or disabled option, a disabled select, or an element that is
       no select fails, changes nothing, and lists up to 40 options. The error never repeats the
       requested text, which can be a stored secret.
     - **Snapshot.** A document without a body is polled for up to 1 s, then answered with a note.
       A text field shows `value="…"` (100 characters) only when `browser_fill` or `browser_type`
       from the agent itself wrote what it still holds (since delta 176 also as the page formats it);
       every other non-empty one, and any
       password, one-time-code, or `cc-*` field, shows `filled=true`. An input's value and a
       textarea's text no longer serve as a name or child text, which had shown prefilled values. A
       select shows its chosen option. "The agent itself" is a request with the capability token
       the daemon puts into its own agents' MCP config; pi-local's credential tools reach the
       endpoint without it, and anything unidentified counts as them. Do not give that token to a
       credential tool.
     - **Click and navigation.** A click, or Enter or Space on a ref, that starts a navigation to
       another document answers when it commits (at most 5 s, or when the tab stops loading), as
       back, forward, and reload do; since delta 176 the text says which it was. It used to answer when the navigation started, so an ordered
       read behind it still read the old page 20 of 20 times on a server that takes 80 ms.
     - **Settle.** An attribute written with the value it already has is no change.
     - **Tabs.** `keepOpen: "<reason>"` on `browser_new_tab`, or `browser_keep_tab` later, marks a
       page for the user. The descriptions still ask for `browser_close_tab`: an idle lead's tabs
       stay 24 hours, so wording that tabs close by themselves would leave more open. An archived creator's unmarked tab closes in the sweep that runs 10 s
       after the archive; a marked one keeps delta 98's 6 hours. The agent of a scheduled run
       counts as archived once it stopped with no wait pending, no sub-agent working, and no
       message later than a minute after its creation. Main tells an agent's own input
       (`edited-by-agent`) from a person's or unknown input; only the former is ignored, and only
       for an unmarked tab of a finished agent. The recently closed reason stays
       `creator-archived`, since an older build drops its whole store on an unknown reason.
     - **Older desktop.** The command name `keep_tab` is also the capability: without it the broker
       leaves out `keepOpen` and `valueVisible`, which its strict arguments would reject.
     - **Checks.** `call-queue.test.ts`, `tools.test.ts`, `broker.test.ts`, `auth.test.ts`, `mcp-calls.e2e.test.ts`,
       `aria-snapshot-script.test.ts` (the page scripts in jsdom), `page-settle.test.ts`,
       `close-blocks.test.ts`, `auto-close.test.ts`, `sweeper.test.ts`, `handler.test.ts`, and the
       desktop browser E2E (`runBrowserCallOrderRegression` and the auto-close regression).
     - **Key files:** `packages/server/src/server/browser-tools/{call-queue,tools,broker}.ts`,
       `packages/server/src/server/{auth,bootstrap}.ts`,
       `packages/desktop/src/features/browser-automation/{aria-snapshot-script,snapshot-engine,service,page-settle}.ts`,
       `packages/desktop/src/features/browser-webviews/index.ts`,
       `packages/app/src/desktop/browser/provenance/{state,auto-close,sweeper}.ts`,
       `packages/app/src/desktop/browser/automation/handler.ts`.
175. **An agent is never told a browser action worked, or shown an old page as the new one, when that
     is not so** (delta 176) — the audit of delta 175 on an isolated daemon and Electron, and a
     replay of 30 days of sessions, 2026-12-22.
     - **Refused input.** A call its input schema refuses (`-32602`) never reached the queue, so an
       upload without `filePaths` was refused and the submit sent with it went through (20 such
       groups in 30 days). It now takes its place in the lane as a failed call of its kind
       (`onInputRefused` on the tool), and answers when its lane lets it, with the same text as
       before. The MCP SDK validates before any tool code runs, so `agent/mcp-server.ts` wraps the
       SDK's `tools/call` handler through its public `setRequestHandler`; validation stays the
       SDK's. The in-process catalog (`executeTool`, OMP) does the same.
     - **Navigation text.** Committed: as before. Not committed after 5 s: the text says the tab still
       shows the previous page and names the wait to use. Ended without a page (a download, a 204):
       it says so. Ended on the browser's error page: it names the net error. The call stays
       `ok: true` in every case.
     - **Which wait is safe while a navigation is pending** (measured with a 7 s page, a 7 s redirect,
       a server that never answers, and a 204 and a download after 7 s): `url` misses the page after
       a redirect; `load`, `networkidle`, and `settled` all succeeded on the previous page after the
       late 204 and download. So `load` now follows the pending navigation (`pendingUrl` in
       `load-tracker.ts`) and fails when it ends without a page, and it is the only wait the text
       names.
     - **Select.** The field is read back after its events and one microtask. When the page changed it,
       the call stays `ok` (some menus act on the choice and reset themselves) and the text adds what
       the field shows now (`changedAfterwards`, optional on the wire), without the label for a
       credential tool or a sensitive field.
     - **Formatted values.** A field counts as the agent's own text when both strings hold the same
       letters and digits in the same order, so 01012345678 shows as `010-1234-5678`. What is shown
       is the field's text as it stands; a changed sign or decimal point is visible.
     - **Closed tab.** A command whose tab is destroyed while it runs answers `browser_tab_not_found`
       ("The tab was closed while this command ran."), at the latest a second after the close
       (`closed-tab.ts`). It used to answer Electron's "Object has been destroyed", or nothing.
     - **Wait before its action.** The dropped action's text says to send it before the wait.
     - **Auto-close.** The creator is asked again right before each close, so an agent that was
       followed up after the sweep began keeps its tab. That lookup comes first; nothing is awaited
       between the last check and the close.
     - **Checks.** The files of delta 175, `closed-tab.test.ts`, `load-tracker.test.ts`,
       `input-effect.test.ts`, and `runBrowserTruthRegression` in the desktop browser E2E. That one
       also connects as an agent itself: `e2e/support/mcp-config-agent.mjs` is an ACP agent that
       writes down the MCP URL and token the daemon hands it.
     - **Key files:** `packages/server/src/server/agent/mcp-server.ts`,
       `packages/server/src/server/browser-tools/{call-queue,tools}.ts`,
       `packages/desktop/src/features/browser-automation/{input-effect,service,load-tracker,closed-tab,snapshot-engine,aria-snapshot-script}.ts`,
       `packages/app/src/desktop/browser/provenance/sweeper.ts`.
176. **One Pi start per chat, and a dying Pi no longer ends the daemon** (delta 177) — the
     2026-12-22 speed audit of Daseo against Pi in a terminal: same answers, but a new chat took
     2 s because Pi started three times.
     - **Starts.** Every create and resume ran `pi --version` (availability) and a throwaway Pi that
       lists its commands (is pi-mcp-adapter loaded?) before the real start. A found adapter is now
       remembered for as long as the Pi client lives, which is one launch command: a config reload
       builds a new client for a changed provider. A positive availability holds for 60 s. A miss
       is never remembered. Measured on an isolated daemon, medians of 5 warm rounds: create 2.08 s
       → 0.98 s, reload 1.85 s → 1.00 s, one start each. The first chat after a daemon start still
       pays one detection, and the first after 60 idle seconds one `--version`.
     - **Adapter removed while the daemon runs.** Pi without the adapter refuses `--mcp-config` and
       exits before it answers anything, so only such an exit makes the daemon look again, and it
       starts Pi a second time only when the adapter is really gone. A timeout or a refused request
       is reported at once, an unrelated exit after one detection; neither starts the session again.
     - **Tool results.** The Paseo server's entry in the daemon's Pi config carries
       `appendStructuredContent: false` (delta 48). Only the copy had: click coordinates, formats,
       HTTP status text, `error.code`, raw timestamps and durations, workspace ids, and most
       of `list_schedules`. Its line now also names the effort, the folder, and, when set, the runs
       done of `maxRuns`, the last run, and the expiry; `includePrompt` prints each whole prompt
       indented under its line, and without it the text has no prompts. The structured list is
       unchanged. Every other non-browser tool returns the whole result as JSON text, or text only
       (`phone_logs`).
     - **Daemon crash.** An extension command (history capture, rewind, features, side question)
       waited for its result beside the prompt that asks for it. When Pi died in between, the result
       was rejected with nobody awaiting it, and the unhandled rejection ended the daemon worker
       with every other chat. All four go through `runExtensionCommand`, which handles the
       rejection from the start and clears the pending result when the prompt fails.
     - **Unchanged:** the first model request of a chat is byte-identical before and after.
     - **Key files:** `packages/server/src/server/agent/providers/pi/agent.ts` (`startWithMcp`,
       `findMcpAdapter`, `runExtensionCommand`), `agent.test.ts` ("Pi starts per chat", "a Pi that
       stops answering extension commands"), `../provider-availability.posix.test.ts`,
       `packages/server/src/server/agent/mcp-shared.ts` (`formatScheduleListing`).
177. **The composer no longer hangs mid-screen, and a pressed session appears sooner** (delta 178) —
     the owner's report on 2026-12-22: a sent prompt staying on screen, the phone composer jumping
     to the middle, and the previous session showing for long after another was pressed.
     - **Composer (phone).** Reanimated 4.3.1 → 4.3.4. 4.3.1 dropped a settled animation's last
       value after 2 s even when React had never received it, so a JS stall right after the keyboard
       closed lost the closing offset and the next React commit applied the open one. The sent
       prompt and the composer then hung over an empty lower half; the text itself had cleared.
       4.3.3 drops by sync state (backport of #9527). Emulator, a 3.2 s stall injected after the
       hide, fresh app start per trial, folded and unfolded, plain close and long send: 4.3.1 stuck
       in 20 of 20, 4.3.4 in 0 of 20. The stall was injected; the stuck state was not reproduced
       from natural load.
     - **Session switch.** A press rendered the workspace deck four times (new, previous, new, new).
       Between two workspaces of one host the helper now sends `POP_TO` to the host stack itself
       (`docs/expo-router.md`), and the deck's mounted list is a ref committed with its render. One
       render per press. Native chats mount 10 rows before the first frame instead of 40; the batch
       size stays 40 because a jump to a message retries for three frames only.
     - **Patches.** react-native-markdown-display shares one computed style sheet between text blocks
       with equal styles. react-native-unistyles (web) reads the window size once per resize:
       `window.innerWidth` forces a layout and stylesheets read it while rendering.
     - **Subscriptions.** An answer to a timeline subscription sent on an earlier connection no
       longer counts for the current one.
     - **Log.** `[composer-clear]` was cancelled whenever the focus callback changed identity. It
       now always runs and adds the composer height, the keyboard offset and the system keyboard
       state; a text change within 2 s of a clear logs its length and how much it shares with the
       cleared text, never the text.
     - **Measured** (median ms, press to new session, 0.5.193 → this). Emulator, folded: first open
       261 → 233, reopen 420 → 307, warm 336 → 242; with four sessions streaming 430 → 307,
       410 → 308, 346 → 242. Web build at 1600x1000: reopen 109 → 87, warm 93 → 66.
     - **Checks.** `workspace-route-navigation.test.ts`, `use-mounted-workspace-selections.test.tsx`,
       `style-cache.browser.test.tsx`, `viewed-timeline-sync.test.ts`,
       `reanimated-commit-path.test.ts`.
     - **Key files:** `packages/app/src/navigation/workspace-route-navigation.ts`,
       `packages/app/src/screens/workspace/use-mounted-workspace-selections.ts`,
       `packages/app/src/agent-stream/strategy-native.tsx`,
       `packages/app/src/composer/input/input.tsx`,
       `packages/app/src/timeline/viewed-timeline-sync.ts`, `patches/`.
178. **Attached photos keep the order the owner gave them, and show it as numbers** (delta 181) — the
     owner's request on 2026-12-25: "the first image …, number 3 …" must mean the same photo in the
     composer, in the sent message, and for the agent.
     - **Number.** It is the image's position in the sent `images` list, a browser element's
       screenshot included. `getSubmittedImage` decides what enters that list for the submit split,
       the tray, and the sent message alike. A single image shows none. A sent message with a
       missing preview shows none either: present images are listed first there, so a position would
       be a guess. That is the case on another device and after an app restart.
     - **Picker (phone).** `orderedSelection: true`: Android numbers the taps too, although
       expo-image-picker documents it for iOS only. Photos over the image budget still go up as
       files, without a number.
     - **Adding.** Pasted, dropped, and picked images enter the list through one queue
       (`use-image-imports.ts`): batches land in the order they were added, not in the order they
       finish importing, and Send waits for them. An unreadable image in a drop is named in the
       error toast and the others stay. Several image files on the Mac clipboard are all attached,
       also when it carries a picture of its own. A newly stored file is safe from the attachment
       clean-up, which runs on every keystroke, until some state has named it once
       (`attachments/gc-retention.ts`).
     - **Drag.** Images reorder among themselves; every other attachment keeps its place. Web:
       dnd-kit with `rectSortingStrategy`; Shift+Arrow moves the focused image, because dnd-kit's
       keyboard sensor starts on Enter and Space, which open it. Phone: a long press on one gesture
       that belongs to the tray, not to the image, so an image that moves or goes away cannot take
       the touch with it; the remove button's corner never starts a drag, on the web
       neither. A drop on the image's own place writes nothing.
     - **Cancel (web).** Escape, a release farther than about one image outside the tray, and the
       window losing focus cancel the drag. The press belongs to the drag until the button is let go
       (`lib/drag-press.ts`): its Escape does not reach the agent interrupt, which with images
       attached would stop the agent without a hint, and its release opens nothing.
     - **Drop (phone).** The tray is laid out in the new order during the drag and a preview follows
       the finger. The preview is unmounted by the commit that shows the image in its slot. Hiding
       it from the UI thread left one frame without the image.
     - **Concurrent edits.** The list changes only at the drop, as one move on the draft as it is
       then, so an import that finished or a synced draft that arrived meanwhile is kept. Delta 139
       says how changes on two devices are combined.
       Locking the composer or removing the dragged image ends the drag.
     - **Checks.** `image-order.test.ts` (numbers against the submit split), `tray-geometry.test.ts`,
       `tray.web.test.tsx`, `tray.native.test.tsx` (gesture callbacks against a busy JS thread),
       `use-image-imports.test.ts`, `use-drop-listeners.test.tsx`, `use-image-attachment-picker.test.ts`,
       `e2e/browser/composer-image-order.spec.ts` (compares image bytes).
     - **Key files:** `packages/app/src/composer/attachments/{image-order,tray.web,tray-sensors.web,tray.native,tray-geometry,use-image-imports}`,
       `packages/app/src/components/attachment-pill.tsx`.

179. **Browser commands stop waiting for what will not come, and work while the window is hidden**
     (delta 182) — the 2026-12-26 study of agents' browser time: a click that opened a confirm took 10
     s, screenshots failed after 5 s with the display asleep, and HYM's board never settled.
     - **Confirm.** An action sent with `snapshot` ended by awaiting `Network.disable`, which a page
       blocked by its own dialog does not answer, so it sat out the CDP queue's 10 s slot. Nothing
       awaits the release now. While a dialog is open the watch stays, so the `browser_handle_dialog`
       that answers it sees the requests the page sends at that moment; arming on a page a dialog holds
       waits 50 ms, not 1 s.
     - **Hidden window.** macOS hides the app window when the display sleeps and also when another
       window covers it completely. Its page then stops drawing: a tab opened meanwhile has no surface
       to copy, and a new size never reaches the tab although the resize said success. CSS transitions
       stand still as well: the search panel of m.hdex.co.kr stayed off screen, so its field could not
       be used. Every command on a tab, captures and resizes included, now holds the app page drawing
       until a second after it answered (`host-paint-hold.ts`): overlapping one-pixel captures with
       `stayHidden`. That is Chromium's "hidden but painting" state, so the app's own `visibilityState`
       and focus do not change. Turning the window's background throttling off, and focus emulation,
       draw too, but the app then believes it is on screen. `browser_resize` answers after the page has
       the size and fails when it does not take it (`settleTabSize` on the desktop bridge).
     - **Capture queue.** One per tab instead of one for all of them.
     - **Pressable rows.** A row, grid cell, list item, or an element without a role gets a ref when it
       carries `data-react-aria-pressable` or `data-href`, or is focusable with a press handler,
       `aria-expanded`, or `aria-selected`. Its text is its name up to 80 characters, except for a data
       row of several cells. Plain tables carry none of the marks and are unchanged.
     - **Settle.** Not waited for: streams, beacons, and requests the page sends in the background (a
       prefetch, a `fetch` with low priority: Next.js loads a menu's pages that way for seconds after a
       load) unless the action itself sent them, or the click showed no effect and they were already
       open (a menu press can show a page whose prefetch is under way, sending nothing). A request open
       for 10 s is no longer waited for, and the text says so. Text rewritten with the same value, and
       a style returning to a value the element had, are no change. A click or key that showed no
       effect or only a submit, and an accepted confirm, are watched up to 1.5 s for a first sign (new
       content, a load, a request not in the background) before the two quiet windows count. The report
       that decides is one the page gave after its requests had been quiet, and a page that has not
       drawn for 150 ms gets up to 0.5 s more. Before that, a page too busy to handle its last answer
       could settle on an older report.
     - **Shop pages.** HDEX, FOLNUA, and SEY pages never settled: "9 requests in flight" were eight
       tracker iframes of other sites, answered within milliseconds, and an ad fetch. The rest of such
       a frame's request is reported to the frame's own process only, so a document counts as done once
       it is answered and the tab's loading state covers the frame. Pictures, media, fonts, and answers
       the page cannot read (a no-cors fetch, a fetch answered with a picture) bring no text and are
       not waited for. A document parsed 1.5 s ago whose scripts, style sheets, and frames have all
       come counts as loaded while pictures are still open (sooner would miss what a page such as SEY
       adds in its load event); the page itself tells, from its resource entries, unless it has 250 of
       them, the browser's limit. A script, frame, XHR, or readable fetch still holds the page and is
       still named. What a frame of another site draws after its own load, an embedded player for one,
       is not watched.
     - **Quiet windows stay 200 ms.** Shorter ones save at most the difference per action, and a page
       whose click sends its request 150 ms later would be read too early.
     - **Enter.** `browser_keypress` and the phone sent Enter's key down and up but not its character,
       and Chromium submits a form, presses the focused button, and breaks a line on the character, so
       nothing happened outside another site's frame. One resolver (`resolveKeyPress`) now says for the
       tab and for a frame what a key types: Enter and NumpadEnter (an empty key before) send `\r`
       once. A key can carry `Shift+`, `Control+`, `Alt+`, or `Meta+`; with any but Shift it types
       nothing. Enter or Space without a ref reports its effect too and answers once a page it opened
       is in. In the tab a NumpadEnter has `location` 3 but `code` "Enter": Electron's `sendInputEvent`
       has no way to name the other one.
     - **Checks.** `host-paint-hold.test.ts`, `page-settle.test.ts`, `network-capture.test.ts`,
       `service.test.ts`, `aria-snapshot-script.test.ts`, `trusted-input.test.ts`, `handler.test.ts`.
     - **Key files:**
       `packages/desktop/src/features/browser-automation/{host-paint-hold,trusted-input,page-settle,network-capture,page-dialogs,aria-snapshot-script,service,ipc}.ts`,
       `packages/app/src/desktop/browser/automation/handler.ts`,
       `packages/server/src/server/browser-tools/tools.ts`.
180. **A message he sends keeps its place, and what was answered stays beside it** (delta 183)
     — reported 2026-11-27 and 2026-12-26: messages went up, stuck together at the top of a turn,
     or stood above text written before them. The causes were in the app and in the daemon.
     - **Folding.** A finished turn drew one "worked" row above its last answer, so messages
       sent into the turn stacked under the prompt with their answers hidden. A message with
       `steering` now starts a segment: the work before and after it folds separately, each row
       with its own time, and the last answer of a segment stays. A segment without an answer
       shows its row below the message. A visible answer of 500 characters or more closes its
       row, so later work gets a row below it. Wakes and steered system notices fold as work and
       never split. An unfinished, failed or canceled turn still stays fully open. The turn
       keeps one footer, one copy and one clock: an answer in the middle closes with delta 32's
       response row, and the footer gives the total time when no single work row covers the
       whole turn. `agent-stream/turn-rows.ts` is the one definition of which user rows start a
       turn.
     - **Time.** Every user row restarted the turn clock, so a 45 minute turn read "worked 5s"
       after a wake. Only a row that starts a turn starts the clock.
     - **Position.** A confirmed message was inserted before the first unconfirmed row anywhere.
       It now goes behind every row that began before it was recorded; among unconfirmed
       messages the time they were sent decides. Rows keep `firstSeq` beside `timelineCursor`,
       because the cursor moves to a row's last update (a tool result, a further text chunk) and
       placing by it put a message above the tool that was running when he sent it. `firstSeq`
       is not stored in the replica cache: its schema is strict. A reload or an older page puts
       unconfirmed messages back by what stood above and below them, then by time, and an older
       page that holds the recorded row ends "pending".
     - **Page edge.** Two different answers that met where an older page was loaded were glued
       into one; they stay apart when their message ids differ.
     - **Phone.** `ListHeaderComponent` of the inverted list is drawn upright, so the
       newest-first live rows appeared upside down: his message above the paragraph still being
       written. The live rows are now drawn in reading order, each stacked like a cell.
     - **Mac scrolling.** A jump that ends at the bottom follows output again; a height change
       moves the scroll position only when the row begins above the view; rows mounted while the
       pane was inactive are measured on return.
     - **Sending.** The "Sending..." label made a message 19 px taller and vanished on delivery, so
       every row around it moved. It is now drawn over the space of the time and copy row, which is
       empty until delivery (`components/message.tsx`); a message without text shows it in the gap
       below. A message sent into a running turn keeps it on the band, where "Steering current
       task" follows.
     - **Key files:**
       `packages/app/src/agent-stream/{collapsed-work.ts,turn-rows.ts,layout.ts,view.tsx,strategy-native.tsx,strategy-web.tsx,use-scroll-to-message.web.ts,prompt-jump-settle.ts}`,
       `packages/app/src/timeline/{turn-time.ts,session-stream-reducers.ts}`,
       `packages/app/src/types/stream.ts`; tests beside each.
     - **What was written before a message stands above it.** The coalescer holds text and
       running tool calls for up to 60 ms, and the session's event queue holds events that
       arrived just before Pi accepted the message. Both are emptied before the message's row is
       recorded. An assistant image whose Markdown is half written is the exception: it stays
       whole and goes below the message.
     - **A wake that starts the run first no longer takes the prompt's identity.** Delta 152
       fixed this for messages sent into a run; the first entry of a turn was still paired
       without looking at its text. On 2026-12-23 (agent c96b8b06) a `wait_for` wake and a
       prompt met in the same second: the prompt's row took the wake's entry id, the wake had no
       row, and the prompt was recorded again 16 s later. Now a system envelope that is not the
       text that was sent is recorded as what it is, and the turn goes on waiting for its
       prompt. Expanded skills and templates still pair, because only envelopes are refused.
     - **Several messages during a manual `/compact` are held.** The single slot held only the
       first; the second reached Pi and was refused. The others now wait in order behind it and
       go out once Pi has the first one. If the first is a command that starts no run, the next
       becomes the turn's prompt. A held message counts as accepted, so if Pi refuses it later
       an error row says so. A stop drops held messages, as it drops the first. During an
       automatic compaction Pi takes messages itself, so nothing is held.
     - **A message Pi accepted is never reported as failed.** `steerTurn` threw when the turn
       ended between sending and Pi's answer; the sender then sent it again and Pi had it twice.
     - **A run that starts slowly is not a refusal.** A send waits 15 s for the run to start.
       After that it answered "rejected" while the start went on, so the app gave the text back
       and a second press sent it twice. Now the receipt stays `in_flight` and is settled when
       the start ends; the app already asks for it again and shows a later rejection as a queued
       message with its text and reason. An app without receipts gets the refusal as before.
     - **0.5.201 fixes the crash 0.5.200 had on the phone.** A user row from a projected page kept
       the range (`firstSeq`) inside its `timelineCursor`; the replica cache's strict schema
       refused it, and its throw inside a store subscription put the whole app on the error
       screen, again after every retry. `TimelinePosition` now has `firstSeq?: never`, so the
       compiler refuses the mix-up; the cache stores `firstSeq` beside the cursor; and a chat
       that cannot be cached is logged and skipped instead of thrown. The test runs every kind of
       row with a range through the cache: the cache is part of any change to a `StreamItem`.
     - **Daemon files:** `session.ts` (`handleSendAgentMessageRequest`), `agent-prompt.ts`
       (`AgentRunStartTimeoutError`), `agent-manager.ts` (`trySteerAgentRun`,
       `recordSubmittedPrompt`), `agent-stream-coalescer.ts`, `providers/pi/agent.ts`.
181. **The background line and the subagent rows tell the truth** (delta 184, amends delta 180) —
     from the 2026-12-26 audit David-Daniel asked for.
     - **Which waits show.** Waits show also when the last turn ended in an error: the wake
       still comes. The leading wait is the one that needs a look (lost, no change, same
       output), then the newest that printed or counted something, then the newest.
     - **`silent`** is a wait that never showed anything for 5 min (a silent poll loop, a file
       wait), or a subagent whose one tool call has reported nothing for 10 min: a still, muted
       `-`, no spinner and no warning, because nothing tells whether it is stuck. The row says
       `on this for 12min · bash …`; that needs the pulse's `runningSince`, and an older host
       still reads `no change for 12min`. A command that prints into /dev/null
       (`outputDiscarded`) reads `no output to check` with the same still `-`.
     - **Sleep.** After its end it says `ended 8s ago`, never `ends in 0s`.
     - **Track header.** It names rows that wait on the user, failed, are lost, quiet or
       repeating also while others run, in that order, since a phone cuts the end; with two such
       counts a narrow header drops the elapsed time. With nothing running the counts add up to
       the total (`1 failed · 2 done`).
     - **Permission rows** show no time: the host sets no attention mark for a delegated agent,
       so nobody knows when it asked, and time since creation read like time waited.
     - **Layout.** The opened list scrolls inside the track's caps (200 px, 280 px stacked) and
       ends in the middle of a row's name, from the measured row heights, so one sees that it
       goes on. A stacked name keeps 40% of the line beside a long stage. One stage column width
       per list, 92 to 240 px, so the columns stay aligned.
     - **Archiving asks.** An agent with a pending wait, an open question, or a working subagent
       at any depth is not finished: closing its tab and archiving it ask and name what is lost,
       and "Archive finished" leaves it. `subagents/unfinished-work.ts` repeats the daemon's
       cascade rule (`shouldDetachFromArchivedParent`): a subagent with its own tab or in
       another workspace goes on, the others are archived too. Change both together. The
       sentences are English in every locale.
     - **Key files:** `packages/app/src/subagents/unfinished-work.ts`,
       `packages/app/src/screens/workspace/close-agent-confirmation.ts`; real widths are tested
       in `background-progress/background-wait-line.browser.test.tsx`.
     - **Secrets.** Pi's `tool_result` redactor never sees a status message, so a token a waited
       command printed was shown above the composer and on the phone. Line, label, and stage now
       pass pi-local `extensions/wait-for/redact.ts`, which uses
       `extensions/secret-output-redaction.ts` and also hides short passwords, authorization
       headers, and URL passwords. A subagent's command passes `agent/display-secrets.ts`, a
       copy of the same rules, because the daemon cannot import from pi-local: change all three
       together. Order: terminal codes off, secrets out, then cut. A token cut in the middle no
       longer looks like one. The body of a private key printed line by line is hidden by
       position.
     - **Limits.** 16 waits are published and read, not 8. A command that writes one log per
       pass is followed past the 16th log. An item that does not parse is dropped alone, and a
       report without one readable item leaves the last facts standing. The end of a session
       publishes an empty list.
     - **`outputDiscarded`** (optional protocol field) marks a command whose working process
       prints to `/dev/null`. `gh run watch … > /dev/null` uses almost no CPU, so it read "no
       change" while healthy.
     - **`runningSince`** (optional, on `workPulse`): since when the tool call named in `text`
       runs. With several calls it is the oldest one.
     - **A new turn** starts without the last turn's command and steps. Pi reports
       `turn_started` for every model round, so a turn is new only after the last one ended or
       under another id. A wake keeps the task list, a prompt does not. The newest prompt that
       names a plan decides the plan. A progress file without at least three boxes falls through
       to the plan's section, then to the task list. A lane that is only a number needs the word
       `Lane` in its heading.
     - **The 61-minute hold ends by a timer.** Before, it was only checked when the agent's
       state was broadcast, which never happens for an agent nobody touches.
     - **A second restart before recovery ran loses nothing.** `restart-recovery.json` is
       written at once on start with an `unhandled` part; each agent, watcher, and held notice
       leaves it when recovered. Older than 12 h it is dropped. The cooldown still stops a crash
       loop from prompting each time.
     - **Daemon files:**
       `agent/{work-pulse,plan-steps,display-secrets,restart-recovery,restart-recovery-runner}.ts`,
       `providers/pi/wait-status.ts`, `bootstrap.ts`, `packages/protocol/src/messages.ts`.

182. **Unfinished work is asked about before a workspace goes, and the audit after 0.5.201** (delta 185) —
     - **Archiving a workspace asks once when something is lost** (PO 2026-12-26 "ㅇㅇ 진행"):
       an agent works, a background wait is pending, or a question is open. The question names
       them, together with a worktree's unsaved changes. A finished workspace goes at once, as
       before: he archives many a day. Every agent with the workspace's id counts, as in the
       daemon's teardown; processes in its terminals are not known to the app and not counted.
       `workspace/confirm-workspace-archive.ts`, `subagents/unfinished-work.ts`.
     - **A long press in the agent list** asks too when an agent that is not running still waits,
       asks or has working subagents (`components/agent-list-archive.ts`).
     - **Messages held during a manual `/compact` are dropped before a stop is sent.** Pi reports
       the end of its compaction before it acknowledges an abort, so afterwards they would
       already be with Pi. The turn's own waiting prompt likewise. Each leaves an error row in the
       stopped turn, because the sender was told it was accepted; the same after a failed prompt
       and when Pi dies.
     - **A stop gives Pi 1.8 s, not 1 s, before its process is killed** (after 0.5.204). Pi answers an
       abort when it is idle, and right after a send its extensions (memory recall) can take over a
       second; the kill also ended pending `wait_for` waits without a word. 13 of 132 stops
       from 11-04 to 12-27 ended in a kill (`providers/pi/cli-runtime.ts`).
     - **Replica cache:** nothing thrown while a host is captured leaves the store subscription.
       The host keeps its last cached state (`isBehind`) and is tried again when its input
       changes. Fixtures written by the real caches of 0.5.199 and 0.5.201 guard old data.
     - **Older pages:** a tool call merged across the seam keeps the cursor of its last update.
     - **Display redactors:** 비밀번호, 비번, 암호, 패스워드 before `:` or `=` count as secret names
       (also in pi-local `wait-for/redact.ts`).

183. **A line that says where the session stands now, over its fixed name** (delta 186) — on 2026-11-19
     David-Daniel had automatic retitling stopped ("걍 처음 프롬프트를 바탕으로만 제목 짓고 그다음에는
     쭉 가는게 맞을 것 같아", delta 37). On 2026-12-26 the fixed name turned out to be only half of
     it: "세션이 완전 다른 곳으로 흘러가서 ... 그 첨 한번만 제목 정하는 걸로 했는데 이것도 헷갈리고... 제목
     문제가 아닌것 같기도 하고". So the name still never changes by itself, and a generated line
     (`nowLine` on the workspace) keeps up with the work. That line is the main one and the name is
     the muted line under it since 2026-12-30: going round about 40 sessions a day he no longer
     knew one by its first title ("뭐가 뭔지 솔직히 완전히 파악을 못하면서 하게 되는데"), so "그 지금 줄이
     메인 줄이 되게하고 그 처음에 생기는 타이틀이 하단 줄이 되게". Without a line the name is the main
     line, alone. `packages/app/src/workspace/title-lines.ts` holds that order for every place.
     - **When.** When a user prompt reaches a top-level agent, and when a turn ends with a report.
       `WorkspaceNowLine` listens to the agent manager's stream, not to the senders, so a prompt from
       the app, a schedule or another agent counts alike. Subagents, internal agents, system
       prompts, built-in commands (`/compact`, `/model`), `[wait noted]` and turns without text do
       nothing. A new workspace has no line until its first turn ends: its name was just made from
       that prompt.
     - **From what.** The last four user prompts and the last report (its first 700 characters, and
       500 from `## 결정사항` or `## Decisions`), written by the title models (newest Luna, low; never
       the session's own model). With the report, a row was found from the owner's latest request
       59% of the time, against 49% from his prompts alone. Korean or English as he last wrote;
       a scheduled run's line is Korean. Input and output pass `display-secrets.ts`.
     - **His decisions first.** When the report has a decisions section, the line starts with
       "결정 2건 대기: " and the model adds only the subject. The code counts the numbered items over
       the whole section. On the first night 2 of 12 lines were wrong about this: the model saw 500
       characters and called five decisions three, and once left them out (PO 2026-12-27). On 63
       real reports the new form counted every one right.
     - **The report decides the subject.** Once a turn has finished, the prompt says that earlier
       messages only explain the report. In a session that had moved on to other work, 11 of 26
       lines left the new work out; with the sentence 0 of 22 did (PO 2026-12-27).
     - **It stays until a newer one replaces it.** One generation per workspace at a time; the
       newest trigger wins and an older answer that comes late is dropped. A failed, empty or hung
       (60 s) generation used to clear the line; since 2026-12-30 it keeps the previous one ("왜
       없애는거지 걍 계속 있게 하던가"). The one thing a kept line may not do is claim decisions the
       newest report does not have: without a decisions section the leading "결정 N건 대기: " goes
       (and the whole line when nothing follows it), and a finished turn with one shows its count
       alone (`keepNowLine`). Archiving drops the line; stopping the daemon leaves the stored one.
     - **Not activity.** The record's `updatedAt` stays, so the line moves no row, marks nothing
       unread and sends no push.
     - **Names of scheduled runs are Korean** and say the job: 259 of 347 since 2026-12-12 were
       English, because agents write those prompts in English. A name without Hangul is generated once
       more, and their style example is Korean. Other names keep delta 165's rule.
     - **Project words.** `$PASEO_HOME/project-words.json`, `[{"word":"…","covers":"…"}]`: a new
       session that clearly belongs to one starts its name with that word. The model picks, the
       code checks the word against the file and adds it. Luna does not match a name written in
       another script, so `covers` lists both spellings, such as `위하고(WEHAGO)`. No file, no words.
     - **Where.** Both lines, in that order: every sidebar row (in branch mode the branch takes the
       name's place), the hover card, the row's accessibility label, and the chat's header. On wide
       the name comes after the menu word and takes only the width the rest leaves; the menu word
       follows the title, so it moves when the line changes. The compact header's second line starts
       with the name, which takes the width it needs; the project (unless it repeats the name) and
       the host follow only while each fits whole. The command center, dialogs, the rename field and
       the History list show the name only.
     - **Old versions.** The protocol field and the replica cache field are optional; caches of
       0.5.199 and 0.5.201 load, and one with a line loads again.
     - **Key files:** `packages/server/src/server/{workspace-now-line,workspace-now-line-generator,project-words}.ts`,
       `packages/app/src/workspace/title-lines.ts`,
       `packages/app/src/components/sidebar/sidebar-workspace-row-content.tsx`,
       `packages/app/src/screens/workspace/workspace-screen.tsx`. Checks: the tests beside them and
       `packages/app/e2e/browser/sidebar-now-line.spec.ts` (`NOW_LINE_SHOTS_DIR` saves pictures).

184. **An agent's click is a real click in every tab, and the person typing notices nothing** (delta 187) —
     PO 2026-12-26: "한국 사이트 특성상 클릭이나 타이핑 어려운것들도 지난 내역들 싹다 봐서 개선할 것 또
     있나". In a tab nobody was in, every click was made by page script (`isTrusted` false), which
     security keypads, some date boxes and maps ignore. A real press takes the keyboard into the
     clicked tab, so it was only used where the person already was. The idea of the focus guard is
     upstream #11158; the mechanism is our own, because theirs refuses the click while an input
     method composes and proves itself with synthetic typing.
     - **The guard.** Main asks the app page before each press; the page refuses while a key came in
       the last second, a composition is open, a mouse button is held, or the person is in another
       tab's page. Otherwise it gives the keyboard back about a millisecond after the press and stops
       the focus events at the window, so the composer keeps its popover, selection and scroll. A
       press waits up to 1.5 s for a free moment, then makes the page-made click of before, and the
       result says "page-made click because …".
     - **Measured first.** `webContents.focus()` on the host does not take the keyboard back, though
       typing sent with `sendInputEvent` looks as if it did; focus given back inside the blur event
       does nothing. Without the rule, clicks during Hangul typing turned 한글입력 into ㅎㅏㄴㄱㅡㄹ….
     - **Where a real press is not made.** The element is clipped or lets clicks through (page-made
       events still reach it, delta 24), a `<select>` (it would open a native list on the owner's
       screen), and the browser's own drag and drop. A covered element still fails and names the
       cover. An agent's right click no longer opens the app's context menu.
     - **Cross-origin frames.** A press goes through the frame's own DevTools target: the tab's own
       mouse events do not reach a frame of a parked tab. Hover too, and `browser_drag` now takes
       two refs of one such frame.
     - **A tab on screen beside the composer** keeps reporting focus after an agent's press, or the
       menu it opened would close; the person's click into the tab ends that.
     - **Typing.** A named field that put its old value back gets the text once more key by key, and
       the command fails when that did not help either; a focusable box that is no text input gets
       keys. The browser's own date and time boxes are left out (their key order is the locale's).
     - **Upload.** A control without a file input is pressed and the file chooser it opens is
       answered instead of shown.
     - **Tabs a page opens.** `window.open` without window features was handled only by the workspace
       on screen, so an agent elsewhere was told "opened a new tab" and never found it (WEHAGO's
       voucher window, 2026-12-10). It now opens in its own workspace, and in the background when an
       agent's input opened it, as popups already did.
     - **Off switch.** `browser.realClicks: false` in `desktop-settings.json`, read at app start.
     - **Checks.** `browser-real-clicks.electron.mjs` in the browser-tabs E2E: the same list in a
       parked and a split-pane tab, with exact outcomes; with `PASEO_DESKTOP_BROWSER_REAL_KEYS=1`
       real macOS keys and Hangul composition go into the composer while an agent clicks. `main.log`
       has one `[browser-press]` line per click (`real` or `page-made` with the reason) and one per
       return of the keyboard (`focus-back` with its time, `focus-lost`).
     - **Key files:** `packages/app/src/desktop/browser/automation/press-guard.ts`,
       `packages/desktop/src/features/browser-automation/{press-guard,element-press,file-chooser,typed-value,actionability,ipc,service}.ts`,
       `packages/app/src/desktop/browser/new-tab-requests/index.ts`. The one-call security keypad
       lives in pi-local (`extensions/browser-credential-broker/keypad.ts`).

185. **Dependencies at their newest, majors included** (delta 188) — PO 2026-12-26: "의존성
     업데이트좀 안전한거만 다만 최신버전으로 가능하면 모두다". Every dependency is at the newest release
     of its major, and each major that needed no or a trivial code change is adopted. No screen
     changes. Electron stays 45.8.2, the newest.
     - **Majors adopted.** Server: express 5, uuid 14, dotenv 18, which 7, strip-ansi 8,
       rotating-file-stream 4, @isaacs/ttlcache 3, p-memoize 9, openai 7, @anthropic-ai/sdk 1,
       @babel/parser 8, mnemonic-id 4, esbuild 0.28, @huggingface/tokenizers 0.3 (same ids on
       10,883 real lines, so the History index stays valid). CLI: commander 15, chalk 6,
       mime-types 3. Tooling: concurrently 10, js-yaml 5, knip 6, sharp 0.35, wait-on 9,
       jsdom 31, the 2026-07-07 tsgo preview. Website: vite 8, plugin-react 6, TanStack Start
       1.170 and Router 1.172, vite-tsconfig-paths 6, workers-types 5, framer-motion 15.
     - **What behaves differently.** The CLI refuses extra arguments ("too many arguments for
       'status'"); before, it dropped them silently, so an unquoted multi-word prompt sent its
       first word. Rotated daemon logs are named `YYYYMMDD-HHMM-1-daemon.log`, not `-01-`; the
       files the old version wrote are still counted and removed.
     - **Brand files** were regenerated because sharp 0.35 compresses PNG differently and
       `brand:check` compares bytes; every decoded pixel is the same, `.icns` and `.ico` included.
     - **Held, with what each would take.**
       - zod-aot 0.22: from 0.21.6 a missing key is refused where the schema is `z.unknown()`. JSON
         drops `undefined`, so the app would refuse a `plugin.rpc.invoke.response` whose handler
         returned nothing; 0.20.5 accepts it and **no test covers it**. Make such wire fields
         optional and add that test first.
       - TypeScript 7: the emitted JavaScript is identical, but `unistyles-module-scope.test.ts`
         uses the JavaScript API it no longer has, and `expo-two-way-audio` needs `rootDir`.
       - vitest 5: needs `@types/node` 22 or newer in every package.
       - oxlint 1.99 with tsgolint 7: over 1,000 new findings. oxfmt 0.84: reformats 16 files, which
         makes upstream picks conflict.
       - i18next 27 with react-i18next 18: type errors in four app files, then a look at the screens.
       - eas-cli 28: hoists Expo SDK 55 config plugins above the SDK 54 prebuild. Goes with Expo.
       - @cloudflare/vite-plugin 2: no longer reads `wrangler.toml`.
       - ai 7: has no MCP client any more; three end-to-end tests use it.
       - Not tried, visible or tied to Expo: mermaid 13, lucide-react-native 1, the app's
         markdown-it 15, eslint 10, @types/jest 30. Not in scope: Expo 58, React Native and its
         native modules, React, xterm betas, onnxruntime-node, sherpa-onnx, node-pty, ACP SDK 2.
     - **Checked** on a signed copy with its own home and port: the CLI and a Pi agent against its
       daemon, the agent MCP route and its errors, a preview link with a Korean file name, static
       files and the web UI, the browser-tabs E2E.

186. **The session task list is gone** (delta 189) — PO 2026-12-27: "그 task list daseo에서도없앨까 …
     나는 요즘 아예안봐서". Removes the interface of deltas 57, 95, 101 and 143, and pi-local no longer
     installs the `todo` tool.
     - **Removed.** The right panel on every layout with its header toggle, resize handle, swipe
       from the right edge, `Cmd+E` (and `Ctrl+E`, ``Ctrl+` ``) and its settings row; the task line
       above the composer in focus mode. The chat takes the width. On the unfolded Fold the left
       sidebar no longer yields to an open panel.
     - **Stored state.** `panel-state` version 15 drops `desktop.fileExplorerOpen` and
       `explorerWidth`. The schema still reads both: it is strict, and refusing them would reset
       every other stored panel choice.
     - **Kept.** The protocol fields, the server's task parsing (other providers, old apps, and the
       steps on the background line and subagent rows), and the transcript's todo rows.
     - **`Cmd+.` (`Ctrl+.`)** toggled both sidebars. It is now a second key for the left one, without
       a settings row, and "Toggle both sidebars" is gone. A custom key stored for a removed
       shortcut is ignored.
     - **Left without a reader, because it is upstream code:** `agentTasks` and `taskSnapshot` in the
       session store and the timeline reducers; the `file-explorer` target of `mobile-panels/`;
       `useHasOwnedWindowChromeObstruction` in `utils/desktop-window.tsx`.
     - **Checks.** `stores/panel-store/state.test.ts`, `components/desktop-sidebar-layout.test.ts`,
       `e2e/browser/no-task-rail.spec.ts` (three widths, with and without recorded tasks, from a
       state stored with the rail open; `NO_TASK_RAIL_SHOTS_DIR` saves pictures).
     - **Key files:** `packages/app/src/screens/workspace/workspace-screen.tsx`,
       `components/app-surface-frame.tsx`, `stores/panel-store/{state,index}.ts`.

187. **An agent reaches every control a person can see, presses nothing it was not shown, and gets the
     whole picture** (delta 190) — PO 2026-12-28: "daseo browser 버그나 엣지케이스나 고쳐야 되는거
     싹다 고쳐줘". The audit drove the installed 0.5.207 with torture pages
     (`~/.pi/agent/plans/-Users-ddgk/data/browser-audit-20261228/`) and read 14,000 calls of two
     weeks: 473 times in six days an agent pressed or filled with page code instead of the tools.
     - **Refs.** Numbers only go up, per tab and per frame, whatever document is loaded. Until then a
       frame that loaded another page started again at `@f1e1`, and an old "Cancel A" pressed "Pay
       B". A snapshot with `ref` starts at that element and leaves every other ref alone; it used to
       walk the capped page, answer "stale" for a ref `browser_find` had just given, and throw the
       good refs away. A failed snapshot changes no ref.
     - **Seen.** A `visibility:hidden` element's visible children (Fluent UI dialogs), styled opacity-0
       checkboxes, radios, file inputs and selects when something is drawn for them, unrendered ones
       through their label, links without a box of their own, image-map areas. Not seen: the closed
       part of `<details>`, `content-visibility:hidden`, a transparent control with nothing drawn for
       it. `inert=true` marks what lies behind a dialog; it has no ref and an old one is refused.
     - **Pressed.** When the middle is covered, other points of the visible part are tried, line by
       line for a wrapped link; an element covered everywhere still fails and names the cover. A
       checkbox under its own styling is pressed through its label. What never stands still is
       clicked by page events after the wait, and the text says so. A page-made click carries point,
       keys and count.
     - **Pictures.** Chromium draws an embedded page only as far as the app window reaches plus 30%, so
       a tab larger than that was cut without a word (1280x1500 came as 1280x1365) or squeezed. The
       tab is drawn whole for the picture (`whole-tab-drawing.ts`): a transform behind the 1x1 parked
       surface, and a still of the surface when the tab is open in a pane. A picture that is not whole
       fails. A full page is taken at its height at the start; one too tall for the bitmap limit, or
       too slow for the 30 s, is cut and the text says where and why. What is fixed or sticky is judged per tile, so a header that turns
       fixed on scroll does not repeat over the content; a fixed `::before` or CSS background still
       can. PNG encoding left the main process's thread.
     - **Time.** `time-limits.ts` in the protocol package is the one table: the desktop ends each
       command at its limit, the daemon's is always longer. A page whose style sheet or script never
       comes is answered after 10 s as it is, naming the file.
     - **Dead tab.** Reload and navigate end the process of a page whose script never ends and load
       again. When another tab lives in that process it is not ended: the normal load is tried, and
       only when no page comes does the command fail, naming that tab. Electron throws on the frames
       of a tab whose process ended (`detached` tells), so one discarded tab made every such reload
       fail in 0.5.208, and kept a changed shortcut from the tabs after it.
     - **Truth.** `browser_fill` reads the field back: read-only, over `maxlength`, or not taken fails
       (pi-local reads the words "read-only" and "at most N"). `browser_type` puts the caret at the end.
       Text without a ref no longer lands in the field that had the focus before (Chromium inserts at
       the last text selection). A navigate right after new_tab is not answered with the tab's first
       page (1 of 80 before). An unknown key name fails. A second agent cannot wipe a running network
       capture. A download is still found after a wait that ran out. A new tab's id is in the click's answer.
     - **The owner's screen.** No file chooser, date or colour picker, select list or suggestion list
       opens from an agent's click, key, text or page code.
     - **Key files:** `packages/desktop/src/features/browser-automation/{aria-snapshot-script,snapshot-engine,actionability,full-page-capture,pinned-elements,file-chooser,renderer-health,service}.ts`,
       `packages/app/src/desktop/browser/automation/whole-tab-drawing.ts`,
       `packages/protocol/src/browser-automation/time-limits.ts`,
       `packages/desktop/e2e/browser-pictures.electron.mjs`.

188. **A browser command survives the page going to another document, and a wait answers when it is
     true** (delta 191) — PO 2026-12-30: "엔진은 안뜯어고쳐도 나머지는 싹다 … 궁극적 개선해줘". All 488
     failed or stopped browser calls of two days were read. Repro pages:
     `~/.pi/agent/plans/-Users-ddgk/data/browser-rebuild-20261230/`.
     - **Lost scripts.** Electron never settles `executeJavaScript` when the script's document is
       replaced first. A wait sat out its time on a page where its condition was true, a snapshot or
       find its 20 s, a settle its 4 s, and the check before a command called the page busy. Every
       page script now ends with `DocumentReplacedError` 250 ms after the commit
       (`replaced-document.ts`); a frame's script the same way after `did-frame-navigate`. Waits ask
       the new document within their own deadline; snapshot, find, and logs ask it once.
     - **Nothing that acts runs twice, or on the new page.** Its answer says it may have taken effect.
       Failing fast opened a trap that hanging had hidden: the picker guard and the effect probe swallow
       a failed script, and the click after them would have landed on the page that had just come. Both
       now stop the input when the document changed.
     - **Text in frames.** Frames are asked beside the page and each at its own pace; one frame whose
       thread was busy held every hit for up to 3 s and the wait past its deadline.
     - **A wait script that throws** while the document has no body or is being parsed is "not yet"; on a
       loaded page it fails at once, as before.
     - **Resize right after a new tab.** The empty document a tab starts with often never takes a new
       size, and the resize failed while the first page came in the right one. A tab still without a page
       after the 1.5 s has its size.
     - **Settling.** Two kinds of request no longer hold it. An answer whose `content-length` has come
       in full: Chromium reports the end only once the page reads the body, and chatgpt.com leaves two
       unread on every load. And what the tab's previous document left open. Not a rule: "the head has
       come" (a slow search sends that first). claude.ai signed in still runs to the 4 s: its open
       answers are compressed and carry no length, so nothing shows that they are whole.
     - **Key files:** `packages/desktop/src/features/browser-automation/{replaced-document,service,ipc,page-settle,network-capture,renderer-health,file-chooser,input-effect,frame-input}.ts`.

189. **Sidebar rows glide to their new place, and two windows open at once** (delta 192) — PO
     2026-12-31, after a comparison with Orca: 45-72 sessions are created and 47-69 archived a day,
     and each made the rows under it jump.
     - **Glide (web and desktop).** `SidebarListGlide` wraps the content of the project and the status
       list. On a create, archive, pin, fold, "Show more" or a move between groups, rows slide in
       180 ms (`MOTION_DURATION_MS.base`) from where they were drawn; new rows, and a row that jumps
       past others (sliding, it would be drawn over their text), stay unseen for the first 40%. It compares one order string and reads no layout while that is the same, so names,
       spinners and now lines cost nothing. "Show more" is state inside a group and announces itself
       through a context.
     - **Traps.** An interrupted slide starts where the row is drawn, not at its old layout place. A row
       with a transform turns off Chromium's scroll anchoring, so a scrolled list is held by the glide
       itself. The boxes around the rows are at the new places from the first frame and took the
       clicks, so during a slide only the rows take pointer events.
     - **No glide** with reduced motion, in a hidden window, on first paint, while dragging or for the
       drop (`data-dragging` in `draggable-list.web.tsx`), on a host filter change, or when more than
       24 rows come at once.
     - **Windows.** The command palette and the add-project window use `animationType="none"` on web:
       react-native-web's fade took 250 ms. Native keeps the fade; both are drawn on an unfolded phone.
     - **Not taken:** motion on the phone (Reanimated entry and exit crashed Android), clones of leaving
       rows, a `MutationObserver` (stale positions, and it wakes on every spinner tick).
     - **Key files:** `packages/app/src/components/sidebar/{sidebar-list-glide.web,sidebar-list-order,use-limited-sidebar-group}.ts*`,
       `packages/app/src/components/{sidebar-workspace-list,sidebar/sidebar-status-list}.tsx`.

190. **An opened chat is current at once** (delta 193; extends deltas 146 and 161) — PO 2026-12-31:
     "누르면 그 이전 대화내역이 뜨다가 한참 있다가 최신으로 변하는데". A chat that was not loaded was read file by file on
     every open, by the page, the prompt outline and the resume separately; the app then waited for
     the subscription answer before asking for rows, drew the oldest missing page first, and asked
     again for the latest.
     - **One read, one file.** `FileBackedAgentTimelineStore` shares one disk read per agent and
       reads loose rows 32 at a time. An agent that leaves memory (idle unload or close) is bundled
       into `rows.jsonl` once at least 64 rows and 5% of its timeline are loose; the periodic sweep
       does the same for unloaded, unarchived agents, latest activity first, before the archived
       ones. One agent at a time, 250 ms apart, none after a shutdown began. Same switch as before
       (`PASEO_TIMELINE_COMPACTION`, login shell environment); `expandTimeline` stays the rollback.
     - **Compaction in the way of nobody.** It streams row by row and checks the file it wrote by
       seq list and SHA-256, so it no longer holds a timeline in memory. It pauses while any
       timeline is being read from disk and gives up, changing nothing, when its agent is loaded. A
       read that finds a listed loose file gone takes the row from the bundle in the same pass;
       before, unlinking a large timeline could use up three listings and fail the open.
     - **Page behind the subscription.** The app sends the page request right after
       `set_subscription` without waiting. The daemon installs a subscription before it reads the
       next message, so later rows arrive live. A page whose subscription failed does not count. An
       agent that loads during its own stored read answers from memory.
     - **Protocol.** `fetch_agent_timeline_request` gains optional `overflow: "tail"` (more than one
       page newer: latest tail with `reset: true`) and `background: true` (never start the agent,
       keep nothing in memory). `server_info.features.backgroundTimelineFetch` gates the fill. An
       older daemon's oldest missing page is dropped before it is drawn. An overflow tail that ends
       before the chat does is dropped.
     - **Background fill.** `background-timeline-fill.ts`: once the visible chat is current, one
       page at a time for the ten most recently active open chats, once more when one finishes, only
       while the app is active. It decides what the first frame shows; an open always catches up by
       itself.
     - **Cost.** More bytes written (each bundling rewrites the timeline: about 0.7 to 1.5 GB a day
       at 68 to 81 unloads a day), and more traffic when the app returns and nothing is pressed.
     - **Measured, press to latest rows, p50, before → after.** Typical chat, not loaded: web
       0.6-1.0 s → 0.10-0.12 s, phone with 250 ms added round trip 0.9-1.4 s → 0.5-0.7 s. Filled:
       web 0.06 s and phone 0.2-0.3 s, on the first frame in 140 of 140 presses (before 0.5-1.3 s).
       About 10,000 rows, not loaded: web 2.8-7.2 s → 0.7-0.9 s, worst 3.8 s. Daemon memory 802-822
       → 643-649 MB, CPU 10.8-14.0 → 6.1-6.8 s for the same workload. Phone return with nothing
       pressed: 20 → 196 KB, 0.53 → 0.81 CPU-s.
     - **Key files:**
       `packages/server/src/server/agent/{file-backed-agent-timeline-store,timeline-row-files,timeline-compaction-sweeper}.ts`,
       `packages/server/src/server/session.ts` (`resolveTimelinePageSource`),
       `packages/app/src/timeline/{viewed-timeline-sync,background-timeline-fill,fetch-agent-timeline-once,timeline-sync-plan}.ts`.

191. **A schedule is stored with a provider that exists, and a run that could not start is tried
     once more** (delta 194; extends deltas 141 and 169) — PO 2027-01-01. Eight schedules were
     stored as provider `pi-claude`, model `claude-opus-5-6` (the bare model id of
     `pi/pi-claude/claude-opus-5-6`). `create_agent` corrected that spelling, schedules did not.
     All six that came due failed with "Provider pi-claude is not configured", and `maxRuns: 1`
     then marked them completed.
     - **One rule.** `resolveProviderModelValue` serves `create_agent` and `ScheduleService`
       (`create`, `createOrReplace`, `update` when provider or model changes), so MCP, the app and
       the CLI all pass it. An unregistered provider is corrected when exactly one provider lists
       the whole value as a model id, otherwise refused with `create_agent`'s error text. MCP
       `create_schedule` corrects before it inherits the caller's mode and effort. An omitted
       provider inherits as before.
     - **Stored schedules.** One with a wrong provider is corrected in its file when it runs, or
       when the same name is registered again, so the replacement does not fire next to it.
     - **Second attempt.** A scheduled new-agent run that fails before any agent existed stays one
       run and is tried once more two minutes later. It counts against `maxRuns` only when that
       attempt ends. This includes a launch cut off by a daemon restart. Not tried again: a missing
       working directory, an unknown provider, "run now" (the caller sees the error), heartbeats, a
       paused schedule.
     - **Waiting state.** A waiting run is `running` with `endedAt` and `error` set; a second attempt
       in progress is `running` with only `error` set. Clients show both as running. New slots of
       the schedule wait for it.
     - **Never two agents.** The claim is one serialized file update, and a restart during the second
       attempt ends the run. Before each decision the agent store is searched for the run's
       `paseo.schedule-run` label, which also finds an agent whose id never reached the run record.
     - **Limits.** More than an hour after the first attempt started the second is given up. "Run
       now" takes the waiting attempt. A new cadence or a repeated registration drops the waiting
       run, which would otherwise use up a one-off before its new time.
     - **Notice.** The phone hears of the final failure only. Its text still carries the id, not the
       title.
     - **Failed is visible.** The schedule summary carries an optional `lastRunFailed` (the latest
       ended run failed; computed in `schedule-session.ts`, not stored). On the Schedules screen a
       completed schedule with it says "Failed" in the error colour, where a failed one-off used to
       say "Finished" like one that worked. This holds after its expiry too. Active and paused
       schedules keep their label, and with an older daemon the row says "Finished" as before.
     - **Key files:** `packages/server/src/server/agent/tools/{provider-model-value,paseo-tools}.ts`,
       `packages/server/src/server/schedule/service.ts`, `bootstrap.ts`,
       `session/schedule/schedule-session.ts`, `packages/protocol/src/schedule/types.ts`,
       `packages/app/src/schedules/schedule-derivation.ts`; tests `service.test.ts`
       (both "(delta 194)" blocks), `service.automation-policy.test.ts`, `agent/mcp-server.test.ts`.
     - Takes effect with the next release and daemon restart; the label also needs the new app.

## Build & ship (Mac mini)

- Before either platform build, run `npm run brand:check`; generated DΛ assets must match the
  canonical mark and manifest. Mac: build with `node scripts/build-daseo-mac.mjs`, never bare
  `npm run build:desktop` (David-Daniel 2026-12-16: the Daseo build runs last). It waits, checking every
  minute, until macOS pressure is below 2 and free memory is at least 45% twice in a row (the
  Android route's thresholds; up to 6 hours, `--max-wait-min=N`, `--no-wait` skips), then runs
  `brand:check` and `npm run build:desktop -- --publish never --mac --arm64 --dir` under
  `taskpolicy -b` and `nice 20`. The 0.5.184 build ran unthrottled into a busy Mac and took swap
  from 2.5 to 13.8 GB. Then run
  `node packages/desktop/scripts/daseo-app-package.mjs packages/desktop/release/mac-arm64/Paseo.app <product-version> <mac-build-version> $(git rev-parse HEAD)`
  followed by
  `node packages/desktop/scripts/daseo-code-sign.mjs packages/desktop/release/mac-arm64/Paseo.app`.
  Verify `Contents/Resources/daseo-distribution.json` exists and `app-update.yml` does not before
  signing or activation.
  The signer requires the stable `Daseo Local Code Signing` identity and intentionally refuses an
  ad-hoc fallback. Stage the signed bundle to `~/Applications/Paseo Local Patch.app`, rename only
  the outer installed directory to `/Applications/Daseo.app`. Run the idle-gated activation script (its waits call
  `"${DASEO_NODE:-node}" packages/desktop/scripts/daseo-activation-gate.mjs --cli "$NEW_CLI"`, once
  before the smoke test and once with `--settle-seconds 0` right before quitting; delta 44)
  through
  `node packages/desktop/scripts/daseo-activate-once.mjs /absolute/path/to/activate-daseo-<version>.sh`,
  after both artifacts are published: it runs the paired-release check first and queues the APK
  for the Fold after arming (see "Product version policy").
  The launcher removes any ambient `FORCE_NOW` and `DASEO_PHONE_ADB` inherited through an older
  Daseo process (the new app hands its environment to every session); pass the
  explicit `--force-now` flag only after immediate restart approval. It detaches one unsupervised
  process so it survives the current daemon stopping and
  exits permanently with the script. Never use `launchctl submit` or `KeepAlive` for activation;
  either one can relaunch a successful finalizer into an endless app/daemon replacement loop.
  Never change `CFBundleName`, `CFBundleExecutable`, helper names, bundle IDs, or the user-data
  path. **The `Paseo Daemon` process survives app swaps — always restart it too** (see
  `~/.paseo/restart-daemon-local5.sh` pattern).
- Android: verify the ignored personal Firebase config exists, use JDK 17 and the Android 36
  SDK (`JAVA_HOME=$(/usr/libexec/java_home -v 17)`,
  `ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`), then run
  `npm run build:daseo:android` from the repository root for the Fold arm64 download.
  It first runs `brand:check` and `build:app-deps` from the checkout: Metro bundles the app's
  workspace packages from their gitignored `dist/` and `build/` output, and before 0.5.116 the
  script reused whatever an earlier build had left there, so an APK could embed one source commit
  while bundling package code from an older one (a fresh checkout failed at the JS bundle).
  This carries APP_VARIANT and source commit through both prebuild and Gradle: expo-constants
  regenerates embedded config during Gradle, so setting the variant only for prebuild is unsafe.
  The command checks native and embedded package/version/name, direct FCM, source commit and
  the stable APK signer before accepting the artifact. `npm run test:daseo:release` covers these
  contracts and real repeated skill installation.
  The same command decides where the Gradle build runs and prints
  `execution: mac|github (reason; free %, level)`: at macOS memory pressure level 2 or more, or
  under 45% free memory (`kern.memorystatus_level`), or when that signal cannot be read, it
  dispatches `daseo-android-apk-poc.yml` on `dgk-dev/daseo` for HEAD (which must already be on the
  fork), watches it with `gh run watch`, downloads the artifact to the Mac build's APK path, and
  runs the same identity and signer checks; otherwise it builds on the Mac (about 2 minutes, java
  3.5-6.9 GiB; GitHub takes 13-17 minutes). `--local` or `--github` forces a route, `--dry-run`
  prints the decision only. The final JSON line carries `builtBy` for the release manifest. Do not
  run Gradle by hand to get around it: the Mac builds it replaced showed up in five memory pressure
  snapshots on 2026-11-14..16. Artifacts live in
  `~/paseo-builds/`, served at `https://mac.tail29eaf5.ts.net/`. The Fold install goes through
  the paired-release queue, not `phone install`, which picks the first adb device.
- The Mac bundle embeds its exact source commit; the release manifest records source commits and
  hashes for both Mac and Android artifacts. Build both from the same release commit, every
  release. Push with the `dgk-dev` GitHub account, then switch `gh` back to `ax-dfcorp`.
  Use `gh auth switch -u dgk-dev` and check `gh api user --jq .login` for API calls as dgk-dev:
  `gh auth token -u dgk-dev` returns ax-dfcorp's token on this Mac (2026-11-13), which is read-only
  on the fork (403 "Must have admin rights" or "You must have push access"). Pushing a commit that
  changes `.github/workflows/` needs the `workflow` scope dgk-dev's token lacks; push that one over
  SSH (`git push git@github.com-dgk-dev:dgk-dev/daseo.git main`).
- GitHub Actions on `dgk-dev/daseo` (enabled 2026-11-13 for the APK workflow): the upstream
  workflows that start by themselves on push, tag, pull request, or release are disabled in the
  repository (`gh workflow disable`, no file change, so cherry-picks of them still apply): Android
  APK Release, CI, Deploy App, Deploy Website, Desktop Release, Docker, Nix Update Hash, Nix, and
  Release Notes Sync. Before that, every main push ran CI and Docker (about 2.9 GB of caches and
  artifacts that day), and the `v0.5.115` tag push ran the release workflows: Release Notes Sync
  created a public "Paseo v0.5.115" GitHub release on the fork. The fork's process uses none of
  them; full test suites run locally per file. Enabled: `Daseo Android APK (PoC)` (manual), and
  the manual-only Deploy Relay and Desktop Rollout. Re-enable one as dgk-dev with
  `gh workflow enable "<name>" -R dgk-dev/daseo`.
