import { describe, expect, it, vi } from "vitest";
import { claimDesktopOwner } from "../../src/main/desktop-owner.js";

function application(ownsLock = true) {
  let second: ((event: unknown, argv: string[], cwd: string, data: unknown) => void) | undefined;
  return {
    requestSingleInstanceLock: vi.fn(() => ownsLock),
    quit: vi.fn(),
    on(_event: "second-instance", listener: NonNullable<typeof second>) {
      second = listener;
    },
    launchAgain() {
      second?.({}, [], "", {});
    },
  };
}

function handle() {
  return { stop: vi.fn(async () => {}) };
}

describe("Harness desktop owner", () => {
  it("quits a duplicate before creating any application runtime", () => {
    const app = application(false);
    const show = vi.fn(async () => {});
    expect(claimDesktopOwner(app, show)).toBeUndefined();
    expect(app.requestSingleInstanceLock).toHaveBeenCalledOnce();
    expect(app.quit).toHaveBeenCalledOnce();
    app.launchAgain();
    expect(show).not.toHaveBeenCalled();
  });

  it("coalesces early activations and exposes one ready runtime for native actions", async () => {
    const app = application();
    const show = vi.fn(async () => {});
    const owner = claimDesktopOwner(app, show)!;
    const runtime = handle();
    const open = vi.fn(async () => runtime);
    app.launchAgain();
    app.launchAgain();
    expect(show).not.toHaveBeenCalled();
    expect(() => owner.current()).toThrow(/not running/);
    await Promise.all([owner.start(open), owner.start(open)]);
    expect(open).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith(runtime);
    expect(owner.current()).toBe(runtime);
    app.launchAgain();
    expect(show).toHaveBeenCalledTimes(2);
    await Promise.all([owner.close(), owner.close()]);
    expect(runtime.stop).toHaveBeenCalledOnce();
    app.launchAgain();
    expect(show).toHaveBeenCalledTimes(2);
    expect(() => owner.current()).toThrow(/not running/);
    await expect(owner.start(open)).rejects.toThrow(/closed/);
  });

  it("drains a late window without publishing it after shutdown", async () => {
    const app = application();
    const show = vi.fn(async () => {});
    const owner = claimDesktopOwner(app, show)!;
    const opening = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<ReturnType<typeof handle>>();
    const runtime = handle();
    const start = owner.start(() => {
      opening.resolve();
      return ready.promise;
    });
    await opening.promise;
    app.launchAgain();
    const stop = owner.close();
    ready.resolve(runtime);
    await expect(start).rejects.toThrow(/not running/);
    await stop;
    expect(show).not.toHaveBeenCalled();
    expect(runtime.stop).toHaveBeenCalledOnce();
  });

  it("does not open a window if stopped before profile startup", async () => {
    const owner = claimDesktopOwner(undefined, async () => {})!;
    const open = vi.fn(async () => handle());
    const start = owner.start(open);
    const stop = owner.close();
    await expect(start).rejects.toThrow(/not running/);
    await stop;
    expect(open).not.toHaveBeenCalled();
  });

  it("preserves startup errors and uses fresh resources on a retry", async () => {
    const error = new Error("desktop failed");
    const owner = claimDesktopOwner(undefined, async () => {})!;
    await expect(owner.start(async () => { throw error; })).rejects.toBe(error);
    expect(() => owner.current()).toThrow(/not running/);
    const runtime = handle();
    await expect(owner.start(async () => runtime)).resolves.toBe(runtime);
    await owner.close();
    expect(runtime.stop).toHaveBeenCalledOnce();
  });
});
