import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { PluginManifest } from '@open-design/contracts';
import { normalizeStrategyAssetPath, parseFrontmatter, resolveContext, type RegistryView } from '@open-design/plugin-runtime';
import { loadCraftSections } from '../craft.js';
import { resolveDaemonResourceRoot, resolveProcessResourcesPath } from '../daemon-paths.js';
import { resolveProjectRootFromNestedModule } from '../project-root.js';
import type { Diagnostic } from './doctor.js';

// Match plugin pack's no-symlink policy, including intermediate directories.
async function pluginFile(root: string, raw: string): Promise<string> {
  const relative = normalizeStrategyAssetPath(raw).slice(2);
  const target = path.join(root, relative);
  if (raw.endsWith('/') || raw.endsWith('/.')) throw new Error('expected a file');
  let file = root;
  for (const part of relative.split('/')) {
    file = path.join(file, part);
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) throw new Error('symbolic link');
    if (file === target && !stat.isFile()) throw new Error('not a regular file');
  }
  if (await realpath(file) !== file) throw new Error('non-canonical path');
  return file;
}

// resolvePluginFolder reads these optional adapters before it returns the
// manifest. Check their paths before allowing that first read.
export async function checkCliEntrypoints(folder: string): Promise<string[]> {
  const errors: string[] = [];
  const root = await realpath(folder).catch(() => null);
  if (!root) return ['Plugin folder not found or unreadable.'];
  for (const name of ['open-design.json', 'SKILL.md', '.claude-plugin/plugin.json']) {
    try {
      await pluginFile(root, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        errors.push(`Expected a regular plugin file without symbolic links: ${name}`);
      }
    }
  }
  return errors;
}

async function checkSkill(root: string, name: string): Promise<void> {
  const file = await pluginFile(root, name);
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
    const { body } = parseFrontmatter(await handle.readFile('utf8'));
    if (!body.trim()) throw new Error('empty skill');
  } finally {
    await handle.close();
  }
}

async function bundledCraft(slugs: string[]): Promise<RegistryView['craft']> {
  if (!slugs.length) return [];
  const projectRoot = resolveProjectRootFromNestedModule(import.meta.dirname);
  const resourceRoot = resolveDaemonResourceRoot({
    safeBases: [projectRoot, resolveProcessResourcesPath(), process.env.OD_INSTALLATION_DIR],
  });
  const { sections } = await loadCraftSections(path.join(resourceRoot ?? projectRoot, 'craft'), slugs);
  return sections.map((id) => ({ id }));
}

// Validate files separately from registry IDs. A file path must never
// satisfy a global ref with the same spelling, or affect the plugin digest.
export async function checkCliContext(
  folder: string,
  manifest: PluginManifest,
  registry: RegistryView | undefined,
): Promise<Diagnostic[]> {
  const issues: Diagnostic[] = [];
  const context = manifest.od?.context;
  const local = new Set((manifest.compat?.agentSkills ?? []).map((s) => s.path.trim()));
  const globals = [];
  for (const skill of context?.skills ?? []) {
    const name = skill.path?.trim() ?? '';
    // As in apply.ts, a ref or bare legacy ID uses the global registry.
    // Reject Windows paths locally even when running on a POSIX host.
    const bareId = name && !/[\\/]/.test(name) && !/^[a-z]:/i.test(name);
    if (skill.ref?.trim() || bareId) globals.push(skill);
    else local.add(name);
  }
  const root = await realpath(folder);
  for (const name of local) {
    try {
      await checkSkill(root, name);
    } catch {
      issues.push({
        severity: 'error',
        code: 'context.invalid-local-skill',
        message: `Expected a readable, nonempty skill inside the plugin without symbolic links: '${name}'`,
      });
    }
  }

  const craft = context?.craft ?? [];
  const checked = resolveContext({
    ...manifest,
    od: { ...manifest.od, context: registry ? { ...context, skills: globals } : { craft } },
  }, {
    registry: registry ?? { skills: [], designSystems: [], atoms: [], craft: await bundledCraft(craft) },
    warnOnMissing: true,
  });
  for (const message of checked.warnings) {
    issues.push({ severity: 'warning', code: 'context.unresolved', message });
  }
  return issues;
}
