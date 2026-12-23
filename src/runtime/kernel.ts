/** The embedded profile owns one Cordis context per turn. Both providers use
 * the same service order. Private storage and credentials stay provider-local. */
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'

export interface AgentProfile {
  personaPrefix?: string
  registerModel(ctx: Context): void | Promise<void>
  registerTools?(ctx: Context): void
}

export async function installAgentKernel(ctx: Context, profile: AgentProfile) {
  await ctx.plugin(LlmRuntime)
  await profile.registerModel(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, profile.personaPrefix ? { personaPrefix: profile.personaPrefix } : {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  profile.registerTools?.(ctx)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
}
