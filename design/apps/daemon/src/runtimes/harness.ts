/** The root build bundles Cordis and the Harness registry once for both hosts. */
export async function loadAgentRuntime() {
  if (process.env.OPEN_HOUSE_DSH !== '1') return null;
  // The daemon's src/ and dist/ trees have identical relative paths. Never
  // resolve executable code from a project's cwd or an API-supplied path.
  const entry = new URL('../../../../../.local/agents.mjs', import.meta.url);
  const { createAgentRuntime } = await import(entry.href);
  return createAgentRuntime();
}
