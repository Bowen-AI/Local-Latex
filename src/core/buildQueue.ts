/** Run one build at a time, coalescing input during a build into one trailing request. */
export class BuildQueue<T> {
  private pending?: { request: T; done: Array<() => void> };
  private timer?: NodeJS.Timeout;
  private running?: AbortController;
  private disposed = false;

  constructor(
    private readonly build: (request: T, signal: AbortSignal) => Promise<void>,
    private readonly report: (error: unknown) => void
  ) {}

  get hasPendingBuild(): boolean {
    return this.pending !== undefined;
  }

  schedule(request: T, delayMs = 0): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return new Promise((resolve) => {
      if (this.pending) {
        this.pending.request = request;
        this.pending.done.push(resolve);
      } else {
        this.pending = { request, done: [resolve] };
      }
      clearTimeout(this.timer);
      this.timer = undefined;
      if (delayMs > 0) {
        this.timer = setTimeout(() => {
          this.timer = undefined;
          void this.drain();
        }, delayMs);
      } else {
        void this.drain();
      }
    });
  }

  private async drain(): Promise<void> {
    if (this.running || this.timer || !this.pending) return;
    const { request, done } = this.pending;
    this.pending = undefined;
    this.running = new AbortController();
    try {
      await this.build(request, this.running.signal);
    } catch (error) {
      this.report(error);
    } finally {
      this.running = undefined;
      done.forEach((resolve) => resolve());
      void this.drain();
    }
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.pending?.done.forEach((resolve) => resolve());
    this.pending = undefined;
    this.running?.abort();
  }
}
