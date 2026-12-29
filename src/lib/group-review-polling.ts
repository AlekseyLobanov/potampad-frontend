import { ApiError } from './api';

export interface ReviewSnapshot {
  as_of: string;
  server_now: string;
  refresh_ms: number;
}

const staleAfterMS = 15000;
const requestTimeoutMS = 15000;

/** Server timestamps establish the age of facts; subsequent age uses elapsed time. */
export class ReviewFreshness {
  private sampled?: { cut: number; age: number; receivedAt: number };

  constructor(private readonly now = () => performance.now()) {}

  observe(snapshot: ReviewSnapshot, startedAt: number): void {
    const receivedAt = this.now();
    const cut = Date.parse(snapshot.as_of);
    const serverTime = Date.parse(snapshot.server_now);
    if (!Number.isFinite(cut) || !Number.isFinite(serverTime)) {
      this.sampled = undefined;
      return;
    }
    let age =
      Math.max(0, serverTime - cut) + Math.max(0, receivedAt - startedAt);
    if (this.sampled && cut <= this.sampled.cut) {
      // A repeated or older cached cut cannot renew the time budget. Retain
      // the newest observed cut and the conservative age of this response.
      age = Math.max(age, this.age(receivedAt));
      this.sampled = { cut: this.sampled.cut, age, receivedAt };
    } else {
      this.sampled = { cut, age, receivedAt };
    }
  }

  age(now = this.now()): number {
    return this.sampled
      ? this.sampled.age + Math.max(0, now - this.sampled.receivedAt)
      : Infinity;
  }

  remaining(): number {
    return Math.max(0, staleAfterMS - this.age());
  }
}

interface PollOptions<T extends ReviewSnapshot> {
  read: (signal: AbortSignal) => Promise<T>;
  apply: (snapshot: T, signal: AbortSignal) => void | Promise<void>;
  stale: (value: boolean) => void;
  error: (error: unknown) => void;
  now?: () => number;
  jitter?: () => number;
}

/** Owns all polling timers and aborts. A request may settle after abort; it
 * cannot apply data or schedule another request after its generation ends. */
export class ReviewPolling<T extends ReviewSnapshot> {
  private readonly now: () => number;
  private readonly freshness: ReviewFreshness;
  private current?: AbortController;
  private pollTimer?: ReturnType<typeof setTimeout>;
  private ageTimer?: ReturnType<typeof setTimeout>;
  private timeout?: ReturnType<typeof setTimeout>;
  private active = false;
  private frozen = true;
  private visible = true;
  private pending = false;

  constructor(private readonly options: PollOptions<T>) {
    this.now = options.now ?? (() => performance.now());
    this.freshness = new ReviewFreshness(this.now);
  }

  start(visible = true): void {
    this.active = true;
    this.visible = visible;
    this.freeze();
    this.refresh();
  }

  refresh(replace = false): void {
    clearTimeout(this.pollTimer);
    if (replace) this.invalidate();
    if (!this.active || !this.visible) return;
    if (this.current) {
      this.pending = true;
      return;
    }
    void this.poll();
  }

  invalidate(): void {
    clearTimeout(this.pollTimer);
    clearTimeout(this.ageTimer);
    this.cancelRequest();
    this.freeze();
  }

  canMutate(): boolean {
    return (
      this.active &&
      this.visible &&
      !this.frozen &&
      this.freshness.remaining() > 0
    );
  }

  private freeze(): void {
    this.frozen = true;
    this.options.stale(true);
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    clearTimeout(this.pollTimer);
    this.cancelRequest();
    this.freeze();
    if (visible) this.refresh();
  }

  stop(): void {
    this.active = false;
    this.frozen = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.ageTimer);
    this.cancelRequest();
  }

  private cancelRequest(): void {
    clearTimeout(this.timeout);
    const request = this.current;
    this.current = undefined;
    this.pending = false;
    request?.abort();
  }

  private schedule(delay: number): void {
    if (!this.active || !this.visible) return;
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => this.refresh(), delay);
  }

  private checkAge(): void {
    clearTimeout(this.ageTimer);
    const remaining = this.freshness.remaining();
    if (remaining <= 0) this.freeze();
    else this.options.stale(this.frozen);
    if (remaining > 0) {
      this.ageTimer = setTimeout(() => this.checkAge(), remaining);
    }
  }

  private failed(request: AbortController, error: unknown): void {
    if (this.current !== request) return;
    const pending = this.pending;
    this.cancelRequest();
    clearTimeout(this.ageTimer);
    this.freeze();
    this.options.error(error);
    if (this.current) return;
    this.schedule(
      pending
        ? 0
        : error instanceof ApiError
          ? (error.retryAfterMs ?? 10000)
          : 10000,
    );
  }

  private async poll(): Promise<void> {
    const request = new AbortController();
    this.current = request;
    this.pending = false;
    const startedAt = this.now();
    this.timeout = setTimeout(
      () =>
        this.failed(request, new Error('Review update timed out. Retrying…')),
      requestTimeoutMS,
    );
    try {
      const snapshot = await this.options.read(request.signal);
      if (this.current !== request) return;
      this.freshness.observe(snapshot, startedAt);
      if (this.freshness.remaining() === 0) this.freeze();
      await this.options.apply(snapshot, request.signal);
      if (this.current !== request) return;
      clearTimeout(this.timeout);
      this.current = undefined;
      this.frozen = false;
      this.checkAge();
      this.schedule(
        this.pending
          ? 0
          : Math.max(0, snapshot.refresh_ms) + (this.options.jitter?.() ?? 0),
      );
    } catch (error) {
      this.failed(request, error);
    }
  }
}
