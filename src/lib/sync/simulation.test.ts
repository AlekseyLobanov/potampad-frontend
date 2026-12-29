import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ChangeSet, EditorState } from '@codemirror/state';
import { collab } from '@codemirror/collab';
import { describe, expect, it } from 'vitest';
import {
  codeMirrorAuthority,
  probeRequest,
  probeResult,
  runAuthority,
  type Authority,
} from './oracle';
import { simulate, receiveCanonical, type Profile } from './simulation';

const baseline: Profile = {
  seed: 1,
  durationMs: 180_000,
  drainMs: 15_000,
  clients: [
    { rttMs: 50, phaseMs: 0 },
    { rttMs: 500, phaseMs: 100 },
  ],
};

const conflict: Profile = {
  ...baseline,
  seed: 3,
  durationMs: 1_000,
  jitter: 0.2,
  sharedPosition: true,
  clients: [...baseline.clients, { rttMs: 1500, phaseMs: 225 }],
};

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../tests/fixtures/concurrency.json', import.meta.url),
    'utf8',
  ),
);

describe('M0 simulation', () => {
  it('reproduces mixed RTT starvation with strict revision matching', () => {
    const report = simulate(
      { ...baseline, mode: 'strict' },
      codeMirrorAuthority,
    );
    expect(report.clients[1]).toMatchObject({
      created: 900,
      acceptedDuringInput: 0,
      staleDuringInput: 360,
    });
    expect(report.converged).toBe(true);
    // The strict profile intentionally accumulates hundreds of pending edits.
  }, 15_000);

  it.each([50, 150, 500, 1500])(
    'confirms every operation with mixed RTT 50/%i ms',
    (rttMs) => {
      const profile: Profile = {
        ...baseline,
        mode: 'rebase_revisions',
        clients: [baseline.clients[0], { rttMs, phaseMs: 100 }],
      };
      const report = simulate(profile, runAuthority);
      expect(report.converged).toBe(true);
      expect(report.duplicates).toBe(0);
      expect(report.revision).toBe(1800);
      for (const client of report.clients) {
        expect(client).toMatchObject({
          created: 900,
          confirmed: 900,
          pending: 0,
        });
        expect(client.maxMs).toBeLessThanOrEqual(5_000);
        expect(client.maxPendingAgeMs).toBeLessThanOrEqual(5_000);
      }
    },
    // Each case simulates 1,800 edits with revision-wise rebasing. Under
    // concurrent coverage instrumentation the default 5 s can be exceeded.
    15_000,
  );

  it('carries a cursor through a canonical deletion with pending Unicode input', () => {
    const start = EditorState.create({
      doc: 'a😀bc',
      extensions: collab({ clientID: 'local' }),
    });
    const local = start.update({
      changes: { from: 5, insert: 'я' },
      selection: { anchor: 6 },
    }).state;
    const updated = receiveCanonical(local, [
      { clientID: 'remote', changes: ChangeSet.of({ from: 1, to: 4 }, 5) },
    ]);
    expect(updated.doc.toString()).toBe('acя');
    expect(updated.selection.main.anchor).toBe(3);
  });

  it('catches up from the last applied revision after a 10-second interruption', () => {
    const report = simulate(
      {
        ...conflict,
        durationMs: 30_000,
        mode: 'rebase_revisions',
        fault: {
          client: 2,
          disconnectAtMs: 5_000,
          reconnectAtMs: 15_000,
          dropFirstAck: true,
        },
      },
      runAuthority,
    );
    expect(report.converged).toBe(true);
    expect(report.duplicates).toBe(0);
    expect(report.revision).toBe(
      report.clients.reduce((count, client) => count + client.created, 0),
    );
    expect(report.clients[2].maxPendingAgeMs).toBeGreaterThanOrEqual(10_000);
  });

  it('records the stock rebase divergence and checks revision-wise replay', () => {
    const stock = simulate(conflict, runAuthority);
    expect(stock).toEqual(fixture.stock);
    expect(stock.converged).toBe(false);
    expect(stock.firstDivergence).toMatchObject({ revision: 10, client: 1 });

    const candidate = simulate(
      { ...conflict, mode: 'rebase_revisions' },
      runAuthority,
    );
    expect(candidate).toEqual(fixture.revisionWise);
    expect(candidate.converged).toBe(true);
    expect(candidate.firstDivergence).toBeUndefined();
  });
});

const probe = process.env.SYNC_PROBE;
it.skipIf(!probe)(
  'compares at least 10,000 Go JSONL responses with CodeMirror',
  () => {
    const requests: string[] = [];
    const expected: ReturnType<typeof probeResult>[] = [];
    const record: Authority = (request) => {
      const result = runAuthority(request);
      requests.push(JSON.stringify(probeRequest(request)));
      expected.push(probeResult(result));
      return result;
    };
    simulate({ ...baseline, mode: 'strict' }, record);
    simulate(conflict, record);
    for (let seed = 1; requests.length < 10_000; seed++) {
      simulate(
        { ...conflict, seed, durationMs: 18_000, mode: 'rebase_revisions' },
        record,
      );
    }
    const run = spawnSync(probe!, [], {
      input: `${requests.join('\n')}\n`,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (run.error) throw run.error;
    expect(run.status, run.stderr).toBe(0);
    const responses = run.stdout.trim().split('\n');
    expect(responses).toHaveLength(requests.length);
    for (const [index, response] of responses.entries()) {
      expect(
        JSON.parse(response),
        `Probe request ${index + 1}: ${requests[index]}`,
      ).toEqual(expected[index]);
    }
  },
  60_000,
);
