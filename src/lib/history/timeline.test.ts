import { expect, it } from 'vitest';
import {
  formatInterviewElapsed,
  hasNewReviewCut,
  type InterviewClock,
} from './timeline';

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
