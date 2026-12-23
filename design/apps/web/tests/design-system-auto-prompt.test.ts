import { describe, expect, it } from 'vitest';

import {
  DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX,
  isDesignSystemWorkspacePrompt,
} from '../src/design-system-auto-prompt';

describe('isDesignSystemWorkspacePrompt', () => {
  it('detects the sentinel prefix at the very start of the content', () => {
    expect(isDesignSystemWorkspacePrompt(`${DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX} Build a teal palette.`)).toBe(true);
  });

  it('still detects the prefix when the content has leading whitespace or newlines', () => {
    expect(isDesignSystemWorkspacePrompt(`\n  ${DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX} extra detail`)).toBe(true);
  });

  it('rejects content that mentions the sentinel mid-string', () => {
    expect(isDesignSystemWorkspacePrompt(`Hello! ${DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX}`)).toBe(false);
  });

  it('recognizes the original prefix in a saved project while using openhouse for new turns', () => {
    expect(DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX).toContain('openhouse');
    expect(isDesignSystemWorkspacePrompt('Create this project as a complete OpenDesign design system workspace.')).toBe(true);
  });

  it('rejects empty and unrelated prompts', () => {
    expect(isDesignSystemWorkspacePrompt('')).toBe(false);
    expect(isDesignSystemWorkspacePrompt('Design me a logo.')).toBe(false);
  });
});
