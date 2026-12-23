// Host contract of the browser-only bundle built from src/web/kernel.ts.
export interface WorkbenchHooks {
  onActive?: (name: string) => void;
  mount: (container: HTMLElement) => () => void;
  installChatScrollTakeover: () => () => void;
  installChatScrollExperiments: () => () => void;
}

export function bootWorkbench(
  container: HTMLElement,
  hooks: WorkbenchHooks,
  signal: AbortSignal,
): Promise<() => Promise<void>>;
