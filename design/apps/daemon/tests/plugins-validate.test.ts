// Phase 4 / spec §11.5 / plan §3.W1 — validatePluginFolder.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { loadCraftSections } from '../src/craft.js';
import {
  flattenValidationDiagnostics,
  validatePluginFolder,
} from '../src/plugins/validate.js';

let folder: string;

beforeEach(async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'od-validate-'));
  folder = path.join(tmp, 'my-plugin');
  await mkdir(folder, { recursive: true });
});

afterEach(async () => {
  await rm(path.dirname(folder), { recursive: true, force: true });
});

async function writeManifest(body: Record<string, unknown>) {
  await writeFile(path.join(folder, 'open-design.json'), JSON.stringify(body, null, 2));
}

async function writeSkill(body: string) {
  await writeFile(path.join(folder, 'SKILL.md'), body);
}

describe('plugin validate CLI', () => {
  const registry = { skills: [], designSystems: [], atoms: [], craft: [] };
  const design = path.resolve(import.meta.dirname, '../../..');
  const example = path.join(design, 'plugins/_official/examples/open-design-homepage');

  async function validateSkill(file: string) {
    await writeManifest({
      name: 'my-plugin', version: '1.0.0',
      od: { context: { skills: [{ path: file }] } },
    });
    return validatePluginFolder({ folder, checkLocalFiles: true, registry });
  }

  async function cli(target: string, ...flags: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [
      '--import', 'tsx', path.resolve(import.meta.dirname, '../src/cli.ts'),
      'plugin', 'validate', target, '--json', ...flags,
    ], {
      cwd: design,
      env: { PATH: process.env.PATH, HOME: path.dirname(folder), OD_DATA_DIR: path.dirname(folder) },
    });
    return JSON.parse(stdout);
  }

  it('checks nested skills as files and keeps global skill and design system diagnostics', async () => {
    await mkdir(path.join(folder, 'guide'));
    await writeFile(path.join(folder, 'guide/SKILL.md'), '# Instructions');
    await writeManifest({
      name: 'my-plugin', version: '1.0.0',
      od: { context: {
        skills: [{ path: 'guide/SKILL.md' }, { ref: 'guide/SKILL.md' }, { path: 'uninstalled' }],
        designSystem: { ref: 'missing' },
      } },
    });
    const result = await validatePluginFolder({ folder, registry, checkLocalFiles: true });
    expect(result.ok).toBe(true);
    expect(flattenValidationDiagnostics(result).map((d) => d.message)).toEqual([
      "Unknown skill ref: 'guide/SKILL.md'", "Unknown skill ref: 'uninstalled'", "Unknown design-system ref: 'missing'",
    ]);
  });

  it.each(['./missing.md', '../outside.md', './guide/../SKILL.md', './SKILL.md/', '/absolute.md', 'C:\\outside.md', '..\\outside.md', ''])(
    'rejects missing or unsafe paths (%s)', async (file) => {
      await writeSkill('# Good');
      await writeFile(path.join(folder, '../outside.md'), '# Outside');
      const result = await validateSkill(file);
      expect(result.ok).toBe(false);
      expect(flattenValidationDiagnostics(result)).toContainEqual(expect.objectContaining({ code: 'context.invalid-local-skill' }));
    },
  );

  it.each(['', '   \n', '---\nname: my-plugin\n---\n'])('requires a nonempty skill body (%j)', async (source) => {
    await writeSkill(source);
    expect((await validateSkill('./SKILL.md')).ok).toBe(false);
  });

  it('rejects a linked root skill before reading the adapter', async () => {
    const outside = path.join(folder, '../outside.md');
    await writeFile(outside, '# Outside');
    await symlink(outside, path.join(folder, 'SKILL.md'));
    const result = await validateSkill('./SKILL.md');
    expect(result.ok).toBe(false);
    expect(result.resolveErrors[0]).toContain('SKILL.md');
    await expect(cli(folder, '--no-daemon')).rejects.toMatchObject({
      code: 4, stdout: expect.stringContaining('manifest.resolve'),
    });
  });

  it('rejects a symlinked parent directory and a directory in place of a skill', async () => {
    await writeFile(path.join(folder, '../outside.md'), '# Outside');
    await symlink(path.dirname(folder), path.join(folder, 'link'), 'dir');
    expect((await validateSkill('./link/outside.md')).ok).toBe(false);
    await mkdir(path.join(folder, 'nested'));
    expect((await validateSkill('./nested')).ok).toBe(false);
  });

  it('loads the bundled guidance offline and still reports unknown craft', async () => {
    const slugs = ['pixel-discipline', 'typographic-rhythm'];
    const loaded = await loadCraftSections(path.join(design, 'craft'), slugs);
    expect(loaded.sections).toEqual(slugs);
    expect(loaded.body).toContain('pixel ratio');
    expect(loaded.body).toContain('line height');
    expect(await cli(example, '--no-daemon')).toMatchObject({ ok: true, diagnostics: [] });
    await writeManifest({ name: 'my-plugin', version: '1.0.0', od: { context: { craft: [...slugs, 'missing'] } } });
    expect((await cli(folder, '--no-daemon')).diagnostics).toEqual([
      { code: 'context.unresolved', severity: 'warning', message: "Unknown craft slug: 'missing'" },
    ]);
  });

  it('honors the live craft catalog, including missing and empty sections', async () => {
    const craft = [
      { id: 'pixel-discipline', label: 'Pixels', bytes: 100 },
      { id: 'typographic-rhythm', label: 'Rhythm', bytes: 100 },
    ];
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.url === '/api/craft' ? { craft } : { skills: [], designSystems: [], atoms: [] }));
    });
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected loopback address');
      const url = `http://127.0.0.1:${address.port}`;
      expect(await cli(example, '--daemon-url', url)).toMatchObject({ ok: true, diagnostics: [] });
      craft.pop();
      craft[0]!.bytes = 0;
      expect((await cli(example, '--daemon-url', url)).diagnostics).toEqual([
        { code: 'context.unresolved', severity: 'warning', message: "Unknown craft slug: 'pixel-discipline'" },
        { code: 'context.unresolved', severity: 'warning', message: "Unknown craft slug: 'typographic-rhythm'" },
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('validatePluginFolder', () => {
  it('passes a clean manifest + SKILL.md with no registry refs', async () => {
    await writeManifest({
      name: 'my-plugin',
      version: '0.1.0',
      title: 'Test plugin',
      od: { taskKind: 'new-generation' },
    });
    await writeSkill('---\nname: my-plugin\n---\n# Test plugin\n');
    const result = await validatePluginFolder({ folder });
    expect(result.ok).toBe(true);
    const diagnostics = flattenValidationDiagnostics(result);
    expect(diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('flags an empty folder with a resolve-time error', async () => {
    const result = await validatePluginFolder({ folder });
    expect(result.ok).toBe(false);
    expect(result.resolveErrors.length).toBeGreaterThan(0);
  });

  it('rejects malformed open-design.json with a parse error', async () => {
    await writeFile(path.join(folder, 'open-design.json'), '{ this is not json');
    const result = await validatePluginFolder({ folder });
    expect(result.ok).toBe(false);
    expect(result.resolveErrors.some((e) => e.includes('open-design.json'))).toBe(true);
  });

  it('flags an unknown atom id in od.pipeline', async () => {
    await writeManifest({
      name: 'pipe',
      version: '0.1.0',
      od: {
        taskKind: 'new-generation',
        pipeline: { stages: [{ id: 'one', atoms: ['no-such-atom'] }] },
      },
    });
    const result = await validatePluginFolder({ folder });
    const diagnostics = flattenValidationDiagnostics(result);
    expect(diagnostics.some((d) => d.severity === 'error' && d.code.includes('atom'))).toBe(true);
  });

  it('flags an unparseable until expression as an error', async () => {
    await writeManifest({
      name: 'pipe',
      version: '0.1.0',
      od: {
        taskKind: 'new-generation',
        pipeline: {
          stages: [
            {
              id: 'critique',
              atoms: ['critique-theater'],
              repeat: true,
              until: 'this is not a valid until expression',
            },
          ],
        },
      },
    });
    const result = await validatePluginFolder({ folder });
    const diagnostics = flattenValidationDiagnostics(result);
    expect(diagnostics.some((d) => d.severity === 'error' && d.code.includes('until'))).toBe(true);
  });

  it.each([
    ['a trailing ||', 'iterations >= 3 ||'],
    ['a leading &&', '&& iterations >= 3'],
    ['a repeated &&', 'iterations >= 3 && && preview.ok == true'],
  ])('flags %s until operand as pipeline.until-invalid', async (_label, until) => {
    await writeManifest({
      name: 'pipe',
      version: '0.1.0',
      od: {
        taskKind: 'new-generation',
        pipeline: {
          stages: [{ id: 'critique', atoms: ['critique-theater'], repeat: true, until }],
        },
      },
    });
    const result = await validatePluginFolder({ folder });
    const diagnostics = flattenValidationDiagnostics(result);
    expect(diagnostics.some((d) => d.code === 'pipeline.until-invalid')).toBe(true);
  });

  it('emits warnings (not errors) for unresolved skill refs when no registry is supplied', async () => {
    await writeManifest({
      name: 'with-skill',
      version: '0.1.0',
      od: {
        taskKind: 'new-generation',
        context: { skills: [{ ref: 'missing-skill' }] },
      },
    });
    const result = await validatePluginFolder({ folder });
    // Without a registry, ref-resolution warnings stay informational.
    expect(result.ok).toBe(true);
  });

  it('promotes a missing skill ref to a warning when an empty registry is supplied', async () => {
    await writeManifest({
      name: 'with-skill',
      version: '0.1.0',
      od: {
        taskKind: 'new-generation',
        context: { skills: [{ ref: 'missing-skill' }] },
      },
    });
    const result = await validatePluginFolder({
      folder,
      registry: { skills: [], designSystems: [], craft: [], atoms: [] },
    });
    const diagnostics = flattenValidationDiagnostics(result);
    expect(diagnostics.some((d) => d.message.includes('missing-skill') || d.message.includes('skill'))).toBe(true);
  });

  it('flattenValidationDiagnostics merges resolve + doctor diagnostics in order', async () => {
    await writeFile(path.join(folder, 'open-design.json'), '{ broken');
    const result = await validatePluginFolder({ folder });
    const flat = flattenValidationDiagnostics(result);
    // Resolve errors come first.
    expect(flat[0]?.severity).toBe('error');
    expect(flat[0]?.code).toBe('manifest.resolve');
  });
});
