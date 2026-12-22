import { expect, it, vi } from 'vitest';
import type { ReviewItem, ReviewNote, ReviewPage } from './model';
import {
  isFinalReview,
  needsFinalReview,
  loadReviewPageDepth,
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

it('reloads the previously visible depth using cursors of the new cut', async () => {
  const item: ReviewItem = {
    kind: 'note',
    note,
    recorded_at: time,
    event_seq: 5,
  };
  const page: ReviewPage = {
    items: [item],
    next: 1,
    has_more: true,
    through_event_seq: 5,
    through_review_seq: 4,
  };
  const last = {
    ...page,
    next: 2,
    has_more: false,
    items: [{ ...item, event_seq: 4 }],
  };
  const next = vi.fn().mockResolvedValue(last);
  await expect(loadReviewPageDepth(page, 4, next)).resolves.toEqual({
    page: last,
    items: [item, ...last.items],
  });
  expect(next).toHaveBeenCalledExactlyOnceWith(page);
  await expect(
    loadReviewPageDepth(
      page,
      1,
      next,
      (candidate) => candidate.event_seq === 4,
    ),
  ).resolves.toEqual({ page: last, items: [item, ...last.items] });
  await expect(loadReviewPageDepth(page, 2, async () => page)).rejects.toThrow(
    'cursor did not advance',
  );
  await expect(loadReviewPageDepth(page, 1, next)).resolves.toEqual({
    page,
    items: [item],
  });
});

it('keeps the requested depth across Live refreshes and bounds the search for a missing scroll anchor', async () => {
  const first: ReviewPage = {
    items: [{ kind: 'note', note, recorded_at: time, event_seq: 5 }],
    next: 1,
    has_more: true,
    through_event_seq: 5,
    through_review_seq: 4,
  };
  const next = vi.fn(async (page: ReviewPage) => ({
    ...page,
    next: page.next + 1,
  }));
  for (let change = 0; change < 10; change++) {
    const page = { ...first, through_event_seq: 5 + change };
    const atTop = await loadReviewPageDepth(page, 1, next);
    expect(atTop.page.next).toBe(1);
    const scrolled = await loadReviewPageDepth(page, 2, next, () => false);
    expect(scrolled.page.next).toBe(3);
    expect(scrolled.page.has_more).toBe(true);
  }
  expect(next).toHaveBeenCalledTimes(20);
});

it('requests Final with no loaded page and retries only on a new closing boundary', () => {
  expect(needsFinalReview(8, undefined, undefined)).toBe(true);
  expect(needsFinalReview(8, 7, undefined)).toBe(true);
  expect(needsFinalReview(8, undefined, 8)).toBe(false);
  expect(needsFinalReview(8, 8, undefined)).toBe(false);
  expect(needsFinalReview(undefined, 7, undefined)).toBe(false);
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
