import { request, roomEndpoint } from '../api';
import type { RoomDocument } from '../contracts';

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

export type HistoryView =
  | { kind: 'live' }
  | { kind: 'loading'; revision: number; document?: RoomDocument }
  | { kind: 'revision'; document: RoomDocument }
  | { kind: 'error'; revision: number; document?: RoomDocument };

interface HistoryServices {
  read(revision: number, signal: AbortSignal): Promise<RoomDocument>;
  close(signal: AbortSignal): Promise<ClosedRoom>;
}

export function historyServices(alias: string): HistoryServices {
  const room = roomEndpoint(alias);
  return {
    read: (revision, signal) =>
      request(`${room}/history/revisions/${revision}`, { signal }),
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
  private shown?: RoomDocument;
  private readonly lifetime = new AbortController();

  constructor(
    private readonly services: HistoryServices,
    private readonly show: (view: HistoryView) => void,
  ) {}

  async selectRevision(revision: number): Promise<boolean> {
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
    this.show({ kind: 'loading', revision, document: this.shown });
    try {
      const document = await this.services.read(revision, signal);
      if (signal.aborted) return false;
      if (document.revision !== revision)
        throw new Error('Unexpected history revision');
      this.shown = document;
      this.show({ kind: 'revision', document });
      return true;
    } catch {
      if (!signal.aborted)
        this.show({ kind: 'error', revision, document: this.shown });
      return false;
    } finally {
      if (this.selection === selection) this.selection = undefined;
    }
  }

  cancelSelection(): void {
    if (!this.selection || this.lifetime.signal.aborted) return;
    this.selection.abort();
    this.selection = undefined;
    this.show(
      this.shown
        ? { kind: 'revision', document: this.shown }
        : { kind: 'live' },
    );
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
