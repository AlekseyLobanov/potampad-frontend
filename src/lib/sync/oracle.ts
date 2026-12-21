import { rebaseUpdates, type Update } from '@codemirror/collab';
import type { Text } from '@codemirror/state';

export type Mode = 'strict' | 'rebase' | 'rebase_revisions';

export interface AuthorityRequest {
  mode: Mode;
  baseRevision: number;
  head: Text;
  since: readonly Update[];
  updates: readonly Update[];
}

export type AuthorityResult =
  | { lastRevision: number; updates: readonly Update[] }
  | { lastRevision: number; error: 'stale_revision' };

export type Authority = (request: AuthorityRequest) => AuthorityResult;

export const codeMirrorAuthority: Authority = ({
  mode,
  baseRevision,
  since,
  updates,
}) => {
  const revision = baseRevision + since.length;
  if (mode === 'strict' && since.length > 0) {
    return { lastRevision: revision, error: 'stale_revision' };
  }
  const canonical = rebaseUpdates(updates, since);
  return { lastRevision: revision + canonical.length, updates: canonical };
};

export const revisionWiseAuthority: Authority = (request) => {
  if (request.mode === 'strict') return codeMirrorAuthority(request);
  const updates = request.since.reduce<readonly Update[]>(
    (pending, revision) => rebaseUpdates(pending, [revision]),
    request.updates,
  );
  return {
    lastRevision: request.baseRevision + request.since.length + updates.length,
    updates,
  };
};

export const runAuthority: Authority = (request) =>
  request.mode === 'rebase_revisions'
    ? revisionWiseAuthority(request)
    : codeMirrorAuthority(request);

function wireUpdates(updates: readonly Update[]) {
  return updates.map(({ clientID, changes }) => ({
    client_id: clientID,
    changes: changes.toJSON(),
  }));
}

export function probeRequest(request: AuthorityRequest) {
  return {
    mode: request.mode,
    base_revision: request.baseRevision,
    head: request.head.toString(),
    since: wireUpdates(request.since),
    updates: wireUpdates(request.updates),
  };
}

export function probeResult(result: AuthorityResult) {
  return 'error' in result
    ? { error: result.error, last_revision: result.lastRevision }
    : {
        last_revision: result.lastRevision,
        updates: wireUpdates(result.updates),
      };
}
