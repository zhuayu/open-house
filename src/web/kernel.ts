import { Context } from '@deepseek-ai/cordis'
import {
  apply, createClientModuleSystem, inject,
  type ClientModuleLoaderTarget,
} from '../../harness/packages/client/modules/src/client/index.ts'
import { bootClient } from '../../harness/packages/client/web/src/boot-client.ts'
import { mountClient } from '../../harness/packages/client/web/src/mount.ts'
import type { WorkbenchHooks } from '../../design/apps/web/src/runtime/harness-web.mjs'

const modulesId = '@deepseek-ai/dsh-client-modules'
const scrollId = '@open-house/chat-scroll'
const workspaceId = '@open-house/workspace'

/**
 * Next serves the page and owns React. Harness owns the application's client
 * plugins, dependency order and mount lifetime. Registrations stay local to
 * the page, so another tab or a remount cannot consume stale entries.
 */
function createModules(hooks: WorkbenchHooks, signal: AbortSignal) {
  const target: ClientModuleLoaderTarget = {
    mode: 'queue',
    pendingQueue: [],
    load(registration) { target.pendingQueue.push(registration) },
    create(options) {
      return createClientModuleSystem(target, { id: modulesId, exports: { apply, inject } }, options)
    },
  }
  const plugins = [
    {
      id: scrollId,
      factory: () => ({
        inject: ['modules'],
        apply(scope: Context) {
          // React's development remount may retire a client during activation.
          // Its plugins can resolve, but must not acquire a second listener.
          if (!signal.aborted) {
            scope.effect(hooks.installChatScrollTakeover, 'workspace: chat scroll recovery')
            scope.effect(hooks.installChatScrollExperiments, 'workspace: chat scroll experiments')
          }
          scope.reflect.provide('workbenchScroll', true)
        },
      }),
    },
    {
      id: workspaceId,
      factory: () => ({
        inject: ['modules', 'workbenchScroll'],
        apply(scope: Context) {
          scope.reflect.provide('uiRenderer', { mount: hooks.mount })
        },
      }),
    },
  ]
  const ids = [modulesId, ...plugins.map(plugin => plugin.id)]
  // The application batch is linked into this local build. No plugin code
  // can be fetched from the workspace, an injected URL or the network.
  const rev = '1'
  return target.create({
    boot: {
      rev,
      entries: ids.map(id => ({ id, rev, url: 'bundled:' + id })),
      batches: [{ phase: 'application', url: 'bundled:workbench', rev, entries: ids }],
    },
    staticModules: plugins,
    async loadBundle() { throw new Error('The workbench requires locally bundled client modules') },
  })
}

export async function bootWorkbench(container: HTMLElement, hooks: WorkbenchHooks, signal: AbortSignal) {
  signal.throwIfAborted()
  const ctx = new Context()
  const modules = createModules(hooks, signal)
  let pending: Promise<void> | undefined
  const dispose = () => pending ??= (async () => {
    try { await ctx.fiber.dispose() }
    finally { await modules.dispose() }
  })()
  try {
    await bootClient({
      ctx, modules, manifest: modules.manifest,
      onEntryState(name, state) {
        if (state === 'active' && !signal.aborted) hooks.onActive?.(name)
      },
    })
    signal.throwIfAborted()
    if (!ctx.get('uiRenderer')) throw new Error('The Open House workspace renderer did not activate')
    await mountClient(ctx, container)
    signal.throwIfAborted()
    return dispose
  } catch (error) {
    await dispose()
    throw error
  }
}
