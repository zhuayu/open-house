import { Context } from '@deepseek-ai/cordis'
import type { JobId, JobOutcome } from '@deepseek-ai/dsh-jobs'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'

declare module '@deepseek-ai/dsh-jobs/view' {
  interface JobKindMap {
    'open-house': 'open-house'
  }
}

type Run = { agentId?: string | null }
type Stop = () => Promise<unknown>
type Dispatch = {
  launch(): void
  wait(): Promise<{ status: string }>
  shutdown: Stop
}
type Task = {
  id: JobId
  stop: Stop
  stopping?: Promise<unknown>
}

/**
 * A private Harness controller per daemon. The daemon authorizes access to a
 * run before passing the in-memory object here. Neither the public run id nor
 * the agent's resume token acts as a job capability.
 */
export async function createAgentRuntime() {
  const ctx = new Context()
  const tasks = new WeakMap<Run, Task>()
  let closing = false
  try {
    // The workbench already applies admission per project. A second quota on
    // Harness's shared unowned bucket would limit unrelated projects together.
    await ctx.plugin(LocalJobRegistry, { maxConcurrentJobsPerOwner: Number.MAX_SAFE_INTEGER })
    ctx.jobs.attachController('open-house')
    ctx.jobs.events.subscribe({ owners: 'all' }, event => {
      // Persistence, logs and replay belong to the daemon. Keep no second
      // history of prompts, tool calls, paths or agent responses.
      if (!closing && event.type === 'settled') ctx.jobs.remove(event.job.id)
    })
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }

  return {
    start(run: Run, dispatch: Dispatch) {
      if (closing) throw new Error('Agent runtime is shutting down')
      return ctx.jobs.start({
        kind: 'open-house',
        label: run.agentId || 'agent',
        run({ id }) {
          const task: Task = { id, stop: dispatch.shutdown }
          // Launch can resolve immediately after spawn. Follow the physical
          // run until its terminal event, including same-run retry backoff.
          const done = dispatch.wait().then(({ status }): JobOutcome => {
            // A synchronous resume can already have reused the run object.
            if (tasks.get(run) === task) tasks.delete(run)
            if (status === 'succeeded') return { status: 'completed' }
            if (status === 'canceled') return { status: 'killed' }
            return { status: 'failed' }
          })
          dispatch.launch()
          tasks.set(run, task)
          return {
            done,
            cancel() {
              // Teardown may race a terminal event or its resumed successor.
              if (tasks.get(run) !== task) return
              task.stopping ??= task.stop()
            },
          }
        },
      })
    },
    cancel(run: Run, stop: Stop) {
      const task = tasks.get(run)
      // Includes cancellation before dispatch and restored terminal runs.
      if (!task) return stop()
      if (!task.stopping) {
        task.stop = stop
        ctx.jobs.kill(task.id)
      }
      return task.stopping
    },
    list() {
      return ctx.jobs.list()
    },
    async dispose() {
      closing = true
      await ctx.fiber.dispose()
    },
  }
}
