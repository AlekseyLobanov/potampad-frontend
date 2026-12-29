import {
  collab,
  getClientID,
  getSyncedVersion,
  receiveUpdates,
  sendableUpdates,
  type Update,
} from '@codemirror/collab';
import { EditorState, Text, type Transaction } from '@codemirror/state';
import type { Authority, Mode } from './oracle';

export interface Profile {
  seed: number;
  durationMs: number;
  drainMs: number;
  clients: readonly { rttMs: number; phaseMs: number }[];
  mode?: Mode;
  jitter?: number;
  sharedPosition?: boolean;
  fault?: {
    client: number;
    disconnectAtMs: number;
    reconnectAtMs: number;
    dropFirstAck?: boolean;
  };
}

interface Batch {
  baseRevision: number;
  ids: number[];
  updates: readonly Update[];
}

interface Event {
  firstRevision: number;
  lastRevision: number;
  updates: readonly Update[];
  ids: readonly number[];
  document: Text;
}

interface Edit {
  id: number;
  createdAt: number;
}

interface Client {
  index: number;
  rttMs: number;
  phaseMs: number;
  state: EditorState;
  inFlight?: Batch;
  generation: number;
  online: boolean;
  origins: Map<Transaction, Edit>;
  inbox: Map<number, Event>;
  created: number;
  acceptedDuringInput: number;
  staleDuringInput: number;
  stale: number;
  latencies: number[];
  maxPendingAgeMs: number;
}

export interface RunReport {
  seed: number;
  converged: boolean;
  duplicates: number;
  revision: number;
  eventSeq: number;
  firstDivergence?: {
    revision: number;
    client: number;
    atMs: number;
    expected: string;
    actual: string;
  };
  clients: Array<{
    rttMs: number;
    created: number;
    acceptedDuringInput: number;
    confirmed: number;
    pending: number;
    stale: number;
    staleDuringInput: number;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    maxPendingAgeMs: number;
  }>;
}

interface Work {
  at: number;
  priority: number;
  run: () => void;
}

const inputMs = 200;
const pushMs = 250;
const batchLimit = 64;

export function receiveCanonical(
  state: EditorState,
  updates: readonly Update[],
): EditorState {
  return receiveUpdates(state, updates).state;
}

export function simulate(profile: Profile, accept: Authority): RunReport {
  const clients: Client[] = profile.clients.map(
    ({ rttMs, phaseMs }, index) => ({
      index,
      rttMs,
      phaseMs,
      state: EditorState.create({
        extensions: collab({ clientID: `peer-${index}` }),
      }),
      generation: 0,
      online: true,
      origins: new Map(),
      inbox: new Map(),
      created: 0,
      acceptedDuringInput: 0,
      stale: 0,
      staleDuringInput: 0,
      latencies: [],
      maxPendingAgeMs: 0,
    }),
  );
  const work: Work[] = [];
  const log: Update[] = [];
  const events: Event[] = [];
  const canonicalIDs = new Set<number>();
  const receipts = new Set<Batch>();
  const end = profile.durationMs + profile.drainMs;
  let head = Text.empty;
  let now = 0;
  let nextID = 0;
  let duplicates = 0;
  let random = profile.seed >>> 0;
  let ackDropped = false;
  let firstDivergence: RunReport['firstDivergence'];

  function schedule(at: number, priority: number, run: () => void) {
    if (at > end) return;
    let index = work.length;
    while (index > 0) {
      const previous = work[index - 1];
      if (
        previous.at < at ||
        (previous.at === at && previous.priority <= priority)
      )
        break;
      index--;
    }
    work.splice(index, 0, { at, priority, run });
  }

  function latency(client: Client) {
    const halfRTT = client.rttMs / 2;
    if (!profile.jitter) return halfRTT;
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return Math.max(
      1,
      Math.round(halfRTT * (1 + profile.jitter * ((2 * random) / 2 ** 32 - 1))),
    );
  }

  function edit(client: Client) {
    const inputIndex = now / inputMs;
    const first = client.state.sliceDoc(0, 2).codePointAt(0);
    const replace =
      profile.sharedPosition && inputIndex % 4 === 3 && first !== undefined;
    const from = profile.sharedPosition ? 0 : client.state.doc.length;
    const to = replace ? (first > 0xffff ? 2 : 1) : from;
    const insert = profile.sharedPosition
      ? ['😀', 'я', 'e\u0301', '', '\n'][(client.index + inputIndex) % 5]
      : String(client.index);
    const transaction = client.state.update({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
    });
    client.state = transaction.state;
    if (transaction.docChanged) {
      client.origins.set(transaction, { id: nextID++, createdAt: now });
      client.created++;
    }
    if (now + inputMs < profile.durationMs)
      schedule(now + inputMs, 1, () => edit(client));
  }

  function deliver(client: Client, event: Event) {
    const revision = getSyncedVersion(client.state);
    if (event.lastRevision <= revision) return;
    client.inbox.set(event.firstRevision, event);
    let next = client.inbox.get(revision + 1);
    while (next) {
      client.inbox.delete(next.firstRevision);
      // Only a canonical update from this client can confirm its local
      // transactions. Avoid copying/scanning the whole pending queue for
      // remote-only events, particularly in the strict starvation case.
      const own = next.updates.some(
        (update) => update.clientID === getClientID(client.state),
      );
      const pending = own ? sendableUpdates(client.state) : [];
      client.state =
        profile.mode === 'rebase_revisions'
          ? next.updates.reduce(
              (state, update) => receiveCanonical(state, [update]),
              client.state,
            )
          : receiveCanonical(client.state, next.updates);
      const accepted = new Set(next.ids);
      for (const { origin } of pending) {
        const edit = client.origins.get(origin)!;
        if (accepted.has(edit.id)) {
          client.latencies.push(now - edit.createdAt);
          client.origins.delete(origin);
        }
      }
      if (client.inFlight && accepted.has(client.inFlight.ids.at(-1)!)) {
        client.inFlight = undefined;
      }
      if (!firstDivergence) {
        const expected = sendableUpdates(client.state).reduce(
          (doc, update) => update.changes.apply(doc),
          next.document,
        );
        if (!expected.eq(client.state.doc)) {
          firstDivergence = {
            revision: next.lastRevision,
            client: client.index,
            atMs: now,
            expected: expected.toString(),
            actual: client.state.doc.toString(),
          };
        }
      }
      next = client.inbox.get(next.lastRevision + 1);
    }
  }

  function acknowledge(
    client: Client,
    batch: Batch,
    generation: number,
    status: 'accepted' | 'stale',
  ) {
    schedule(now + latency(client), 0, () => {
      if (
        !client.online ||
        client.generation !== generation ||
        client.inFlight !== batch
      )
        return;
      if (status === 'stale') {
        client.inFlight = undefined;
        client.stale++;
      }
    });
  }

  function send(client: Client, batch: Batch) {
    const generation = client.generation;
    schedule(now + latency(client), 0, () => {
      if (!client.online || client.generation !== generation) return;
      // Accepted batches are immutable. Stale batches are rebuilt from the current revision.
      if (receipts.has(batch)) {
        acknowledge(client, batch, generation, 'accepted');
        return;
      }
      const result = accept({
        mode: profile.mode ?? 'rebase',
        baseRevision: batch.baseRevision,
        head,
        since: log.slice(batch.baseRevision),
        updates: batch.updates,
      });
      if ('error' in result) {
        if (now <= profile.durationMs) client.staleDuringInput++;
        acknowledge(client, batch, generation, 'stale');
        return;
      }
      receipts.add(batch);
      const ids = batch.ids.slice(batch.ids.length - result.updates.length);
      const firstRevision = log.length + 1;
      if (
        result.lastRevision !== log.length + result.updates.length ||
        ids.length !== result.updates.length
      ) {
        throw new Error(
          `Invalid authority result at revision ${firstRevision}`,
        );
      }
      for (const [index, update] of result.updates.entries()) {
        head = update.changes.apply(head);
        log.push(update);
        const id = ids[index];
        if (canonicalIDs.has(id)) duplicates++;
        canonicalIDs.add(id);
        if (now <= profile.durationMs) client.acceptedDuringInput++;
      }
      if (result.updates.length) {
        const event = {
          firstRevision,
          lastRevision: result.lastRevision,
          updates: result.updates,
          ids,
          document: head,
        };
        events.push(event);
        for (const peer of clients) {
          const peerGeneration = peer.generation;
          schedule(now + latency(peer), 0, () => {
            if (peer.online && peer.generation === peerGeneration)
              deliver(peer, event);
          });
        }
      }
      if (
        profile.fault?.client === client.index &&
        profile.fault.dropFirstAck &&
        !ackDropped
      ) {
        ackDropped = true;
      } else {
        acknowledge(client, batch, generation, 'accepted');
      }
    });
  }

  function push(client: Client) {
    if (client.online && !client.inFlight) {
      const updates = sendableUpdates(client.state).slice(0, batchLimit);
      if (updates.length) {
        const ids = updates.map(({ origin }) => client.origins.get(origin)!.id);
        const batch = {
          baseRevision: getSyncedVersion(client.state),
          updates,
          ids,
        };
        client.inFlight = batch;
        send(client, batch);
      }
    }
    schedule(now + pushMs, 2, () => push(client));
  }

  for (const client of clients) {
    schedule(0, 1, () => edit(client));
    schedule(client.phaseMs, 2, () => push(client));
  }
  if (profile.fault) {
    const { client: index, disconnectAtMs, reconnectAtMs } = profile.fault;
    const client = clients[index];
    schedule(disconnectAtMs, 0, () => {
      client.generation++;
      client.online = false;
      client.inbox.clear();
    });
    schedule(reconnectAtMs, 0, () => {
      client.online = true;
      for (const event of events) deliver(client, event);
      // An uncertain immutable batch resumes with its original payload after catch-up.
      if (client.inFlight) send(client, client.inFlight);
    });
  }
  while (work.length) {
    const next = work.shift()!;
    now = next.at;
    for (const client of clients) {
      const oldest = client.origins.values().next().value;
      if (oldest)
        client.maxPendingAgeMs = Math.max(
          client.maxPendingAgeMs,
          now - oldest.createdAt,
        );
    }
    next.run();
  }

  return {
    seed: profile.seed,
    converged: clients.every(
      ({ state, origins }) =>
        state.doc.eq(head) &&
        getSyncedVersion(state) === log.length &&
        !origins.size,
    ),
    duplicates,
    revision: log.length,
    eventSeq: events.length,
    firstDivergence,
    clients: clients.map(
      ({
        rttMs,
        created,
        acceptedDuringInput,
        origins,
        stale,
        staleDuringInput,
        latencies,
        maxPendingAgeMs,
      }) => {
        const sorted = latencies.sort((a, b) => a - b);
        const percentile = (fraction: number) =>
          sorted[Math.ceil(sorted.length * fraction) - 1] ?? 0;
        const oldest = origins.values().next().value;
        return {
          rttMs,
          created,
          acceptedDuringInput,
          confirmed: sorted.length,
          pending: origins.size,
          stale,
          staleDuringInput,
          p50Ms: percentile(0.5),
          p95Ms: percentile(0.95),
          p99Ms: percentile(0.99),
          maxMs: sorted.at(-1) ?? 0,
          maxPendingAgeMs: oldest
            ? Math.max(maxPendingAgeMs, end - oldest.createdAt)
            : maxPendingAgeMs,
        };
      },
    ),
  };
}
