export const DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX =
  'Create this project as a complete openhouse design system workspace.';

// Older projects persist the initial message. Continue to recognize it on replay.
const LEGACY_WORKSPACE_PREFIX =
  'Create this project as a complete OpenDesign design system workspace.';

export function isDesignSystemWorkspacePrompt(content: string): boolean {
  const prompt = content.trimStart();
  return prompt.startsWith(DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX)
    || prompt.startsWith(LEGACY_WORKSPACE_PREFIX);
}
