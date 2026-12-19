import { request, roomEndpoint } from './api';
import { normalizeAlias, parseRoute, roomPath } from './route';

export interface Invite {
  alias: string;
  secret?: string;
}

const invalidInvite =
  'Enter a room alias or a link from this PotamPad instance.';

export function parseInvite(value: string, origin: string): Invite {
  const entry = value.trim();
  if (roomPath(entry)) return { alias: normalizeAlias(entry) };

  const url = URL.parse(entry, origin);
  const absolutePath = entry.startsWith('/') && !entry.startsWith('//');
  const absoluteURL = /^https?:\/\//i.test(entry);
  if (
    !url ||
    (!absolutePath && !absoluteURL) ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search
  ) {
    throw new Error(invalidInvite);
  }
  const route = parseRoute(url.pathname);
  if (route.kind !== 'room') throw new Error(invalidInvite);
  if (!url.hash) return { alias: route.alias };

  const params = new URLSearchParams(url.hash.slice(1));
  const secret = params.get('reviewer');
  if (!secret || params.size !== 1) throw new Error(invalidInvite);
  return { alias: route.alias, secret };
}

export function participantURL(
  alias: string,
  origin = location.origin,
): string {
  const path = roomPath(alias);
  if (!path) throw new TypeError('Invalid room alias');
  return new URL(path, origin).href;
}

export function reviewerURL(
  alias: string,
  secret: string,
  origin = location.origin,
): string {
  const url = new URL(participantURL(alias, origin));
  url.hash = new URLSearchParams({ reviewer: secret }).toString();
  return url.href;
}

export async function issueReviewerLink(
  alias: string,
  signal?: AbortSignal,
): Promise<string> {
  const { reviewer_secret } = await request<{ reviewer_secret: string }>(
    `${roomEndpoint(alias)}/reviewer-links`,
    {
      method: 'POST',
      signal,
    },
  );
  if (!reviewer_secret) throw new Error('The reviewer link is unavailable.');
  return reviewerURL(alias, reviewer_secret);
}
