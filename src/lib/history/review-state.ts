import {
  authorLabel,
  type HistoryView,
  type ReviewCut,
  type ReviewItem,
  type ReviewNoteDraft,
  type ReviewPage,
} from './model';

export function reviewAuthorOptions(
  authors: ReadonlyMap<string, string>,
  items: readonly ReviewItem[],
): Map<string, string> {
  const options = new Map(authors);
  const unknown = new Set<string>();
  function remember(id: string, name: string | undefined) {
    if (options.has(id)) return;
    if (name) options.set(id, name);
    else unknown.add(id);
  }
  for (const item of items) {
    if (item.kind === 'run') {
      remember(item.run.participant_id, item.run.author_display_name);
    } else if (item.kind === 'edit') {
      const group =
        item.episode ??
        item.group ??
        item.pending_group ??
        item.revision_detail;
      if (group)
        remember(
          group.author,
          'author_display_name' in group
            ? group.author_display_name
            : undefined,
        );
    } else if (item.kind === 'context') {
      remember(item.interval.participant_id, item.interval.display_name);
    } else if (item.kind === 'note') {
      remember(item.note.author_id, item.note.author_name);
    } else if (item.kind === 'note_change') {
      remember(item.note.editor_id, item.note.editor_name);
    }
  }
  for (const id of unknown)
    if (!options.has(id)) options.set(id, authorLabel(id));
  return options;
}

export function editRange(item: ReviewItem) {
  if (item.kind !== 'edit') return;
  const group = item.episode ?? item.group ?? item.pending_group;
  return (
    group ??
    (item.revision_detail && {
      first_revision: item.revision_detail.revision,
      last_revision: item.revision_detail.revision,
    })
  );
}

export function reviewItemKey(item: ReviewItem): string {
  switch (item.kind) {
    case 'run':
      return item.run.run_id;
    case 'context':
      return item.interval.id;
    case 'note':
      return `note-${item.note.id}`;
    case 'note_change':
      return `note_change-${item.note.review_seq}`;
    case 'edit':
      return String(editRange(item)?.first_revision);
  }
}

// A continuation or window can inherit the version only from the same
// pinned list query. Filter and detail changes always request a new version.
export function inheritReviewListVersion(
  reference: ReviewPage,
  next: ReviewPage,
): ReviewPage {
  if (
    !sameReviewCut(reference, next) ||
    (reference.list_version &&
      next.list_version &&
      reference.list_version !== next.list_version)
  )
    throw new Error('Review page changed cuts or list version');
  return next.list_version || !reference.list_version
    ? next
    : { ...next, list_version: reference.list_version };
}

// Join adjacent or overlapping ranges from a single pinned, filtered list.
export function joinReviewPages(
  first: ReviewPage,
  second: ReviewPage,
): ReviewPage {
  const overlap = first.next - (second.next - second.items.length);
  if (overlap < 0) throw new Error('Review pages are not contiguous');
  const following = inheritReviewListVersion(first, second);
  return second.next <= first.next
    ? first
    : {
        ...following,
        items: [...first.items, ...second.items.slice(overlap)],
      };
}

export function rebaseReviewPage(
  page: ReviewPage | undefined,
  head: ReviewPage,
): ReviewPage | undefined {
  if (!page?.list_version || page.list_version !== head.list_version) return;
  return {
    ...page,
    through_event_seq: head.through_event_seq,
    through_review_seq: head.through_review_seq,
  };
}

export class ReviewDetailsQueue {
  private active?: {
    cut: ReviewCut;
    controller: AbortController;
    task: Promise<void>;
  };
  private pending?: ReviewCut;

  constructor(
    private readonly load: (
      cut: ReviewCut,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}

  offer(cut: ReviewCut, background: boolean): Promise<void> | undefined {
    if (!background) this.cancel();
    if (this.active) {
      this.pending = sameReviewCut(this.active.cut, cut) ? undefined : cut;
      return;
    }
    const controller = new AbortController();
    const task = this.load(cut, controller.signal).finally(() => {
      if (this.active?.controller !== controller) return;
      this.active = undefined;
      const next = this.pending;
      this.pending = undefined;
      if (next) void this.offer(next, true);
    });
    this.active = { cut, controller, task };
    return task;
  }

  pin(cut: ReviewCut, settled?: ReviewCut): Promise<void> | undefined {
    this.pending = undefined;
    if (this.active && sameReviewCut(this.active.cut, cut))
      return this.active.task;
    this.cancel();
    if (!sameReviewCut(settled, cut)) return this.offer(cut, false);
  }

  cancel(): boolean {
    const active = this.active;
    active?.controller.abort();
    this.active = undefined;
    this.pending = undefined;
    return !!active;
  }
}

export function sameReviewCut(
  left: ReviewCut | undefined,
  right: ReviewCut,
): boolean {
  return (
    left?.through_event_seq === right.through_event_seq &&
    left.through_review_seq === right.through_review_seq
  );
}

export function needsFinalReview(
  finalEvent: number | undefined,
  attemptedFinal: number | undefined,
): boolean {
  return finalEvent !== undefined && finalEvent !== attemptedFinal;
}

export function reviewExtrasFailures(
  chart: boolean,
  playback: boolean,
  notes: boolean,
  runs: boolean,
): string {
  return [
    chart ? '' : 'Timeline',
    playback ? '' : 'Playback',
    notes ? '' : 'Note and context markers',
    chart && !runs ? 'Run markers' : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export function noteMutation(draft: ReviewNoteDraft) {
  switch (draft.kind) {
    case 'edit':
      return {
        method: 'PATCH',
        path: `/${draft.original.id}`,
        body: { text: draft.text, expected_version: draft.original.version },
      };
    case 'live':
      return {
        method: 'POST',
        path: '',
        body: { text: draft.text, live: true },
      };
    case 'revision':
      return {
        method: 'POST',
        path: '',
        body: {
          text: draft.text,
          revision: draft.revision,
          event_seq: draft.event,
        },
      };
  }
}

export function isFinalReview(view: HistoryView, finalEvent?: number): boolean {
  return (
    view.kind === 'live' ||
    (view.kind === 'revision' &&
      !view.run &&
      view.document.event_seq === finalEvent)
  );
}
