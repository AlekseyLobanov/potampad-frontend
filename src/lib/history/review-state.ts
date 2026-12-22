import {
  authorLabel,
  type HistoryView,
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

export async function loadReviewPageDepth(
  first: ReviewPage,
  count: number,
  next: (cursor: ReviewPage) => Promise<ReviewPage>,
  matchesAnchor?: (item: ReviewItem) => boolean,
): Promise<{ page: ReviewPage; items: ReviewItem[] }> {
  let page = first;
  const items = [...page.items];

  async function appendPage() {
    const following = await next(page);
    if (following.next <= page.next)
      throw new Error('Review cursor did not advance');
    page = following;
    items.push(...page.items);
  }

  while (page.has_more && items.length < count) await appendPage();
  if (page.has_more && matchesAnchor && !items.some(matchesAnchor))
    await appendPage();

  return { page, items };
}

export function sameReviewCut(
  left:
    | Pick<ReviewPage, 'through_event_seq' | 'through_review_seq'>
    | undefined,
  right: Pick<ReviewPage, 'through_event_seq' | 'through_review_seq'>,
): boolean {
  return (
    left?.through_event_seq === right.through_event_seq &&
    left.through_review_seq === right.through_review_seq
  );
}

export function needsFinalReview(
  finalEvent: number | undefined,
  installedEvent: number | undefined,
  attemptedFinal: number | undefined,
): boolean {
  return (
    finalEvent !== undefined &&
    finalEvent !== attemptedFinal &&
    (installedEvent === undefined || installedEvent < finalEvent)
  );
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
