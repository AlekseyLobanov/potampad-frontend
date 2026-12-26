import { solveChallengeWorkers, type Challenge } from 'altcha/lib';
import { ApiError, jsonBody, request, roomEndpoint } from './api';

interface ChallengeReply {
  required: boolean;
  challenge?: Challenge;
}
export type VerificationProgress = (verifying: boolean) => void;

// The server decides exemptions and policy. Each user action obtains its own
// challenge; neither successful operations nor ambiguous failures are retried.
export async function proofHeaders(
  action: 'create' | 'export',
  alias?: string,
  signal?: AbortSignal,
  progress?: VerificationProgress,
): Promise<Record<string, string>> {
  signal?.throwIfAborted();
  const path =
    action === 'export'
      ? `${roomEndpoint(alias ?? '')}/protection/challenge`
      : '/protection/challenge';
  const reply = await request<ChallengeReply>(path, {
    method: 'POST',
    signal,
    ...jsonBody({ action, alias }),
  });
  signal?.throwIfAborted();
  if (reply.required === false) return {};
  const challenge = reply.challenge;
  if (
    reply.required !== true ||
    challenge?.parameters.algorithm !== 'PBKDF2/SHA-256' ||
    !challenge.signature
  )
    throw new ApiError(
      400,
      'invalid_proof',
      'Verification is unavailable. Please try again.',
    );
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const workers: Worker[] = [];
  progress?.(true);
  try {
    const solution = await solveChallengeWorkers({
      challenge,
      controller,
      concurrency: 1,
      timeout: Math.max(
        1,
        Math.min(
          90000,
          (challenge.parameters.expiresAt ?? 0) * 1000 - Date.now(),
        ),
      ),
      createWorker: async (algorithm) => {
        if (algorithm !== 'PBKDF2/SHA-256')
          throw new Error('Unsupported verification algorithm');
        if (controller.signal.aborted)
          throw new DOMException('Verification cancelled', 'AbortError');
        const { default: PbkdfWorker } = await import(
          'altcha/workers/pbkdf2?worker'
        );
        if (controller.signal.aborted)
          throw new DOMException('Verification cancelled', 'AbortError');
        const worker = new PbkdfWorker();
        workers.push(worker);
        return worker;
      },
    });
    signal?.throwIfAborted();
    if (!solution)
      throw new ApiError(
        409,
        'proof_expired',
        'Verification expired. Please try again.',
      );
    return {
      'X-PotamPad-Proof': btoa(JSON.stringify({ challenge, solution })),
    };
  } finally {
    signal?.removeEventListener('abort', abort);
    controller.abort();
    for (const worker of workers) worker.terminate();
    progress?.(false);
  }
}
