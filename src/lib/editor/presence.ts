import type { Update } from '@codemirror/collab';
import {
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorSelection,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';

export interface PresenceRange {
  anchor: number;
  head: number;
}

export interface Presence {
  selections: PresenceRange[];
  primary: number;
}

export interface PresenceUpdate extends Presence {
  client_id: string;
  presence_seq: number;
  revision: number;
  cursor_idle_ms?: number;
}

export interface PresenceEntry {
  participant_id: string;
  display_name: string;
  display_name_event_seq?: number;
  client: PresenceUpdate;
}

function mapRanges(
  selections: readonly PresenceRange[],
  changes: ChangeDesc,
): PresenceRange[] {
  return selections.map(({ anchor, head }) => {
    if (anchor === head) {
      const position = changes.mapPos(anchor, 1);
      return { anchor: position, head: position };
    }
    const direction = anchor < head ? 1 : -1;
    return {
      anchor: changes.mapPos(anchor, -direction),
      head: changes.mapPos(head, direction),
    };
  });
}

export function project(
  selection: EditorSelection,
  pending: readonly Update[],
): Presence {
  const selections = pending.reduceRight<PresenceRange[]>(
    (positions, update) => mapRanges(positions, update.changes.invertedDesc),
    selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
  );
  return { selections, primary: selection.mainIndex };
}

export class PresenceRoster {
  private readonly peers = new Map<
    string,
    { entry: PresenceEntry; observedAt: number; cursorActiveAt: number }
  >();
  private readonly names = new Map<
    string,
    { display_name: string; display_name_event_seq: number; expiresAt: number }
  >();
  private readonly accepted = new Map<number, ChangeDesc>();

  constructor(
    private revision: number,
    private readonly ttlMs: number,
    private readonly retainedRevisions: number,
  ) {}

  rename(
    participantID: string,
    name: string,
    eventSeq: number,
    now: number,
  ): void {
    const current = this.names.get(participantID);
    if (current && eventSeq <= current.display_name_event_seq) return;
    this.names.set(participantID, {
      display_name: name,
      display_name_event_seq: eventSeq,
      expiresAt: now + this.ttlMs,
    });
  }

  private observeName(entry: PresenceEntry, now: number): void {
    if (entry.display_name_event_seq !== undefined)
      this.rename(
        entry.participant_id,
        entry.display_name,
        entry.display_name_event_seq,
        now,
      );
  }

  receive(entry: PresenceEntry, now: number): void {
    this.observeName(entry, now);
    const id = entry.client.client_id;
    const existing = this.peers.get(id);
    if (
      existing &&
      entry.client.presence_seq <= existing.entry.client.presence_seq
    )
      return;
    this.peers.set(id, {
      entry,
      observedAt: now,
      cursorActiveAt: now - (entry.client.cursor_idle_ms ?? 0),
    });
  }

  replace(entries: readonly PresenceEntry[], now: number): void {
    const ids = new Set(entries.map(({ client }) => client.client_id));
    for (const id of this.peers.keys()) if (!ids.has(id)) this.peers.delete(id);
    for (const entry of entries) {
      this.observeName(entry, now);
      const id = entry.client.client_id;
      const current = this.peers.get(id);
      if (current?.entry.client.presence_seq === entry.client.presence_seq) {
        current.observedAt = now;
        current.cursorActiveAt = Math.min(
          current.cursorActiveAt,
          now - (entry.client.cursor_idle_ms ?? 0),
        );
        current.entry = entry;
      } else {
        this.receive(entry, now);
      }
    }
  }

  hasParticipant(participantID: string, now: number): boolean {
    return this.active(now).some(
      ({ participant_id }) => participant_id === participantID,
    );
  }

  remove(clientID: string): void {
    this.peers.delete(clientID);
  }

  cursors(
    entries: readonly PresenceEntry[],
    ownClientID: string,
    now: number,
    timeout: number,
    highlightedParticipant?: string,
  ): { remote: PresenceEntry[]; delay: number } {
    let nextExpiry = Infinity;
    const remote = entries.filter(({ client, participant_id }) => {
      if (client.client_id === ownClientID) return false;
      const activity =
        this.peers.get(client.client_id)?.cursorActiveAt ?? -Infinity;
      const expires = activity + timeout;
      if (expires <= now) return participant_id === highlightedParticipant;
      nextExpiry = Math.min(nextExpiry, expires);
      return true;
    });
    const delay = Math.ceil(nextExpiry - now);
    return { remote, delay };
  }

  cursorPosition(
    entries: readonly PresenceEntry[],
    participantID: string,
    ownClientID: string,
    documentLength: number,
  ): number | undefined {
    let position: number | undefined;
    let latestActivity = -Infinity;
    let latestObservation = -Infinity;
    for (const { participant_id, client } of entries) {
      if (participant_id !== participantID || client.client_id === ownClientID)
        continue;
      const peer = this.peers.get(client.client_id);
      const selection = client.selections[client.primary];
      if (
        !peer ||
        !selection ||
        selection.head > documentLength ||
        selection.anchor > documentLength
      )
        continue;
      if (
        peer.cursorActiveAt < latestActivity ||
        (peer.cursorActiveAt === latestActivity &&
          peer.observedAt <= latestObservation)
      )
        continue;
      position = selection.head;
      latestActivity = peer.cursorActiveAt;
      latestObservation = peer.observedAt;
    }
    return position;
  }

  advance(revision: number, changes: ChangeDesc): void {
    if (revision !== this.revision + 1)
      throw new RangeError('Presence revision is not contiguous');
    this.revision = revision;
    this.accepted.set(revision, changes);
    this.accepted.delete(revision - this.retainedRevisions);
  }

  visible(pending: readonly Update[], now: number): PresenceEntry[] {
    const result: PresenceEntry[] = [];
    for (const entry of this.active(now)) {
      const { client } = entry;
      if (
        client.revision > this.revision ||
        client.revision < this.revision - this.retainedRevisions
      )
        continue;
      let selections = client.selections;
      let revision = client.revision;
      if (
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        !selections.every(
          ({ anchor, head }) =>
            Number.isSafeInteger(anchor) &&
            anchor >= 0 &&
            Number.isSafeInteger(head) &&
            head >= 0,
        )
      )
        continue;
      try {
        while (revision < this.revision) {
          const changes = this.accepted.get(revision + 1);
          if (!changes) break;
          selections = mapRanges(selections, changes);
          revision++;
        }
        if (revision !== this.revision) continue;
        for (const update of pending)
          selections = mapRanges(selections, update.changes);
        result.push({ ...entry, client: { ...client, selections, revision } });
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
      }
    }
    return result;
  }

  online(now: number): number {
    return new Set(this.active(now).map(({ participant_id }) => participant_id))
      .size;
  }

  private active(now: number): PresenceEntry[] {
    const members: PresenceEntry[] = [];
    const participants = new Set<string>();
    for (const [id, { entry, observedAt }] of this.peers) {
      if (now - observedAt >= this.ttlMs) {
        this.peers.delete(id);
        continue;
      }
      participants.add(entry.participant_id);
      const name = this.names.get(entry.participant_id);
      members.push(
        name
          ? {
              ...entry,
              display_name: name.display_name,
              display_name_event_seq: name.display_name_event_seq,
            }
          : entry,
      );
    }
    for (const [id, { expiresAt }] of this.names)
      if (!participants.has(id) && now >= expiresAt) this.names.delete(id);
    return members;
  }
}

const colors = [
  'var(--peer-blue)',
  'var(--peer-purple)',
  'var(--peer-amber)',
  'var(--peer-green)',
];

export function participantColor(participantID: string): string {
  let value = 0;
  for (const char of participantID)
    value = (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0;
  return colors[value % colors.length];
}

class RemoteCaret extends WidgetType {
  constructor(
    readonly label: string,
    readonly color: string,
    readonly highlighted: boolean,
  ) {
    super();
  }
  eq(other: RemoteCaret) {
    return (
      this.label === other.label &&
      this.color === other.color &&
      this.highlighted === other.highlighted
    );
  }
  toDOM(view: EditorView): HTMLElement {
    const caret = view.dom.ownerDocument.createElement('span');
    caret.className = this.highlighted
      ? 'remote-caret remote-caret-highlighted'
      : 'remote-caret';
    caret.style.setProperty('--peer-color', this.color);
    caret.setAttribute('aria-hidden', 'true');
    if (this.label) caret.dataset.label = this.label;
    return caret;
  }
}

const renderPresence = StateEffect.define<DecorationSet>();
export const presenceDecorations = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(renderPresence)) return effect.value;
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function presenceEffect(
  entries: readonly PresenceEntry[],
  documentLength: number,
  highlightedParticipant?: string,
) {
  const ranges: Range<Decoration>[] = [];
  for (const entry of entries) {
    const color = participantColor(entry.participant_id);
    const highlighted = entry.participant_id === highlightedParticipant;
    for (const [index, { anchor, head }] of entry.client.selections.entries()) {
      if (anchor > documentLength || head > documentLength) continue;
      if (anchor !== head) {
        ranges.push(
          Decoration.mark({
            class: highlighted
              ? 'remote-selection remote-selection-highlighted'
              : 'remote-selection',
            attributes: { style: `--peer-color: ${color}` },
          }).range(Math.min(anchor, head), Math.max(anchor, head)),
        );
      }
      const label = index === entry.client.primary ? entry.display_name : '';
      ranges.push(
        Decoration.widget({
          widget: new RemoteCaret(label, color, highlighted),
          side: 1,
        }).range(head),
      );
    }
  }
  return renderPresence.of(Decoration.set(ranges, true));
}
