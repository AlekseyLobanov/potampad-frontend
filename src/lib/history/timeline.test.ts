import { expect, it } from 'vitest';
import type { ContextInterval } from './model';
import {
  formatInterviewElapsed,
  hasNewReviewCut,
  timelineBounds,
  timelineContextTracks,
  timelineTooltipPosition,
  type InterviewClock,
} from './timeline';

it('gives live notes a position before any edit or after the last edit', () => {
  const first = '2026-12-22T13:00:00Z';
  const last = '2026-12-22T13:01:00Z';
  const at = '2026-12-22T13:02:00Z';
  expect(timelineBounds(null, null, [{ anchor_at: at }])).toEqual({
    first: Date.parse(at),
    last: Date.parse(at),
  });
  expect(
    timelineBounds(first, last, [{ anchor_at: at }, { anchor_at: '' }]),
  ).toEqual({
    first: Date.parse(first),
    last: Date.parse(at),
  });
});

it('positions a tooltip above its anchor only when there is room above it', () => {
  expect(
    timelineTooltipPosition({ left: 20, width: 40, top: 60, bottom: 76 }),
  ).toEqual({ x: 40, y: 81, above: false });
  expect(
    timelineTooltipPosition({ left: 20, width: 40, top: 90, bottom: 106 }),
  ).toEqual({ x: 40, y: 85, above: true });
});

const clock: InterviewClock = {
  status: {
    interview_started_at: '2026-12-22T13:00:00Z',
    server_now: '2026-12-22T13:01:03Z',
    closed_at: null,
    through_event_seq: 10,
    through_review_seq: 4,
  },
  receivedAt: 2000,
};

it('uses the server clock and elapsed monotonic time only after the first candidate arrives', () => {
  expect(formatInterviewElapsed(undefined, 9000)).toBe('00:00:00');
  expect(
    formatInterviewElapsed(
      { ...clock, status: { ...clock.status, interview_started_at: null } },
      9000,
    ),
  ).toBe('00:00:00');
  expect(formatInterviewElapsed(clock, 1000)).toBe('00:01:03');
  expect(formatInterviewElapsed(clock, 9000)).toBe('00:01:10');
});

it('freezes at End Room and handles invalid or negative elapsed time', () => {
  const closed = {
    ...clock,
    status: { ...clock.status, closed_at: '2026-12-22T14:02:09Z' },
  };
  expect(formatInterviewElapsed(closed, 9000)).toBe('01:02:09');
  expect(
    formatInterviewElapsed(
      { ...closed, status: { ...closed.status, closed_at: 'invalid' } },
      9000,
    ),
  ).toBe('00:00:00');
  expect(
    formatInterviewElapsed(
      {
        ...closed,
        status: { ...closed.status, closed_at: '2026-12-22T12:59:59Z' },
      },
      9000,
    ),
  ).toBe('00:00:00');
});

it('refreshes for either journal advancing and ignores unchanged or older cuts', () => {
  expect(hasNewReviewCut(clock.status)).toBe(true);
  expect(hasNewReviewCut(clock.status, clock.status)).toBe(false);
  expect(
    hasNewReviewCut({ ...clock.status, through_event_seq: 11 }, clock.status),
  ).toBe(true);
  expect(
    hasNewReviewCut({ ...clock.status, through_review_seq: 5 }, clock.status),
  ).toBe(true);
  expect(
    hasNewReviewCut({ ...clock.status, through_event_seq: 9 }, clock.status),
  ).toBe(false);
});

it('gives each participant and signal a track and clips intervals to the chart', () => {
  const first = Date.parse('2026-12-22T13:00:00Z');
  const last = first + 60_000;
  const interval: ContextInterval = {
    id: 'tab',
    participant_id: 'p1',
    display_name: 'Candidate',
    kind: 'page_hidden',
    source: 'browser',
    observed_at: '2026-12-22T12:59:50Z',
    started_at: '2026-12-22T12:59:50Z',
    ended_at: '2026-12-22T13:00:12Z',
    finished: true,
    review_seq: 1,
  };
  const tracks = timelineContextTracks(
    [
      interval,
      {
        ...interval,
        id: 'focus',
        kind: 'window_unfocused',
        started_at: null,
        observed_at: '2026-12-22T13:00:30Z',
        ended_at: null,
        finished: false,
      },
      { ...interval, id: 'other', participant_id: 'p2' },
      {
        ...interval,
        id: 'late',
        started_at: '2026-12-22T13:02:00Z',
        ended_at: null,
        finished: false,
      },
      { ...interval, id: 'early', ended_at: '2026-12-22T12:59:55Z' },
    ],
    first,
    last,
  );
  expect(
    tracks.map(([label, points]) => [label, points[0].start, points[0].end]),
  ).toEqual([
    ['p1:page_hidden', first, first + 12_000],
    ['p1:window_unfocused', first + 30_000, last],
    ['p2:page_hidden', first, first + 12_000],
  ]);
  expect(timelineContextTracks([interval], NaN, last)).toEqual([]);
});
