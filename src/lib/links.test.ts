import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  issueReviewerLink,
  parseInvite,
  participantURL,
  reviewerURL,
} from './links';

const origin = 'https://potampad.test';
afterEach(() => vi.unstubAllGlobals());

describe('River invitations', () => {
  it('accepts a normalized alias and a same-origin participant link', () => {
    expect(parseInvite(' Blue-Hippo ', origin)).toEqual({
      alias: 'blue-hippo',
    });
    expect(parseInvite(`${origin}/room/Blue-Hippo`, origin)).toEqual({
      alias: 'blue-hippo',
    });
    expect(parseInvite('/r/blue-hippo', origin)).toEqual({
      alias: 'blue-hippo',
    });
  });

  it('round-trips a reviewer link and keeps the participant link free of secrets', () => {
    const secret = 'fixture_test-123';
    const link = reviewerURL('blue-hippo', secret, origin);
    expect(parseInvite(link, origin)).toEqual({ alias: 'blue-hippo', secret });
    expect(new URL(link).search).toBe('');
    expect(participantURL('blue-hippo', origin)).toBe(`${origin}/r/blue-hippo`);
  });

  it.each([
    'https://other.test/r/blue-hippo#reviewer=synthetic',
    'https://potampad.test@other.test/r/blue-hippo#reviewer=synthetic',
    'http://potampad.test/r/blue-hippo#reviewer=synthetic',
    '//other.test/r/blue-hippo#reviewer=synthetic',
    '/r/blue-hippo?reviewer=synthetic',
    '/r/blue-hippo#reviewer=a&reviewer=b',
    '/r/blue-hippo#reviewer=',
    '/r/blue%2fhippo',
    '/admin',
  ])(
    'rejects unusable invites without including the value in the error',
    (value) => {
      expect(() => parseInvite(value, origin)).toThrow(
        'Enter a room alias or a link from this PotamPad instance.',
      );
    },
  );

  it('requests a fresh reviewer link on every invocation and uses the application origin', async () => {
    vi.stubGlobal('location', new URL(origin));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { reviewer_url: 'https://other.test', reviewer_secret: 'one' },
          { status: 201 },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          { reviewer_url: 'https://other.test', reviewer_secret: 'two' },
          { status: 201 },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    await expect(issueReviewerLink('blue-hippo')).resolves.toBe(
      `${origin}/r/blue-hippo#reviewer=one`,
    );
    await expect(issueReviewerLink('blue-hippo')).resolves.toBe(
      `${origin}/r/blue-hippo#reviewer=two`,
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe(
      '/api/v1/rooms/blue-hippo/reviewer-links',
    );
  });
});
