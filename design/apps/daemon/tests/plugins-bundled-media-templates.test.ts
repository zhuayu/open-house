import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findMediaModel, modelsForSurface } from '../src/media/models.js';
import { applyPlugin } from '../src/plugins/apply.js';
import { resolvePluginFolder } from '../src/plugins/registry.js';
import { resolveCapabilitiesGranted, validateCapabilityList } from '../src/plugins/trust.js';
import { flattenValidationDiagnostics, validatePluginFolder } from '../src/plugins/validate.js';

const plugins = path.resolve(import.meta.dirname, '../../../plugins');

describe('bundled media templates', () => {
  it.each(['image', 'video'] as const)('validates and applies every %s template with its published defaults', async (surface) => {
    const root = path.join(plugins, '_official', surface + '-templates');
    const marketplace = JSON.parse(await readFile(
      path.join(plugins, 'registry/official/open-design-marketplace.json'), 'utf8',
    )) as { plugins: { name: string; capabilitiesSummary: string[] }[] };
    const folders = (await readdir(root, { withFileTypes: true })).filter(entry => entry.isDirectory());
    expect(folders.length).toBeGreaterThan(0);
    for (const { name } of folders) {
      const folder = path.join(root, name);
      const check = await validatePluginFolder({ folder, checkLocalFiles: true });
      expect(flattenValidationDiagnostics(check), name).toEqual([]);
      const probe = await resolvePluginFolder({ folder, folderId: name, sourceKind: 'bundled', trust: 'bundled' });
      if (!probe.ok) throw new Error(name + ' ' + probe.errors.join(', '));
      const { manifest } = probe.record;
      const declared = manifest.od?.capabilities;
      expect(validateCapabilityList(declared).rejected, name).toEqual([]);
      expect(resolveCapabilitiesGranted({ manifest, trust: 'restricted' }), name).toEqual(['prompt:inject']);
      const summary = marketplace.plugins.find(entry => entry.name === 'open-design/' + manifest.name);
      expect(summary?.capabilitiesSummary, name).toEqual(declared);
      const { result } = applyPlugin({
        plugin: probe.record,
        inputs: {},
        registry: { skills: [], designSystems: [], craft: [], atoms: [] },
      });
      const atoms = result.pipeline?.stages.flatMap(stage => stage.atoms) ?? [];
      expect(atoms, name).toContain('media-' + surface);
      expect(declared, name).toEqual(atoms.includes('file-write') ? ['prompt:inject', 'fs:write'] : ['prompt:inject']);
      expect(result.query?.trim().length, name).toBeGreaterThan(0);
      for (const field of result.inputs) {
        if (field.type !== 'select' || field.default == null) continue;
        expect(field.options, name).toContain(field.default);
        expect(result.appliedPlugin.inputs[field.name], name).toEqual(field.default);
        if (field.name === 'model') {
          const model = findMediaModel(String(field.default));
          expect(modelsForSurface(surface).map(m => m.id), name).toContain(model?.id);
        }
      }
    }
  });
});
