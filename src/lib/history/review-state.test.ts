import { expect, it } from 'vitest';
import type { ReviewItem, ReviewNote, ReviewPage } from './model';
import {
  isFinalReview,
  needsFinalReview,
  editRange,
  joinReviewPages,
  inheritReviewListVersion,
  rebaseReviewPage,
  reviewItemKey,
  ReviewDetailsQueue,
  noteMutation,
  reviewAuthorOptions,
  reviewExtrasFailures,
  sameReviewCut,
} from './review-state';

const time = '2026-12-22T14:00:00Z';
const note: ReviewNote = {
  id: 'note',
  version: 3,
  review_seq: 4,
  revision: 1,
  event_seq: 5,
  anchor_at: time,
  recorded_at: time,
  author_id: 'p',
  author_name: 'Old name',
  editor_id: 'editor',
  editor_name: 'Editor',
  text: 'Milestone',
};

it('uses current participant names and falls back to the newest named event for departed participants', () => {
  const base = { recorded_at: time, event_seq: 5 };
  const items: ReviewItem[] = [
    { ...base, kind: 'note', note },
    { ...base, kind: 'note_change', note },
    {
      ...base,
      kind: 'note_change',
      note: { ...note, editor_name: 'Older editor' },
    },
    {
      ...base,
      kind: 'context',
      interval: {
        id: 'interval',
        participant_id: 'guest',
        display_name: 'Guest',
        kind: 'page_hidden',
        source: 'browser',
        observed_at: time,
        started_at: time,
        ended_at: null,
        review_seq: 1,
        finished: false,
      },
    },
    {
      ...base,
      kind: 'edit',
      revision_detail: {
        revision: 1,
        event_seq: 5,
        author: 'a1234',
        recorded_at: time,
        added: 1,
        deleted: 0,
      },
    },
    {
      ...base,
      kind: 'run',
      run: {
        run_id: 'run',
        start_seq: 6,
        revision: 1,
        language: 'python',
        participant_id: 'p',
        author_display_name: 'Earlier name',
        started_at: time,
        finished_at: null,
        result: null,
      },
    },
  ];
  expect(
    Object.fromEntries(
      reviewAuthorOptions(
        new Map([
          ['p', 'Casey'],
          ['q', 'Casey'],
        ]),
        items,
      ),
    ),
  ).toEqual({
    p: 'Casey',
    q: 'Casey',
    editor: 'Editor',
    guest: 'Guest',
    a1234: 'Participant 1234',
  });
});

const cut = (event: number, review = event) => ({
  through_event_seq: event,
  through_review_seq: review,
});

it('joins pages using their positions on the same pair of journal boundaries', () => {
  const item: ReviewItem = {
    kind: 'note',
    note,
    recorded_at: time,
    event_seq: 5,
  };
  const page: ReviewPage = {
    ...cut(5),
    items: [item, item],
    next: 2,
    has_more: true,
  };
  const overlap = {
    ...page,
    next: 3,
    has_more: false,
    items: [item, { ...item, event_seq: 3 }],
  };
  expect(joinReviewPages(page, overlap)).toEqual({
    ...overlap,
    items: [item, ...overlap.items],
  });
  expect(joinReviewPages(page, { ...page, items: [item] })).toBe(page);
  expect(() => joinReviewPages(page, { ...overlap, next: 5 })).toThrow(
    'not contiguous',
  );
  expect(() => joinReviewPages(page, { ...overlap, ...cut(5, 6) })).toThrow(
    'changed cuts',
  );
});

it('keeps the edit key when the group changes and distinguishes notes and their edits', () => {
  expect(
    reviewItemKey({ kind: 'note', note, recorded_at: time, event_seq: 1 }),
  ).toBe('note-note');
  expect(
    reviewItemKey({
      kind: 'note_change',
      note,
      recorded_at: time,
      event_seq: 1,
    }),
  ).toBe('note_change-4');
  const item: ReviewItem = {
    kind: 'edit',
    recorded_at: time,
    event_seq: 1,
    revision_detail: {
      revision: 1,
      event_seq: 1,
      recorded_at: time,
      author: 'p',
      added: 1,
      deleted: 0,
    },
  };
  expect(editRange(item)).toEqual({ first_revision: 1, last_revision: 1 });
  expect(reviewItemKey(item)).toBe('1');
});

function delayedDetails() {
  const requests: {
    cut: ReturnType<typeof cut>;
    signal: AbortSignal;
    release: () => void;
  }[] = [];
  const completed: ReturnType<typeof cut>[] = [];
  const queue = new ReviewDetailsQueue((cut, signal) =>
    new Promise<void>((release) => {
      requests.push({ cut, signal, release });
    }).then(() => {
      if (!signal.aborted) completed.push(cut);
    }),
  );
  return { requests, completed, queue };
}

it('lets current details finish and only loads the newest pending pair of boundaries', async () => {
  const { queue, requests, completed } = delayedDetails();
  const first = queue.offer(cut(1), true);
  queue.offer(cut(2), true);
  queue.offer(cut(2, 3), true);
  expect(requests.map(({ cut }) => cut)).toEqual([cut(1)]);
  requests[0].release();
  await first;
  expect(completed).toEqual([cut(1)]);
  expect(requests.map(({ cut }) => cut)).toEqual([cut(1), cut(2, 3)]);
  requests[1].release();
});

it('lets Final supersede background work and ignores late replies after close', async () => {
  const { queue, requests, completed } = delayedDetails();
  const first = queue.offer(cut(1), true);
  queue.offer(cut(2), true);
  const final = queue.offer(cut(3), false);
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests.map(({ cut }) => cut)).toEqual([cut(1), cut(3)]);
  requests[1].release();
  await final;
  queue.cancel();
  requests[0].release();
  await first;
  expect(completed).toEqual([cut(3)]);
  const reopened = queue.offer(cut(3), false);
  queue.cancel();
  requests[2].release();
  await reopened;
  expect(completed).toEqual([cut(3)]);
});

it('discards pending and active background details when the reader selects history', async () => {
  const { queue, requests, completed } = delayedDetails();
  const first = queue.offer(cut(1), true);
  queue.offer(cut(2), true);
  expect(queue.cancel()).toBe(true);
  requests[0].release();
  await first;
  expect(completed).toEqual([]);
  expect(requests).toHaveLength(1);
});

it('requests details for a new Final cut even if the list already saw it', () => {
  expect(needsFinalReview(8, undefined)).toBe(true);
  expect(needsFinalReview(8, 7)).toBe(true);
  expect(needsFinalReview(8, 8)).toBe(false);
  expect(needsFinalReview(undefined, 7)).toBe(false);
});

it('only shares auxiliary results on the same pair of journal boundaries', () => {
  const cut = { through_event_seq: 12, through_review_seq: 3 };
  expect(sameReviewCut(cut, { ...cut })).toBe(true);
  expect(sameReviewCut(cut, { ...cut, through_review_seq: 4 })).toBe(false);
  expect(sameReviewCut(cut, { ...cut, through_event_seq: 13 })).toBe(false);
  expect(sameReviewCut(undefined, cut)).toBe(false);
});

it('lists only failed views and avoids reporting missing run markers twice when the chart fails', () => {
  expect(reviewExtrasFailures(false, true, true, false)).toBe('Timeline');
  expect(reviewExtrasFailures(true, false, false, false)).toBe(
    'Playback, Note and context markers, Run markers',
  );
  expect(reviewExtrasFailures(true, true, true, true)).toBe('');
});

it('sends a live anchor at save time and retains explicit anchors for version notes', () => {
  expect(noteMutation({ kind: 'live', text: 'Now' })).toEqual({
    method: 'POST',
    path: '',
    body: { text: 'Now', live: true },
  });
  expect(
    noteMutation({ kind: 'revision', revision: 1, event: 5, text: 'Then' }),
  ).toEqual({
    method: 'POST',
    path: '',
    body: { text: 'Then', revision: 1, event_seq: 5 },
  });
  expect(
    noteMutation({ kind: 'edit', original: note, text: 'Update' }),
  ).toEqual({
    method: 'PATCH',
    path: '/note',
    body: { text: 'Update', expected_version: 3 },
  });
});

it('shows the return action for a different cut or a historical run at the final revision', () => {
  const document = { revision: 1, event_seq: 5, language: 'python', text: 'x' };
  expect(isFinalReview({ kind: 'live' }, 5)).toBe(true);
  expect(isFinalReview({ kind: 'revision', document }, 5)).toBe(true);
  expect(isFinalReview({ kind: 'revision', document }, 6)).toBe(false);
  expect(isFinalReview({ kind: 'loading', revision: 1, document }, 5)).toBe(
    false,
  );
  expect(
    isFinalReview(
      {
        kind: 'revision',
        document,
        run: {
          run_id: 'run',
          start_seq: 5,
          revision: 1,
          language: 'python',
          participant_id: 'p',
          started_at: time,
          finished_at: null,
          result: null,
        },
      },
      5,
    ),
  ).toBe(false);
});

it('keeps the active selected cut and drops later Live details', async () => {
  const { queue, requests, completed } = delayedDetails();
  const first = queue.offer(cut(1), true);
  queue.offer(cut(2), true);
  expect(queue.pin(cut(1))).toBe(first);
  requests[0].release();
  await first;
  expect(completed).toEqual([cut(1)]);
  expect(requests).toHaveLength(1);
});

it('switches both selected boundaries and prevents earlier responses from reviving work after Final or hide', async () => {
  const { queue, requests, completed } = delayedDetails();
  const stale = queue.offer(cut(3, 1), true);
  const selected = queue.pin(cut(3, 2));
  expect(requests[0].signal.aborted).toBe(true);
  expect(queue.pin(cut(3, 2))).toBe(selected);
  const final = queue.offer(cut(4, 3), false);
  requests[2].release();
  await final;
  requests[1].release();
  requests[0].release();
  await Promise.all([stale, selected]);
  expect(completed).toEqual([cut(4, 3)]);
  expect(queue.pin(cut(4, 3), cut(4, 3))).toBeUndefined();
  const reopened = queue.pin(cut(4, 4), cut(4, 3));
  queue.cancel();
  requests[3].release();
  await reopened;
  expect(completed).toEqual([cut(4, 3)]);
});

it('rebases retained ranges only on server confirmation of all filtered rows', () => {
  const item: ReviewItem = {
    kind: 'note',
    note,
    recorded_at: time,
    event_seq: 5,
  };
  const page: ReviewPage = {
    ...cut(5, 1),
    items: [item],
    next: 99,
    has_more: true,
    list_version: 'same',
  };
  const newHead = { ...page, ...cut(6, 2), next: 1, has_more: false };
  const rebased = rebaseReviewPage(page, newHead);
  expect(rebased).toEqual({ ...page, ...cut(6, 2) });
  expect(rebased?.items).toBe(page.items);
  expect(
    rebaseReviewPage(page, { ...newHead, list_version: 'changed' }),
  ).toBeUndefined();
  expect(
    rebaseReviewPage(page, { ...newHead, list_version: undefined }),
  ).toBeUndefined();
});

it('forces a same-cut Refresh while selecting that cut reuses the active task', async () => {
  const { queue, requests, completed } = delayedDetails();
  const active = queue.offer(cut(1), true);
  expect(queue.pin(cut(1))).toBe(active);
  expect(requests).toHaveLength(1);
  queue.offer(cut(2), true);
  expect(requests).toHaveLength(1);

  const refresh = queue.offer(cut(1), false);
  expect(requests).toHaveLength(2);
  expect(requests[0].signal.aborted).toBe(true);
  expect(requests[1].signal.aborted).toBe(false);
  requests[1].release();
  await refresh;

  const live = queue.offer(cut(3), true);
  requests[0].release();
  await active;
  expect(queue.pin(cut(3))).toBe(live);
  requests[2].release();
  await live;
  expect(completed).toEqual([cut(1), cut(3)]);
});

it('carries list versions through pinned ranges and revalidates the full projection on a new Live cut', () => {
  const item: ReviewItem = {
    kind: 'note',
    note,
    recorded_at: time,
    event_seq: 5,
  };
  const head: ReviewPage = {
    ...cut(5, 1),
    items: [item],
    next: 1,
    has_more: true,
    list_version: 'sam-revisions',
  };
  const continuation = { ...head, next: 2, list_version: undefined };
  const longer = joinReviewPages(head, continuation);
  expect(longer.list_version).toBe(head.list_version);
  expect(longer.items).toHaveLength(2);
  const window = inheritReviewListVersion(head, { ...continuation, next: 7 });
  expect(window.list_version).toBe(head.list_version);
  for (const updatedCut of [cut(5, 2), cut(6, 1)]) {
    expect(() =>
      inheritReviewListVersion(head, { ...window, ...updatedCut }),
    ).toThrow('changed cuts');
    expect(rebaseReviewPage(longer, { ...head, ...updatedCut })?.items).toBe(
      longer.items,
    );
    expect(
      rebaseReviewPage(longer, { ...continuation, ...updatedCut }),
    ).toBeUndefined();
  }
  for (const version of ['alex-revisions', 'sam-groups']) {
    const changedQuery = { ...head, list_version: version };
    expect(rebaseReviewPage(longer, changedQuery)).toBeUndefined();
    expect(() => inheritReviewListVersion(longer, changedQuery)).toThrow(
      'list version',
    );
  }
});
