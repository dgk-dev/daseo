# Timeline sync

Agent chat delivery has two paths:

1. **Live stream** — `agent_stream` WebSocket messages for immediacy. These may be delta-shaped lifecycle updates.
2. **Authoritative history** — `fetch_agent_timeline_request` for correctness. This always returns full projected timeline items, never lifecycle deltas.

The invariants are:

> A continuously subscribed client applies every committed row in order. Opening or resuming an
> agent establishes the daemon's current tail in one bounded request, with older history reachable
> through backward pagination.

Tool output is bounded before it enters either delivery path. Canonical shell tool output is sliced
to 64 KiB, and the same bounded item is used for durable timeline rows and live stream events.
Provider history hydration applies the same rule so reopening an agent cannot restore an oversized
tool payload.

## Presence is not delivery

Client heartbeat reports presence:

- device type
- app visibility
- focused agent
- last activity time

Heartbeat is used for notification routing. It must not be used as a correctness gate for `agent_stream` delivery. A stale mobile focus heartbeat may affect whether the user gets notified; it must not make timeline rows disappear from the live stream.

## Gap recovery is paged but complete

Large unbounded timeline responses can exceed relay frame limits, so catch-up uses bounded pages. Bounded does not mean partial.

Page limits are projected-item targets. A tool call lifecycle is one projected item even if it spans many source sequence numbers, and assistant/reasoning chunks are merged before counting. The response carries `seqStart`, `seqEnd`, `sourceSeqRanges`, and `collapsed` so clients can advance sequence cursors without rendering delta rows.

When live delivery detects a sequence gap, the app fetches `direction: "after"`. If the daemon
responds with `hasNewer: true`, the app immediately fetches the next page from `endCursor`. Gap
recovery is complete only when `hasNewer: false`.

Initialization timeouts guard lack of catch-up progress, not the full multi-page sync. A successful page that queues the next `after` page refreshes the watchdog.

Opening or resuming an agent reaches the latest rows in one bounded answer. Older history remains
user-driven by scrolling upward.

A failed catch-up or subscription reconcile retries on its own, doubling from 1s to a 30s ceiling.
A fixed 1s retry turned a persistent daemon-side refusal — a Codex thread that already has an active
writer, say — into a request and a log line every second on an idle app. The delay resets on success,
reconnect, delivery-mode change, and visibility change, so recovery is still immediate once the
condition clears.

Background retries are silent. The retry the user presses in the sync-error callout is a fallible
user action and owns its pending state: `retrying` is a status the sync model publishes, not a React
boolean, so the button reports in-flight and the callout returns to `error` when the attempt fails.

Reaching the history-start threshold loads one older page and preserves the visible content anchor.
Cursor progress does not trigger another page. The user must leave and return to the threshold unless
the anchored page still leaves the viewport at history start, as with short or compacted content; in
that case pagination continues as one loading operation until the page fills the viewport or history
is exhausted.

## Durable item anchors

Provider message IDs are not guaranteed for every displayed item. Paseo-generated system errors are one example. Rendered item indices are not durable either because pagination and projection can merge source rows.

Actions that address a point in chat history, such as Fork, use the daemon timeline `epoch` plus the projected item's `seqEnd`. The app carries that position on the rendered assistant item for both live and fetched history. When adjacent projected chunks merge, the merged item retains the newer chunk's position.

The daemon validates that the epoch is current and the exact source sequence still exists before slicing rows. It slices before projection so later lifecycle updates cannot leak into the selected context.

## Resume behavior

Opening, reconnecting, or revisiting after a selective-delivery coverage gap asks for what is new
since the local end cursor, or for the latest tail when there is none. The `after` request carries
`overflow: "tail"`: when more than one page is newer, the daemon answers the latest tail with
`reset: true`, so a chat changes once however far behind it was. An older daemon ignores the field and
answers the oldest missing page; the app drops that page before it is drawn and asks for the tail.
Focus alone does not mutate timeline state; a response is compared with the local authoritative range
first.

The page request goes out right behind the subscription, on the same socket, without waiting for its
answer. The daemon installs a subscription before it reads the next message, so every row the page
does not hold arrives live; a live row that arrives first is a gap the page already in flight covers.
If the subscription fails, that page proves nothing about later rows and the chat catches up again.
An agent that loads while its stored timeline is being read answers from memory, because it may
have streamed rows the stored copy lacks.

- The same epoch and `window.maxSeq` is an exact display no-op. The app advances synchronization
  bookkeeping without replacing timeline arrays, preserving an upward-scrolled viewport.
- When the page overlaps or is adjacent to the local end cursor, only projected items newer than
  that cursor are applied. Already-covered rows are not replayed.
- A tail that ends before the local end cursor was overtaken by a later page or by live rows and is
  dropped, unless the daemon flags the reset as a stale cursor or a gap.
- A true middle gap, epoch change, or rewind atomically replaces stale canonical history with the
  latest tail. The replacement reconciles positioned live rows beyond its coverage and unresolved
  local submissions; it never retains two discontiguous canonical ranges.

The installed tail carries `hasOlder`, so history skipped by a replacement remains reachable through
ordinary backward pagination. A backward page is accepted only when it is adjacent to the current
history start; a response requested from a pre-replacement range is stale and is discarded.

## Client replica lifetime

The host runtime owns each session replica for as long as the host remains registered. React
providers attach message handlers and UI integrations to that replica, but mounting or unmounting a
provider must not create or clear it. A provider can remount during Fast Refresh or ordinary UI
recomposition while the runtime still owns the same directory snapshot and timeline cursors.

Removing the host from the registry is the destructive boundary: it stops the runtime and clears the
session and host-scoped setup state together.

The durable replica cache keeps up to 20 recently focused agent timelines per host, separate from
the ten-agent hot subscription limit. Each chat has its own storage value; a timeline-only update
must not rewrite the other cached chats or the directory index. Restore applies the focused chat
first and hydrates the others in the background without replacing newer network or live state.
Version 8 migrates by writing chat values before publishing the new index; evicted values and
interrupted-write orphans are removed. The total UTF-8 byte budget still bounds all cache values.

It persists synchronization authority for each only when it can store that timeline's complete current canonical window losslessly. The stored range describes those exact items: `startSeq` drives
older pagination and `endSeq` drives forward catch-up. Restore paints the items immediately, requests
`after endSeq`, and requests `before startSeq` when the user loads older history.

Live gap recovery pages forward until current; it never asks for the overflow tail.

If the canonical window exceeds the cache item limit, contains a discontiguous retained range, has a
live head, or includes presentation data the cache cannot encode losslessly, persistence drops the
range and keeps a display-only tail. Restore then uses the ordinary bounded `tail` bootstrap. Never
slice items while retaining the pre-slice range; that falsely certifies discarded source rows.

Live rows received between cache paint and catch-up stay in the separate live head and reconcile with
the authoritative range through the existing forward-page path. The cache does not persist sync
generation or unreconciled local submissions.

Every daemon-derived live item carries its timeline epoch and sequence position. Bootstrap
replacement keeps only positioned rows newer than the page it installs, while unresolved local
user presentations identify themselves by having client identity without a timeline position. This
prevents a page from duplicating rows it already covers without coupling display continuity to the
shorter-lived submission registry. Unreconciled local presentations are not persisted in the durable
replica cache.

## Selective and legacy delivery

The app chooses one delivery policy from `server_info.features.selectiveAgentTimeline`:

- Selective daemons receive every agent visible in any pane plus the most recently viewed hidden
  agents, up to ten subscribed agents. Visible agents always win: if more than ten are visible,
  they all remain subscribed and no hidden agent does. The limit bounds live traffic. Each mounted screen publishes its visible agents under
  its own source id and clears only that id: a screen remounting in one commit runs the new
  instance's publish before the old instance's cleanup, so a shared id would empty the visible set. Switching and app backgrounding preserve
  this connection-scoped hot set, so returning to an agent still covered by it needs no catch-up.
  Losing window keyboard focus does not make a selected pane invisible. Disconnecting clears hidden
  hot agents; reconnect restores the currently visible set before authoritative catch-up.
  The daemon keeps subscriptions per socket, so a new socket starts with none. The sync therefore
  keys reconnects on the host runtime's connection epoch, not on seeing a disconnect: a new epoch
  while connected resets it as a disconnect followed by a connect. A React boolean can go
  `true → true` across a reconnect. Revisiting
  an evicted retained timeline displays its cached state immediately while authoritative catch-up
  advances it to the current tail.
- Legacy daemons keep globally streaming agent timelines. Visibility still triggers the existing
  authoritative catch-up, but the app does not issue selective-subscription RPCs.

This policy is owned by `viewed-timeline-sync.ts`; downstream reducers do not branch on daemon
version.

On native, every resubscription, catch-up, and return to the app writes one `[return-sync]` info
line (store end seq beside the list's newest drawn row). Read them from the phone with
`phone_logs` before guessing whether a stale chat lacked data or drawing.

## Background fill

A hidden chat without a subscription still gets its latest rows before it is pressed
(`background-timeline-fill.ts`): once the visible chat is current, one bounded page at a time for the
ten most recently active open chats, and once more when one of them finishes. Open means unarchived
and started by a person, or opened before.

- The fill decides only what the first frame shows. Opening a chat always catches up, because status
  and update time, which let a fill be skipped, do not move on every row.
- It carries `background: true`, so the daemon never starts an agent for it. The app fills only from
  daemons that advertise `server_info.features.backgroundTimelineFetch`; an older one would start the
  agent of an uncached chat.
- It runs only while the app is active. A press sends its own request behind its subscription; a
  fill that answers after that catch-up finished is dropped.

## Projected pages reconcile with live presentation

A projected page is canonical state, not a sequence of live deltas. One projected item can overlap
rows already received live—for example, a tool call retained at its original display position while
its completion advances `seqEnd`, followed by a merged assistant message. The app uses
`sourceSeqRanges` to replace overlapping assistant and reasoning projections before applying the
remaining page through the existing stream reducer. It must not append full projected text to a
live prefix.

Every path that sends a message to an agent — composer send, dictation accept-and-send, queued
send-now, and the automatic queue drain in `HostRuntime` — goes through
`dispatchComposerAgentMessage` with a submission writer. There is no second transport for the same
product action: calling `client.sendAgentMessage` directly skips the submitted row and the pending
footer. Canonical user rows retain structured attachment presentation and the image count; image bytes
remain client-local, so hydration shows an unavailable-image placeholder instead of dropping an
image-only prompt.

A submitted prompt is one `UserMessageItem` row. That row is the authoritative local presentation:
its stable identity, text, timestamp, images, and attachments do not change when the provider
acknowledges it. Submission lifecycle is a separate record keyed by agent, not another row shape.
The transaction registry records two independent settlement facts: canonical acknowledgement and RPC
settlement. Canonical acknowledgement retires optimistic activity immediately. When both facts are
known, whichever arrives second deletes the record. A canonical acknowledgement that arrives first
prevents a later transport error from rolling back a prompt already observed. Durable `in_flight`
admission is also not rejection: the submitted row stays visible even when the client classified a
running turn as idle, while receipt checks back off from 1s to a 30s ceiling. Restarted daemons reject
unfinished receipts unless canonical history proves that exact command was delivered, so interrupted
commands become actionable instead of polling forever.

The daemon's accepted response waits for the correlated run start and guarantees that the canonical
submitted row has been recorded. Deferred active-turn admission may first return `in_flight`; its
receipt becomes accepted only after provider acknowledgement and canonical recording, or rejected when
that deferred dispatch fails. It publishes the accepted turn's liveness before that row, so the client
applies authoritative activity before canonical acknowledgement retires optimistic activity.
Timeline render batching does not delay lifecycle application. Directory status never settles a
submission. Overlapping sends settle independently rather than collapsing to one newest pending
message.

Daemons advertising `server_info.features.canonicalSubmittedPrompts` guarantee that every accepted
prompt carrying a client message id is recorded and streamed as a canonical `user_message` with that
same id. This includes daemon-handled commands that do not allocate a foreground turn; their submitted
row is recorded before handler output. The app tracks submission transactions only for hosts with this
capability. Older hosts keep the shipped untracked optimistic-row behavior and roll that row back on RPC
rejection.

Turn activity has one client-side replica. Lifecycle events can attach `turnId`, and agent snapshots can
expose `activeTurn: { turnId, startedAt } | null`. An identified terminal cannot close a different
identified turn; an unnamed legacy terminal can close the current turn. Snapshots, stream events,
cancellation requests, and every visible surface update the same per-agent record. The snapshot covers
both user-started foreground turns and autonomous provider turns;
foreground control ownership remains a separate daemon concern. Cancellation request identity is stored
with that record rather than in a React component, so an old request cannot clear a newer one. Submissions
remain a separate pre-turn registry and retire on canonical acknowledgement.

Canonical turns and visible responses are different boundaries. System-injected prompts are absent from
the Paseo timeline, so one visible response can span several canonical turns without a user message
between them. Layout and copy group that response together; lifecycle, timing, tool sequences, and exact
fork positions retain the canonical `turnId` boundaries.

The compatibility boundary for older daemons is snapshot normalization: running/idle status becomes an
anonymous active turn or idle state once, and downstream code consumes the same activity shape. The app
does not combine anonymous lifecycle events, timestamps, timeline rows, and resume coverage to infer a
second running state. Disconnect and replica removal remain destructive close boundaries. Elapsed time
comes only from turn liveness, never from submission records or whichever timeline rows happen to be
mounted.

The daemon records one canonical submitted user row at acceptance. Its wire `messageId` is the
submission's `clientMessageId`, so the row is born with its final identity and remains immutable on
the wire. A correlated provider echo records the provider's native identity internally without
dispatching another timeline event. Rewind resolves the wire identity to that provider identity at
the provider boundary. Daemon-handled prompts follow the same identity rule.

Content matching is limited to the dated compatibility path for daemon timelines created before
that field existed. Canonical ingestion may match only an explicit unreconciled local candidate;
the draft-create handoff is the one boundary that also permits the legacy canonical twin to have
arrived first. If provider output reaches a newly created agent pane before either user row, the
handoff establishes the missing first-prompt boundary ahead of that output instead of appending it
after the response. Generic reducers and consumers do not reimplement message identity matching.

A provider can lose that identity on its own. A restarted Pi process re-delivers the prompt it was
running and reports it as a fresh user message with only its own entry id. The daemon absorbs such
an echo into the submitted row it duplicates — same text, still unacknowledged, submitted within
the last 30 minutes — instead of recording a second row. Without that, one prompt exists twice: at
the position the user sent it and again after the response, which reads as the user's message
sliding down the transcript.

Ordinary bootstrap, same-epoch reset, and catch-up replacement preserve unmatched locally submitted
rows because a provider may never echo them. A known epoch change or rewind replaces history and
drops acknowledged local rows omitted by the new canonical epoch; every transaction not yet
acknowledged by the provider, and no other local row, crosses that destructive boundary. A cold
reset without an existing epoch is destructive because the client has no continuity anchor.

Tail rows are positioned history, so an unmatched local presentation is appended after the
canonical replacement rather than ordered by timestamps from different machines. The head is a
live overlay: cursorless items stay there during continuity replacement until canonical positions
arrive, while a destructive replacement retains only active submission transactions.

Canonical replacement owns both timeline lanes. A matching local row keeps its presentation ID and
payload while taking the canonical row's ordered position. If a live assistant head is the
canonical assistant prefix, it stays in the head lane. No row may be returned in both lanes.

## Compaction progress is not history

Compaction start and end are timeline rows because the timeline is the daemon's one ordered,
resumable channel. Only the end is history. A `loading` row survives a killed provider, a stopped
daemon, and a Mac that halts mid-compaction, so rendering it as progress puts a permanent spinner
in scrollback.

Termination is therefore guaranteed at three layers, and none of them trusts the one below it: the
provider closes its open compaction when a second one starts, when the turn reaches a terminal
state, and when its process exits; the daemon closes rows still marked `loading` when it seeds a
timeline from durable storage at registration; the app closes the rows owned by a turn when that
turn ends. A terminal row carries `outcome` — absent for success, `failed` or `canceled` otherwise —
so an interrupted compaction never presents as a completed one. `status` stays `loading | completed`
on the wire so older apps keep parsing terminal rows.

App termination is scoped to the ending turn's id. A manual `/compact` runs out of band with no
turn, so its row carries no `turnId` and the app never closes it; the provider, the daemon seed, and
process exit already own it. Closing every open row on any terminal turn is what marked a running
compaction as interrupted while it was still working, and then left a second row when the real end
arrived.

The app renders terminal rows only. An open compaction becomes turn-footer status with its own
elapsed clock, and the footer mounts on that status alone — requiring a live turn is what left a
manual `/compact` with nothing on screen for its whole duration. A manual `/compact` is a
daemon-handled command with no foreground turn, so the status follows turn liveness _or_ a
compaction younger than fifteen minutes; anything older is abandoned work, not progress. The
completed marker keeps the start time and appends the duration.

A prompt sent while Pi compacts is parked, not rejected. Pi refuses the prompt RPC for the whole
compaction window, so the daemon holds the payload in one slot and sends it at `compaction_end` —
also when the compaction failed or was canceled, since Pi is idle again either way. The manager only
starts a turn when none is active, so one slot is the entire queue.

Parking is invisible to the user, by design. `startTurn` returns its turn id right away, so the
manager opens the turn and records the submitted prompt with `messageId` set to the client message
id; the canonical row acknowledges that client message id on its own, so the delivery label clears
and the message reads as an ordinary sent one while the footer reports the compaction. Nothing in
the transcript distinguishes a parked prompt from a delivered one.

## Relevant code

- Server live stream forwarding: `packages/server/src/server/session.ts`
- App sync planning: `packages/app/src/timeline/timeline-sync-plan.ts`
- App viewed-agent synchronization: `packages/app/src/timeline/viewed-timeline-sync.ts`
- App background fill: `packages/app/src/timeline/background-timeline-fill.ts`
- App stream/timeline reducer: `packages/app/src/timeline/session-stream-reducers.ts`
- Session wiring: `packages/app/src/contexts/session-context.tsx`
