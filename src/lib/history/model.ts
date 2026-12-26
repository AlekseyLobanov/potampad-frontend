import { request, roomEndpoint } from '../api';
import type { RoomDocument } from '../contracts';
import type { RecordedRun } from '../execution/model';

export interface ClosedRoom {
  room_id: string;
  status: 'closed';
  closed_at: string;
  closed_by: string | null;
  close_reason?: string;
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
  status?: RecordedRun['status'];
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

export type HistoryDetail = 'episodes' | 'groups' | 'revisions';
interface RevisionDetail {
  revision: number;
  event_seq: number;
  author: string;
  recorded_at: string;
  added: number;
  deleted: number;
}

export interface ReviewNote {
  id: string;
  version: number;
  review_seq: number;
  revision: number;
  event_seq: number;
  anchor_at: string;
  recorded_at: string;
  author_id: string;
  author_name: string;
  editor_id: string;
  editor_name: string;
  text: string;
  before?: string;
}

export type ReviewNoteDraft = { text: string } & (
  | { kind: 'live' }
  | { kind: 'revision'; revision: number; event?: number }
  | { kind: 'edit'; original: ReviewNote }
);

export interface ContextInterval {
  client_id?: string;
  id: string;
  participant_id: string;
  display_name: string;
  kind: 'page_hidden' | 'window_unfocused' | 'room_connection_lost';
  source: 'browser' | 'server';
  observed_at: string;
  started_at: string | null;
  ended_at: string | null;
  finished: boolean;
  review_seq: number;
}

export function contextLabel(kind: ContextInterval['kind']): string {
  return {
    page_hidden: 'Page hidden',
    window_unfocused: 'Window unfocused',
    room_connection_lost: 'Room connection lost',
  }[kind];
}

export function contextTimeRange(
  interval: ContextInterval,
  time: Intl.DateTimeFormat,
): string {
  const start = interval.started_at
    ? time.format(new Date(interval.started_at))
    : 'Unknown start';
  const end = interval.ended_at
    ? time.format(new Date(interval.ended_at))
    : interval.finished
      ? 'Unknown end'
      : 'Ongoing';
  return `${start} – ${end}`;
}

export function contextColor(id: string): string {
  let index = 0;
  for (const char of id) index = (index * 31 + char.charCodeAt(0)) % 24;
  return `hsl(${24 + index} 75% 48%)`;
}

export type ReviewItem = (
  | {
      kind: 'edit';
      group?: HistoryGroup;
      pending_group?: PendingGroup;
      episode?: Group;
      revision_detail?: RevisionDetail;
    }
  | { kind: 'run'; run: HistoryRun }
  | { kind: 'note'; note: ReviewNote }
  | { kind: 'note_change'; note: ReviewNote }
  | { kind: 'context'; interval: ContextInterval }
) & { recorded_at: string; event_seq: number };

export interface ReviewCut {
  through_event_seq: number;
  through_review_seq: number;
}

export interface ReviewData extends ReviewCut {
  notes: ReviewNote[];
  note_changes: ReviewNote[];
  intervals: ContextInterval[];
}

export function reviewData(
  alias: string,
  signal: AbortSignal,
  cut: ReviewCut,
): Promise<ReviewData> {
  const query = new URLSearchParams({
    through_event_seq: String(cut.through_event_seq),
    through_review_seq: String(cut.through_review_seq),
  });
  return request(`${roomEndpoint(alias)}/history/review?${query}`, { signal });
}

export interface ReviewPage extends ReviewCut {
  items: ReviewItem[];
  next: number;
  has_more: boolean;
  anchor_found?: boolean;
  list_version?: string;
}

export type ReviewFilter = '' | 'run' | 'notes' | 'context';

export function reviewListQuery(
  detail: HistoryDetail,
  filter: ReviewFilter,
  page?: ReviewCut & { next: number },
  more = false,
  author = '',
): URLSearchParams {
  const query = new URLSearchParams({ detail, compact_runs: 'true' });
  if (filter) query.set('kind', filter);
  if (author) query.set('author', author);
  if (page) {
    query.set('through_event_seq', String(page.through_event_seq));
    query.set('through_review_seq', String(page.through_review_seq));
    if (more) query.set('after_item', String(page.next));
  }
  return query;
}

export function reviewList(
  alias: string,
  signal: AbortSignal,
  query: URLSearchParams,
): Promise<ReviewPage> {
  return request(`${roomEndpoint(alias)}/history/list?${query}`, { signal });
}

export async function historyRunAt(
  alias: string,
  signal: AbortSignal,
  through: number,
  run: HistoryRun,
): Promise<HistoryRun | undefined> {
  const query = new URLSearchParams({
    kind: 'run',
    limit: '1',
    after_revision: String(run.revision),
    after_event_seq: String(run.start_seq - 1),
    through_event_seq: String(through),
  });
  const result = await request<FeedPage>(
    `${roomEndpoint(alias)}/history/feed?${query}`,
    { signal },
  );
  const item = result.items[0];
  return result.through_event_seq === through &&
    item?.kind === 'run' &&
    item.run.run_id === run.run_id
    ? item.run
    : undefined;
}

export async function historyRunSummaryAt(
  alias: string,
  signal: AbortSignal,
  cut: ReviewCut,
  run: HistoryRun,
): Promise<HistoryRun | undefined> {
  let cursor: ReviewPage | undefined;
  do {
    const query = reviewListQuery(
      'groups',
      'run',
      cursor ?? { ...cut, next: 0 },
      !!cursor,
    );
    query.set('start_at', run.started_at);
    query.set('end_at', run.started_at);
    const page = await reviewList(alias, signal, query);
    if (
      page.through_event_seq !== cut.through_event_seq ||
      page.through_review_seq !== cut.through_review_seq ||
      (cursor && page.next <= cursor.next)
    )
      throw new Error('Invalid run summary page');
    const item = page.items.find(
      (item) => item.kind === 'run' && item.run.run_id === run.run_id,
    );
    if (item?.kind === 'run') return item.run;
    cursor = page;
  } while (cursor.has_more && !signal.aborted);
}

export interface RevisionPage {
  through_event_seq: number;
  revisions: RevisionDetail[];
  next_after_revision: number;
  has_more: boolean;
}

export function historyRevisions(
  alias: string,
  signal: AbortSignal,
  through: number,
  after = 0,
): Promise<RevisionPage> {
  const query = new URLSearchParams({
    through_event_seq: String(through),
    after_revision: String(after),
  });
  return request(`${roomEndpoint(alias)}/history/revisions?${query}`, {
    signal,
  });
}

type HistoryRevision = {
  kind: 'revision';
  document: RoomDocument;
  run?: HistoryRun;
  runOutputPending?: boolean;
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
  readRun?(
    run: HistoryRun,
    through: number,
    signal: AbortSignal,
  ): Promise<HistoryRun | undefined>;
  readRunSummary?(
    run: HistoryRun,
    cut: ReviewCut,
    signal: AbortSignal,
  ): Promise<HistoryRun | undefined>;
}

export function historyServices(alias: string): HistoryServices {
  const room = roomEndpoint(alias);
  return {
    read: (revision, signal, atEvent) =>
      request(
        `${room}/history/revisions/${revision}${atEvent === undefined ? '' : '?at_event_seq=' + atEvent}`,
        { signal },
      ),
    close: async (signal) => {
      const closed = await request<ClosedRoom>(`${room}/close`, {
        method: 'POST',
        signal,
      });
      return {
        room_id: closed.room_id,
        status: closed.status,
        closed_at: closed.closed_at,
        closed_by: closed.closed_by,
        final_revision: closed.final_revision,
        final_event_seq: closed.final_event_seq,
        close_reason:
          closed.close_reason ??
          (closed.closed_by === null ? undefined : 'reviewer_closed'),
      };
    },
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
  private panelSelection = false;
  private panelOutput?: AbortController;
  private closing?: Promise<ClosedRoom>;
  private shown?: HistoryRevision;
  private requestedRun?: HistoryRun;
  private selectingRun?: Promise<boolean>;
  private runRefresh?: AbortController;
  private readonly completedRuns = new Map<string, HistoryRun>();
  private readonly lifetime = new AbortController();

  constructor(
    private readonly services: HistoryServices,
    private readonly show: (view: HistoryView) => void,
  ) {}

  selectRevision(
    revision: number,
    atEvent?: number,
    fromPanel = false,
  ): Promise<boolean> {
    return this.select(revision, fromPanel, undefined, atEvent);
  }

  selectRun(
    run: HistoryRun,
    through?: number,
    fromPanel = false,
  ): Promise<boolean> {
    const cached = this.completedRuns.get(run.run_id);
    const snapshot =
      run.finished_at && cached?.finished_at === run.finished_at ? cached : run;
    const selecting = this.select(snapshot.revision, fromPanel, snapshot);
    this.selectingRun = selecting;
    if (through !== undefined && snapshot.finished_at && !snapshot.result) {
      this.panelOutput = fromPanel ? new AbortController() : undefined;
      void this.refreshSelectedRun(
        { through_event_seq: through, through_review_seq: 0 },
        this.panelOutput?.signal ?? this.lifetime.signal,
        [snapshot],
      );
    }
    return selecting.finally(() => {
      if (this.selectingRun === selecting) this.selectingRun = undefined;
    });
  }

  async refreshSelectedRun(
    cut: ReviewCut,
    panelSignal: AbortSignal,
    summaries: readonly HistoryRun[] = [],
  ): Promise<void> {
    this.runRefresh?.abort();
    const run = this.requestedRun;
    const readRun = this.services.readRun;
    if (
      !run ||
      run.result ||
      cut.through_event_seq <= run.start_seq ||
      !readRun
    )
      return;
    const controller = new AbortController();
    this.runRefresh = controller;
    const current = AbortSignal.any([
      controller.signal,
      this.lifetime.signal,
      panelSignal,
    ]);
    const timeout = AbortSignal.timeout(10_000);
    const signal = AbortSignal.any([current, timeout]);
    const selecting = this.selectingRun;
    const listed = summaries.find((item) => item.run_id === run.run_id);
    let feedPending = true;
    let pendingShown = false;
    let readyOutput: HistoryRun | undefined;

    const publish = (candidate: HistoryRun, pending: boolean) => {
      const shown = this.shown;
      if (
        current.aborted ||
        this.requestedRun?.run_id !== run.run_id ||
        candidate.run_id !== run.run_id ||
        !candidate.finished_at ||
        shown?.run?.run_id !== run.run_id ||
        shown.run.result
      )
        return;
      if (candidate.result) this.cacheRun(candidate);
      this.requestedRun = candidate;
      this.shown = {
        kind: 'revision',
        document: shown.document,
        run: candidate,
      };
      pendingShown = pending;
      this.show(
        pending ? { ...this.shown, runOutputPending: true } : this.shown,
      );
    };

    const clearPending = () => {
      const shown = this.shown;
      if (
        pendingShown &&
        this.runRefresh === controller &&
        !controller.signal.aborted &&
        !this.lifetime.signal.aborted &&
        shown?.run?.run_id === run.run_id
      ) {
        pendingShown = false;
        this.show(shown);
      }
    };
    const finishOutput = () => {
      feedPending = false;
      clearPending();
    };
    panelSignal.addEventListener('abort', clearPending, { once: true });
    timeout.addEventListener('abort', finishOutput, { once: true });
    const readOutput = async () => {
      try {
        const output = await readRun(run, cut.through_event_seq, signal);
        if (
          !signal.aborted &&
          output?.result &&
          output.run_id === run.run_id &&
          output.finished_at
        )
          readyOutput = output;
        if ((await selecting) === false) return;
        if (readyOutput) publish(readyOutput, false);
      } finally {
        feedPending = false;
        await selecting;
        finishOutput();
      }
    };
    const readStatus = async () => {
      const summary =
        listed ??
        (run.finished_at
          ? run
          : await this.services.readRunSummary?.(run, cut, signal));
      if ((await selecting) === false) return;
      if (summary && !readyOutput) publish(summary, feedPending);
    };

    try {
      await Promise.allSettled([readOutput(), readStatus()]);
    } finally {
      panelSignal.removeEventListener('abort', clearPending);
      timeout.removeEventListener('abort', finishOutput);
      if (this.runRefresh === controller) this.runRefresh = undefined;
    }
  }

  private cacheRun(run: HistoryRun) {
    this.completedRuns.set(run.run_id, run);
    if (this.completedRuns.size > 16)
      this.completedRuns.delete(this.completedRuns.keys().next().value!);
  }

  private async select(
    revision: number,
    fromPanel: boolean,
    run?: HistoryRun,
    anchor?: number,
  ): Promise<boolean> {
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      this.lifetime.signal.aborted
    )
      return false;
    this.runRefresh?.abort();
    this.panelOutput = undefined;
    this.selection?.abort();
    const selection = new AbortController();
    this.selection = selection;
    this.panelSelection = fromPanel;
    const { signal } = selection;
    this.requestedRun = run;
    const atEvent = run?.start_seq ?? anchor;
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
      if (!signal.aborted) {
        this.requestedRun = undefined;
        this.runRefresh?.abort();
        this.show({ kind: 'error', revision, document: this.shown?.document });
      }
      return false;
    } finally {
      if (this.selection === selection) this.selection = undefined;
    }
  }

  cancelPanelSelection(): void {
    this.panelOutput?.abort();
    if (this.panelSelection) this.cancelSelection();
  }

  cancelSelection(): void {
    if (!this.selection || this.lifetime.signal.aborted) return;
    this.runRefresh?.abort();
    this.selection.abort();
    this.selection = undefined;
    this.requestedRun = this.shown?.run;
    this.show(this.shown ?? { kind: 'live' });
  }

  returnToLive(): void {
    this.runRefresh?.abort();
    this.selection?.abort();
    this.shown = undefined;
    this.requestedRun = undefined;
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
