# How an edit reaches the screen

Start in [App.svelte](../src/App.svelte). It selects a [page](../src/pages)
and handles the invitation after room creation. [Entry](../src/lib/entry.ts)
coordinates admission, protocol selection and optional runtime preparation.
[Session handling](../src/lib/session.ts) keeps participant and reviewer entry
separate. Keep reviewer credentials out of query strings and logs.

## Live editing

1. [Room.svelte](../src/pages/Room.svelte) connects the live document to the
   page. [The editor](../src/lib/editor/live.ts) owns the CodeMirror view.
   Keep the view and pending edits alive when unrelated UI state changes.
2. [The sync controller](../src/lib/sync/controller.ts) coordinates pending
   work and accepted edits. [The transport](../src/lib/sync/transport.ts)
   handles delivery. For the other side of the connection see
   [how the server handles an edit](https://github.com/AlekseyLobanov/potampad/blob/master/docs/architecture.md).
3. [Presence](../src/lib/editor/presence.ts) renders collaborator positions.
   Use [compatibility tests](testing.md#compatibility) when changing position
   handling or the shape of an edit.

## Historical review

[History](../src/lib/history/model.ts) tracks the selected revision.
[Playback](../src/lib/history/playback.ts) and the [timeline](../src/components/Timeline.svelte)
control what a reviewer sees. [HistoryEditor](../src/components/HistoryEditor.svelte)
displays historical code while the live document can keep receiving changes.
Returning to live must preserve those updates.

## Execution and management

[Execution](../src/lib/execution/controller.ts) connects a run with the
[prepared runtime](../src/lib/execution/runtime.ts), [sandbox](../src/lib/execution/sandbox.ts)
and output. See [runtime profiles](execution.md).

[Administration](../src/pages/Admin.svelte) includes
[group management](../src/components/AdminGroups.svelte) and
[settings](../src/lib/admin-settings.ts). [Group review](../src/lib/group-review.ts)
uses server-authorized operations. Read policy and permissions from the server
and enforce privileged actions at the API boundary.

## Portable history

`src/lib/history/local.ts` validates and replays portable JSON without a live room model. `verification.ts` verifies the original bytes with installation public keys. `pages/History.svelte` uses the existing historical editor, timeline and shared editor settings. `scripts/build-history-viewer.mjs` builds the same page into an independent HTML file with inline resources and an installation key placeholder.
