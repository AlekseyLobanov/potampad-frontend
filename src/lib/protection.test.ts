import { afterEach, expect, it, vi } from 'vitest';
import { solveChallengeWorkers } from 'altcha/lib';
import { proofHeaders } from './protection';

vi.mock('altcha/lib', () => ({ solveChallengeWorkers: vi.fn() }));
vi.mock('altcha/workers/pbkdf2?worker', () => ({
  default: class {
    terminate = vi.fn();
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function challenge() {
  return {
    parameters: {
      algorithm: 'PBKDF2/SHA-256',
      nonce: 'nonce',
      salt: 'salt',
      cost: 1,
      keyLength: 32,
      keyPrefix: '00',
      expiresAt: Math.floor(Date.now() / 1000) + 120,
    },
    signature: 'signature',
  };
}
function fetchReply(body: unknown) {
  vi.stubGlobal('location', new URL('https://potampad.test'));
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(body)));
}
it('skips workers when server exempts the operation', async () => {
  fetchReply({ required: false });
  expect(await proofHeaders('create', undefined)).toEqual({});
  expect(solveChallengeWorkers).not.toHaveBeenCalled();
});
it('attaches the official solution and terminates workers', async () => {
  const issued = challenge();
  fetchReply({ required: true, challenge: issued });
  let worker: Worker | undefined;
  vi.mocked(solveChallengeWorkers).mockImplementation(async (options) => {
    worker = await options.createWorker('PBKDF2/SHA-256');
    return { counter: 1, derivedKey: 'key', time: 1 };
  });
  const progress = vi.fn();
  const headers = await proofHeaders(
    'export',
    'blue-hippo',
    undefined,
    progress,
  );
  const payload = JSON.parse(atob(headers['X-PotamPad-Proof']));
  expect(payload.challenge).toEqual(issued);
  expect(payload.solution.counter).toBe(1);
  expect(worker?.terminate).toHaveBeenCalledOnce();
  expect(progress.mock.calls).toEqual([[true], [false]]);
});
it('reports expiry without retrying the challenge', async () => {
  fetchReply({ required: true, challenge: challenge() });
  vi.mocked(solveChallengeWorkers).mockResolvedValue(null);
  await expect(proofHeaders('create', undefined)).rejects.toMatchObject({
    code: 'proof_expired',
  });
  expect(fetch).toHaveBeenCalledOnce();
});
it('does no work for an already cancelled operation', async () => {
  fetchReply({ required: false });
  const operation = new AbortController();
  operation.abort();
  await expect(
    proofHeaders('create', undefined, operation.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
});

it('cancels an active verification and disposes its worker without retry', async () => {
  fetchReply({ required: true, challenge: challenge() });
  let worker: Worker | undefined;
  vi.mocked(solveChallengeWorkers).mockImplementation(async (options) => {
    worker = await options.createWorker('PBKDF2/SHA-256');
    return new Promise((resolve) =>
      options.controller?.signal.addEventListener(
        'abort',
        () => resolve(null),
        { once: true },
      ),
    );
  });
  const controller = new AbortController();
  const progress = vi.fn();
  const pending = proofHeaders(
    'create',
    undefined,
    controller.signal,
    progress,
  );
  await vi.waitFor(() => expect(worker).toBeDefined());
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(worker?.terminate).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  expect(progress.mock.calls).toEqual([[true], [false]]);
});
