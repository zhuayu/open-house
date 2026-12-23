# Tools for Open House

Read the [repository guide](../../AGENTS.md) before changing this directory.
The local host in [src/host.mjs](../../src/host.mjs) prepares the runtime profile, environment and namespace. It calls `tools/dev` to manage the daemon, web server and Electron sidecar.

## Development

Use the repository root for the standard build and for operations on the user's running instance. Check the instance namespace before inspecting logs or stopping it. Run product tests in a separate namespace.

```sh
pnpm run build
pnpm run status
pnpm --filter @open-design/tools-dev typecheck
pnpm --filter @open-design/tools-dev test
pnpm --filter @open-design/tools-dev build
```

## Boundaries

- Keep lifecycle tests under `tools/dev/tests/` and implementation under `tools/dev/src/`.
- Use `@open-design/sidecar-proto`, `@open-design/sidecar` and `@open-design/platform` for process identity, IPC and namespace paths. Pass the namespace once so all three apps discover the same instance.
- Namespace controls data and log paths. Use `--daemon-port` and `--web-port` for transport. The corresponding internal variables are `OD_PORT` and `OD_WEB_PORT`.
- The Electron app uses the Harness single-instance lock and backend lifecycle controller. Keep native actions, desktop authentication and export behavior in [apps/desktop](../apps/desktop/).
