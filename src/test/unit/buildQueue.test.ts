import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildQueue } from '../../core/buildQueue';

describe('BuildQueue', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('restarts the typing delay on each edit and lets a save flush the latest request immediately', async () => {
    const build = vi.fn(async (_request: string) => {});
    const queue = new BuildQueue(build, vi.fn());
    const first = queue.schedule('edit 1', 500);
    await vi.advanceTimersByTimeAsync(400);
    const second = queue.schedule('edit 2', 500);
    await vi.advanceTimersByTimeAsync(400);
    expect(build).not.toHaveBeenCalled();
    expect(queue.hasPendingBuild).toBe(true);
    await Promise.all([first, second, queue.schedule('save')]);
    await vi.runAllTimersAsync();
    expect(build.mock.calls.map(([request]) => request)).toEqual(['save']);
    expect(queue.hasPendingBuild).toBe(false);
  });

  it('serializes builds and resolves coalesced callers only after the trailing build finishes', async () => {
    const builds: string[] = [];
    const finish: Array<() => void> = [];
    const queue = new BuildQueue<string>(async (request) => {
      builds.push(request);
      await new Promise<void>((resolve) => finish.push(resolve));
    }, vi.fn());

    const first = queue.schedule('open');
    const resolved = vi.fn();
    const second = queue.schedule('edit', 200).then(resolved);
    await vi.advanceTimersByTimeAsync(300);
    const last = queue.schedule('save');
    expect(builds).toEqual(['open']);
    finish[0]();
    await first;
    expect(builds).toEqual(['open', 'save']);
    expect(resolved).not.toHaveBeenCalled();
    finish[1]();
    await Promise.all([second, last]);
    expect(resolved).toHaveBeenCalledTimes(1);
  });

  it('retains the typing delay after an in-flight build fails and recovers on the next request', async () => {
    const error = new Error('could not start compiler');
    const report = vi.fn();
    const build = vi.fn(async (_request: string) => {}).mockRejectedValueOnce(error);
    const queue = new BuildQueue(build, report);
    const first = queue.schedule('open');
    const next = queue.schedule('edit', 500);
    await first;
    expect(report).toHaveBeenCalledWith(error);
    await vi.advanceTimersByTimeAsync(499);
    expect(build).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(build).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('aborts an active build, settles pending callers and ignores new requests after disposal', async () => {
    const build = vi.fn((_request: string, signal: AbortSignal) =>
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    );
    const queue = new BuildQueue(build, vi.fn());
    const active = queue.schedule('open');
    const pending = queue.schedule('edit', 500);
    queue.dispose();
    expect(build.mock.calls[0][1].aborted).toBe(true);
    await vi.runAllTimersAsync();
    await Promise.all([active, pending, queue.schedule('save')]);
    expect(build).toHaveBeenCalledTimes(1);
    expect(queue.hasPendingBuild).toBe(false);
  });
});
