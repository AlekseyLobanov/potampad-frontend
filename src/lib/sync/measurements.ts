import type { Transaction } from '@codemirror/state';
import type { SyncMetricsReport } from './transport';

const intervalMS = 5_000;
const maxAgeMS = 24 * 60 * 60 * 1_000;
const maxSamples = 256;

export class SyncMeasurements {
  private readonly editTimes = new WeakMap<Transaction, number>();
  private readonly timer: ReturnType<typeof setInterval>;
  private echoMS: number[] = [];
  private pendingAgeMS?: number;
  private sawFallback = false;
  private sseFallback = 0;
  private staleRetries = 0;
  private request?: AbortController;

  constructor(
    private readonly send: (
      report: SyncMetricsReport,
      signal: AbortSignal,
    ) => Promise<void>,
    private readonly oldestPending: () => Transaction | undefined,
    private readonly offline: () => boolean,
  ) {
    this.timer = setInterval(() => this.flush(), intervalMS);
  }

  startEdit(origin: Transaction): void {
    this.editTimes.set(origin, performance.now());
  }

  confirmEdit(origin: Transaction): void {
    const age = this.age(origin);
    this.editTimes.delete(origin);
    if (age !== undefined && this.echoMS.length < maxSamples)
      this.echoMS.push(age);
  }

  fallback(): void {
    if (this.sawFallback) return;
    this.sawFallback = true;
    this.sseFallback = 1;
  }

  staleRetry(): void {
    this.staleRetries = Math.min(this.staleRetries + 1, maxSamples);
  }

  dispose(): void {
    clearInterval(this.timer);
    this.request?.abort();
  }

  private age(origin: Transaction): number | undefined {
    const start = this.editTimes.get(origin);
    if (start !== undefined)
      return Math.min(Math.round(performance.now() - start), maxAgeMS);
  }

  private flush(): void {
    const oldest = this.oldestPending();
    const age = oldest && this.age(oldest);
    if (age !== undefined)
      this.pendingAgeMS = Math.max(this.pendingAgeMS ?? 0, age);
    if (this.offline()) return;
    if (this.request) {
      this.request.abort();
      return;
    }
    if (
      !this.echoMS.length &&
      this.pendingAgeMS === undefined &&
      !this.sseFallback &&
      !this.staleRetries
    )
      return;

    const report = {
      echo_ms: this.echoMS,
      pending_age_ms: this.pendingAgeMS,
      sse_fallback: this.sseFallback,
      stale_retries: this.staleRetries,
    };
    this.echoMS = [];
    this.pendingAgeMS = undefined;
    this.sseFallback = 0;
    this.staleRetries = 0;
    this.request = new AbortController();
    void this.send(report, this.request.signal)
      .catch(() => undefined)
      .finally(() => {
        this.request = undefined;
      });
  }
}
