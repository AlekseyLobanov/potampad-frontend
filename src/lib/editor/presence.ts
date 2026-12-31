import type { Update } from '@codemirror/collab';
import {
  StateEffect,
  StateField,
  EditorSelection as Selection,
  type ChangeDesc,
  type EditorSelection,
  type Range,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  WidgetType,
  ViewPlugin,
  type ViewUpdate,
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
  for (const entry of [...entries].sort((a, b) =>
    a.client.client_id.localeCompare(b.client.client_id),
  )) {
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

// Labels live outside the document and its scrollable content.
export function remoteCursorLabels(onFallback: (labels: string[]) => void) {
  return ViewPlugin.fromClass(
    class {
      private readonly overlay: HTMLDivElement;
      private readonly measureKey = {};
      private readonly canvas: CanvasRenderingContext2D | null;
      private fallback = '';
      constructor(private readonly view: EditorView) {
        this.overlay = view.dom.ownerDocument.createElement('div');
        this.overlay.className = 'remote-label-overlay';
        this.overlay.setAttribute('aria-hidden', 'true');
        view.dom.append(this.overlay);
        this.canvas = view.dom.ownerDocument
          .createElement('canvas')
          .getContext('2d');
        this.measure();
      }
      update(update: ViewUpdate) {
        if (
          update.docChanged ||
          update.geometryChanged ||
          update.viewportChanged ||
          update.startState.field(presenceDecorations) !==
            update.state.field(presenceDecorations)
        )
          this.measure();
      }
      measure() {
        this.view.requestMeasure({
          key: this.measureKey,
          read: (view) => {
            const root = view.dom.getBoundingClientRect();
            const scroller = view.scrollDOM.getBoundingClientRect();
            const right = scroller.left + view.scrollDOM.clientWidth;
            const bottom = scroller.top + view.scrollDOM.clientHeight;
            const labels: {
              name: string;
              color: string;
              x: number;
              y: number;
            }[] = [];
            const fallback: string[] = [];
            const rows = new Map<number, number>();
            const lineBoxes = new Map<Element, DOMRect[]>();
            const style = getComputedStyle(this.overlay);
            const labelHeight = parseFloat(style.lineHeight);
            if (this.canvas) this.canvas.font = style.font;
            for (const caret of view.contentDOM.querySelectorAll<HTMLElement>(
              '.remote-caret[data-label]',
            )) {
              const rect = caret.getBoundingClientRect();
              if (rect.bottom <= scroller.top || rect.top >= bottom) continue;
              const name = caret.dataset.label!;
              const pos = view.posAtDOM(caret);
              const line = view.state.doc.lineAt(pos);
              const end = view.moveToLineBoundary(
                Selection.cursor(pos, 1),
                true,
                true,
              );
              const endRect = view.coordsAtPos(end.head, -1);
              // A wrap boundary can have two coordinates. Use the actual rendered
              // line rectangles to find the right edge of the caret's visual row.
              const lineDOM = caret.closest('.cm-line');
              const middle = (rect.top + rect.bottom) / 2;
              let lineRight =
                endRect && endRect.top <= middle && endRect.bottom >= middle
                  ? endRect.right
                  : rect.right;
              if (lineDOM) {
                let boxes = lineBoxes.get(lineDOM);
                if (!boxes) {
                  const range = view.dom.ownerDocument.createRange();
                  range.selectNodeContents(lineDOM);
                  boxes = Array.from(range.getClientRects());
                  lineBoxes.set(lineDOM, boxes);
                }
                for (const box of boxes) {
                  if (box.top <= middle && box.bottom >= middle)
                    lineRight = Math.max(lineRight, box.right);
                }
              }
              const labelTop = rect.top + (rect.height - labelHeight) / 2;
              const row = Math.round(rect.top);
              const x = Math.max(lineRight + 6, rows.get(row) ?? 0);
              const width =
                Math.ceil(
                  this.canvas?.measureText(name).width ?? name.length * 8,
                ) + 10;
              if (
                labelTop < scroller.top ||
                labelTop + labelHeight > bottom ||
                x + width > right ||
                x < scroller.left ||
                rect.left < scroller.left ||
                rect.left >= right
              ) {
                fallback.push(`${name} (line ${line.number})`);
                continue;
              }
              rows.set(row, x + width + 4);
              labels.push({
                name,
                color: caret.style.getPropertyValue('--peer-color'),
                x: x - root.left,
                y: labelTop - root.top,
              });
            }
            return { labels, fallback };
          },
          write: ({ labels, fallback }) => {
            const children = labels.map(({ name, color, x, y }) => {
              const label = this.overlay.ownerDocument.createElement('span');
              label.textContent = name;
              label.style.setProperty('--peer-color', color);
              label.style.left = `${x}px`;
              label.style.top = `${y}px`;
              return label;
            });
            this.overlay.replaceChildren(...children);
            const next = fallback.join('\n');
            if (next !== this.fallback) {
              this.fallback = next;
              onFallback(fallback);
            }
          },
        });
      }
      destroy() {
        this.overlay.remove();
        onFallback([]);
      }
    },
    {
      eventObservers: {
        scroll() {
          this.measure();
        },
      },
    },
  );
}
