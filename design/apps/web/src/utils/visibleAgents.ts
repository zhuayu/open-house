import type { AgentInfo } from '../types';

const HIDDEN_LOCAL_CLI_AGENT_IDS = new Set(['byok-opencode']);

export function isVisibleLocalCliAgent(agent: Pick<AgentInfo, 'id'>): boolean {
  return !HIDDEN_LOCAL_CLI_AGENT_IDS.has(agent.id);
}

/**
 * How many detected agents the picker will actually present as usable.
 *
 * Counting the raw detection list instead would include agents that are
 * deliberately hidden from the UI, so a rescan could announce more CLIs than
 * the list beneath it ever renders — "3 available" above a list of two.
 */
export function availableVisibleAgentCount(agents: AgentInfo[], selectedId?: string | null): number {
  return localCliSections(agents, selectedId).primary.filter((a) => a.available).length;
}

/**
 * The embedded profile publishes Open House's local/template choice. Keep
 * that runtime in the expanded catalog while a different working CLI is in
 * use. An active profile, a standalone dsh and any setup or repair prompts
 * stay in their normal positions. Never change the registry or saved choice.
 */
export function localCliSections(agents: readonly AgentInfo[], selectedId?: string | null) {
  const visible = agents.filter(isVisibleLocalCliAgent);
  const hasSelectedCli = visible.some((a) => a.available && a.id === selectedId);
  const embedded = hasSelectedCli && selectedId !== 'deepseek-harness'
    ? visible.find((a) => a.available && a.id === 'deepseek-harness'
        && a.models?.some((model) => model.id === 'local/template'))
    : undefined;
  return {
    primary: visible.filter((a) => a !== embedded && (a.available || deepSeekHarnessNeedsSetup(a))),
    embedded,
    catalog: visible.filter((a) => a === embedded || (!a.available && !deepSeekHarnessNeedsSetup(a))),
  };
}

export function deepSeekHarnessNeedsSetup(agent: AgentInfo): boolean {
  return (
    agent.id === 'deepseek-harness' &&
    !agent.available &&
    Boolean(agent.path) &&
    Boolean(
      agent.diagnostics?.some(
        (diagnostic) => diagnostic.reason === 'runtime-profile-incompatible',
      ),
    )
  );
}
