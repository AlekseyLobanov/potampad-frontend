import { request, roomEndpoint } from '../api';
import type { RoomDocument } from '../contracts';
import type { RecordedRun } from '../execution/model';

export interface ClosedRoom {
  room_id: string;
  status: 'closed';
  closed_at: string;
  closed_by: string;
  final_revision: number;
  final_event_seq: number;
}

interface Group {
  first_revision: number;
  last_revision: number;
  author: string;
  author_display_name?: string;
  type: string;
  started_at: string;
  added: number;
  deleted: number;
  op_count: number;
}

export interface HistoryGroup extends Group {
  ended_at: string;
  end_reason: string;
}

export interface PendingGroup extends Group {
  updated_at: string;
}

export interface GroupsPage {
  through_event_seq: number;
  groups: HistoryGroup[];
  pending_group: PendingGroup | null;
  next_after_revision: number;
  has_more: boolean;
}

export interface HistoryRun {
  run_id: string;
  start_seq: number;
  revision: number;
  language: string;
  participant_id: string;
  author_display_name?: string;
  started_at: string;
  finished_at: string | null;
  result: RecordedRun | null;
}

type FeedItem =
  | { kind: 'edit'; group?: HistoryGroup; pending_group?: PendingGroup }
  | { kind: 'run'; run: HistoryRun };
export interface FeedPage {
  through_event_seq: number;
  items: FeedItem[];
  next: { revision: number; event_seq: number };
  has_more: boolean;
}

export function authorLabel(
  id: string,
  eventName?: string,
  currentName?: string,
): string {
  return eventName || currentName || `Participant ${id.slice(-4)}`;
}

export function feedAuthor(
  item: FeedItem,
): { id: string; name?: string } | undefined {
  if (item.kind === 'run') {
    return { id: item.run.participant_id, name: item.run.author_display_name };
  }
  const group = item.group ?? item.pending_group;
  return group && { id: group.author, name: group.author_display_name };
}

export function historyFeed(
  alias: string,
  signal: AbortSignal,
  runsOnly: boolean,
  after?: FeedPage,
): Promise<FeedPage> {
  const query = new URLSearchParams();
  if (runsOnly) query.set('kind', 'run');
  if (after) {
    query.set('after_revision', String(after.next.revision));
    query.set('after_event_seq', String(after.next.event_seq));
    query.set('through_event_seq', String(after.through_event_seq));
  }
  return request(`${roomEndpoint(alias)}/history/feed?${query}`, { signal });
}

type HistoryRevision = {
  kind: 'revision';
  document: RoomDocument;
  run?: HistoryRun;
};

export type HistoryView =
  | { kind: 'live' }
  | { kind: 'loading'; revision: number; document?: RoomDocument }
  | HistoryRevision
  | { kind: 'error'; revision: number; document?: RoomDocument };

interface HistoryServices {
  read(
    revision: number,
    signal: AbortSignal,
    atEvent?: number,
  ): Promise<RoomDocument>;
  close(signal: AbortSignal): Promise<ClosedRoom>;
}

export function historyServices(alias: string): HistoryServices {
  const room = roomEndpoint(alias);
  return {
    read: (revision, signal, atEvent) =>
      request(
        `${room}/history/revisions/${revision}${atEvent === undefined ? '' : '?at_event_seq=' + atEvent}`,
        { signal },
      ),
    close: (signal) => request(`${room}/close`, { method: 'POST', signal }),
  };
}

export function historyGroups(
  alias: string,
  signal: AbortSignal,
  after?: number,
  through?: number,
): Promise<GroupsPage> {
  const query = new URLSearchParams();
  if (after !== undefined) query.set('after_revision', String(after));
  if (through !== undefined) query.set('through_event_seq', String(through));
  return request(`${roomEndpoint(alias)}/history/groups?${query}`, { signal });
}

export class HistoryModel {
  private selection?: AbortController;
  private closing?: Promise<ClosedRoom>;
  private shown?: HistoryRevision;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly services: HistoryServices,
    private readonly show: (view: HistoryView) => void,
  ) {}

  selectRevision(revision: number): Promise<boolean> {
    return this.select(revision);
  }

  selectRun(run: HistoryRun): Promise<boolean> {
    return this.select(run.revision, run);
  }

  private async select(revision: number, run?: HistoryRun): Promise<boolean> {
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      this.lifetime.signal.aborted
    )
      return false;
    this.selection?.abort();
    const selection = new AbortController();
    this.selection = selection;
    const { signal } = selection;
    const atEvent = run?.start_seq;
    this.show({ kind: 'loading', revision, document: this.shown?.document });
    try {
      const document = await (atEvent === undefined
        ? this.services.read(revision, signal)
        : this.services.read(revision, signal, atEvent));
      if (signal.aborted) return false;
      if (
        document.revision !== revision ||
        (atEvent !== undefined && document.event_seq !== atEvent)
      )
        throw new Error('Unexpected history revision');
      this.shown = run
        ? { kind: 'revision', document, run }
        : { kind: 'revision', document };
      this.show(this.shown);
      return true;
    } catch {
      if (!signal.aborted)
        this.show({ kind: 'error', revision, document: this.shown?.document });
      return false;
    } finally {
      if (this.selection === selection) this.selection = undefined;
    }
  }

  cancelSelection(): void {
    if (!this.selection || this.lifetime.signal.aborted) return;
    this.selection.abort();
    this.selection = undefined;
    this.show(this.shown ?? { kind: 'live' });
  }

  returnToLive(): void {
    this.selection?.abort();
    this.shown = undefined;
    if (!this.lifetime.signal.aborted) this.show({ kind: 'live' });
  }

  closeRoom(): Promise<ClosedRoom> {
    this.closing ??= this.services
      .close(this.lifetime.signal)
      .catch((error) => {
        this.closing = undefined;
        throw error;
      });
    return this.closing;
  }

  dispose(): void {
    this.selection?.abort();
    this.lifetime.abort();
  }
}
