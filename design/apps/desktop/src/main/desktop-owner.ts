import { DesktopBackendController } from "../harness/backend-controller.js";
import { claimDesktopSingleInstance, type DesktopSingleInstanceApplication } from "../harness/single-instance.js";

interface DesktopHandle {
  stop(): Promise<void>;
}

/** A stop can arrive before the window and its authenticated bridge finish opening. */
class WindowHost<T extends DesktopHandle> {
  private opening?: Promise<T>;
  runtime?: T;

  constructor(private readonly open: () => Promise<T>) {}

  async start(): Promise<void> {
    this.opening = this.open();
    this.runtime = await this.opening;
  }

  async stop(): Promise<void> {
    // The controller already propagates startup failures. Only a successfully
    // opened window can own resources that require the runtime's stop hook.
    const handle = await this.opening?.catch(() => undefined);
    await handle?.stop();
  }
}

/**
 * Own one Electron profile for the lifetime of the supervised process.
 * The single-instance lock is scoped by the userData path set by the caller.
 * A later launch may arrive before the splash or primary window exists.
 */
export function claimDesktopOwner<T extends DesktopHandle>(
  app: DesktopSingleInstanceApplication | undefined,
  show: (handle: T) => Promise<unknown>,
) {
  let openWindow: () => Promise<T>;
  let pendingShow = false;
  const backend = new DesktopBackendController(() => new WindowHost(openWindow), (state) => {
    if (state.phase === "ready" && pendingShow) focus();
  });

  function focus(): void {
    const active = backend.host?.runtime;
    pendingShow = !active;
    if (active) void show(active).catch((error: unknown) => console.error("Desktop focus failed", error));
  }

  if (app && !claimDesktopSingleInstance(app, focus)) return undefined;

  function current(): T {
    const active = backend.host?.runtime;
    if (!active) throw new Error("desktop sidecar is not running");
    return active;
  }

  return {
    current,
    async start(open: () => Promise<T>): Promise<T> {
      // Prepare once per attempt. Concurrent starts join the first request,
      // while a retry after a failed startup gets its own runtime resources.
      await backend.start(async () => {
        openWindow = open;
      });
      return current();
    },
    close(): Promise<void> {
      return backend.close();
    },
  };
}
