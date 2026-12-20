import {
  getClientID,
  getSyncedVersion,
  receiveUpdates,
  sendableUpdates,
} from '@codemirror/collab';
import {
  ChangeSet,
  type EditorState,
  type Transaction,
} from '@codemirror/state';

export interface WireEdit {
  changes: ReturnType<ChangeSet['toJSON']>;
  input_kind?:
    | 'typing'
    | 'paste'
    | 'drop'
    | 'completion'
    | 'undo'
    | 'redo'
    | 'ime'
    | 'unknown';
  client_elapsed_ms?: number;
  internal_copy_hint?: boolean;
}

export interface Push {
  protocol_version: number;
  batch_id: string;
  client_id: string;
  base_revision: number;
  updates: readonly WireEdit[];
  delivery_hint?: 'live' | 'backlog';
}

export interface Receipt {
  batch_id: string;
  client_id: string;
  original_base_revision: number;
  base_revision: number;
  last_revision: number;
  event_seq: number;
}

interface CanonicalEdit {
  base_revision: number;
  last_revision: number;
  client_id: string;
  participant_id: string;
  batch_id: string;
  updates: readonly WireEdit[];
}

interface EventHeader {
  protocol_version: number;
  event_seq: number;
  recorded_at: string;
}

type OtherEvent =
  | 'room.created'
  | 'document.language_changed'
  | 'participant.renamed'
  | 'room.closed'
  | 'event.redacted'
  | 'execution.changed'
  | 'execution.started'
  | 'execution.finished';
export type DurableEvent = EventHeader &
  (
    | { type: 'edit.accepted'; payload: CanonicalEdit }
    | { type: OtherEvent; payload: Record<string, unknown> }
  );

export interface SyncPage {
  events: DurableEvent[];
  next_event_seq: number;
  head_revision: number;
  head_event_seq: number;
  has_more: boolean;
}

const metadataEvents: ReadonlySet<string> = new Set<OtherEvent>([
  'room.created',
  'document.language_changed',
  'participant.renamed',
  'room.closed',
  'event.redacted',
  'execution.changed',
  'execution.started',
  'execution.finished',
]);

export function canonicalTransactions(
  state: EditorState,
  event: DurableEvent,
): readonly Transaction[] {
  if (event.type !== 'edit.accepted') {
    if (!metadataEvents.has(event.type))
      throw new TypeError('Unknown durable event');
    return [];
  }
  const { base_revision, last_revision, client_id, updates } = event.payload;
  if (
    base_revision !== getSyncedVersion(state) ||
    !Array.isArray(updates) ||
    !updates.length ||
    last_revision !== base_revision + updates.length ||
    !client_id
  ) {
    throw new TypeError('Invalid canonical revision range');
  }
  const own = client_id === getClientID(state);
  const transactions: Transaction[] = [];
  for (const update of updates) {
    const changes = ChangeSet.fromJSON(update.changes);
    if (own) {
      const first = sendableUpdates(state)[0];
      if (
        !first ||
        JSON.stringify(first.changes.toJSON()) !==
          JSON.stringify(changes.toJSON())
      ) {
        throw new TypeError(
          'Server echo differs from the rebased local update',
        );
      }
    }
    // ADR 0003: the authority and clients both rebase through one revision at a time.
    const transaction = receiveUpdates(state, [
      { clientID: client_id, changes },
    ]);
    transactions.push(transaction);
    state = transaction.state;
  }
  return transactions;
}
