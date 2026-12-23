// Plugins-home preview classifier — pure derivation contract.
//
// The home gallery picks a hero surface (image / video / iframe /
// design-system patch / text fallback) per plugin from `od.preview`,
// `od.useCase.exampleOutputs[]`, and the design-system tag/mode
// signal. This suite locks the discriminator + payload so a future
// manifest tweak can not silently reroute a tile to the wrong
// surface.

import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import type { InstalledPluginRecord } from '@open-design/contracts';
import bundledPosterHashes from '../../src/components/plugins-home/bundledPosterHashes.json';
import localGallery from '../../src/components/plugins-home/localGallery.json';
import { workspaceContextFixture } from '../helpers/workspace-context';
import { inferPluginPreview } from '../../src/components/plugins-home/preview';

interface MakeArgs {
  id: string;
  title?: string;
  tags?: string[];
  mode?: string;
  designSystemRef?: string;
  preview?: Record<string, unknown>;
  bakedPreview?: Record<string, unknown>;
  exampleOutputs?: Array<{ path: string; title?: string }>;
}

function make(args: MakeArgs): InstalledPluginRecord {
  return {
    id: args.id,
    title: args.title ?? args.id,
    version: '0.1.0',
    sourceKind: 'bundled',
    source: '/tmp',
    trust: 'bundled',
    capabilitiesGranted: [],
    manifest: {
      name: args.id,
      version: '0.1.0',
      title: args.title ?? args.id,
      ...(args.tags ? { tags: args.tags } : {}),
      od: {
        kind: 'scenario',
        ...(args.mode ? { mode: args.mode } : {}),
        ...(args.designSystemRef
          ? { context: { designSystem: { ref: args.designSystemRef } } }
          : {}),
        ...(args.preview ? { preview: args.preview } : {}),
        ...(args.bakedPreview ? { bakedPreview: args.bakedPreview } : {}),
        ...(args.exampleOutputs
          ? { useCase: { exampleOutputs: args.exampleOutputs } }
          : {}),
      },
    },
    fsPath: '/tmp',
    installedAt: 0,
    updatedAt: 0,
  };
}

describe('inferPluginPreview', () => {
  it.each(Object.entries(bundledPosterHashes))(
    'uses the bundled JPEG only for the matching %s bake and gallery',
    (id, hash) => {
      const dir = new URL(`../../../../plugins/_official/examples/${id.slice('example-'.length)}/`, import.meta.url);
      const manifest = JSON.parse(readFileSync(new URL('open-design.json', dir), 'utf8'));
      const bakes = new URL('../../../../data/plugin-previews/manifest.json', import.meta.url);
      const bake = JSON.parse(readFileSync(bakes, 'utf8')).previews[id];
      expect(manifest.name).toBe(id);
      expect(bake.hash).toBe(hash);
      const bytes = readFileSync(new URL('preview.jpg', dir));
      expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
      const origin = 'https://repo-assets.open-design.ai/plugin-previews/';
      const bakedPreview = { poster: origin + bake.poster, video: origin + bake.video, holdMs: 1000 };
      expect(readFileSync(new URL('PREVIEW-NOTICE.md', dir), 'utf8')).toContain(bakedPreview.poster);
      const preview = manifest.od.preview;
      const record = make({ id, preview, bakedPreview });
      const workspaceContext = workspaceContextFixture({ workspaceId: 'w', workspaceMemberId: 'm' });
      const gallery = { preferBaked: true, workspaceContext };
      expect(inferPluginPreview(record, gallery)).toMatchObject({
        mediaType: 'video', videoUrl: bakedPreview.video, loopHoldMs: 1000,
        poster: `/api/plugins/${id}/asset/preview.jpg?workspaceId=w&workspaceMemberId=m`,
      });
      expect(inferPluginPreview(record)).toMatchObject({ kind: 'html', src: `/api/plugins/${id}/preview` });
      expect(inferPluginPreview({ ...record, sourceKind: 'local' }, gallery))
        .toMatchObject({ poster: bakedPreview.poster });
      expect(inferPluginPreview(make({ id, preview }), gallery)).toMatchObject({ kind: 'html' });
      for (const custom of [
        { ...bakedPreview, poster: bakedPreview.poster.replace(hash, 'updated') },
        { ...bakedPreview, video: '/own.mp4' },
        { ...bakedPreview, poster: '/own.jpg' },
      ]) {
        expect(inferPluginPreview(make({ id, preview, bakedPreview: custom }), gallery))
          .toMatchObject({ poster: custom.poster, videoUrl: custom.video });
      }
    },
  );

  it.each(['digital-eguide', 'email-marketing', 'social-carousel'])(
    'uses the %s screenshot without dropping the original gallery video or a custom bake',
    slug => {
      const dir = new URL(`../../../../plugins/_official/examples/${slug}/`, import.meta.url);
      const { name: id, od: { preview } } = JSON.parse(readFileSync(new URL('open-design.json', dir), 'utf8'));
      expect(preview).toEqual({ type: 'html', entry: './example.html' });
      expect(statSync(new URL('preview.png', dir)).size).toBeGreaterThan(0);
      const base = `https://repo-assets.open-design.ai/plugin-previews/${id}/original/`;
      const bakedPreview = { poster: base + 'poster.jpg', video: base + 'preview.mp4', holdMs: 1250 };
      const gallery = { preferBaked: true };
      const poster = `/api/plugins/${id}/asset/preview.png`;
      const record = make({ id, preview, bakedPreview });
      expect(inferPluginPreview(record, gallery)).toMatchObject({
        mediaType: 'video', poster, videoUrl: bakedPreview.video, loopHoldMs: 1250,
      });
      expect(inferPluginPreview(record)).toMatchObject({ kind: 'html', src: `/api/plugins/${id}/preview` });
      expect(inferPluginPreview(make({ id, preview }), gallery)).toMatchObject({
        mediaType: 'image', poster, videoUrl: null,
      });
      const custom = { poster: '/custom.jpg', video: '/custom.mp4' };
      expect(inferPluginPreview(make({ id, preview, bakedPreview: custom }), gallery))
        .toMatchObject({ poster: custom.poster, videoUrl: custom.video });
    },
  );

  it.each(['frame-glitch-title', 'frame-light-leak-cinema'])(
    'uses the bundled %s poster and clip within its workspace, while keeping HTML details',
    slug => {
      const dir = new URL(`../../../../plugins/_official/examples/${slug}/`, import.meta.url);
      const { name: id, od: { preview } } = JSON.parse(readFileSync(new URL('open-design.json', dir), 'utf8'));
      expect(preview).toEqual({ type: 'html', entry: './example.html' });
      for (const file of ['preview.png', 'preview.mp4']) {
        expect(statSync(new URL(file, dir)).size).toBeGreaterThan(0);
      }
      const base = `https://repo-assets.open-design.ai/plugin-previews/${id}/original/`;
      const bakedPreview = { poster: base + 'poster.jpg', video: base + 'preview.mp4', holdMs: 1250 };
      const record = make({ id, preview, bakedPreview });
      const workspaceContext = workspaceContextFixture({ workspaceId: 'w', workspaceMemberId: 'm' });
      const scope = '?workspaceId=w&workspaceMemberId=m';
      const local = `/api/plugins/${id}/asset/`;
      const gallery = { preferBaked: true, workspaceContext };
      expect(inferPluginPreview(record, gallery)).toMatchObject({
        kind: 'media', mediaType: 'video', imageOnly: false, loopHoldMs: 1250,
        poster: local + 'preview.png' + scope, videoUrl: local + 'preview.mp4' + scope,
      });
      expect(inferPluginPreview(make({ id, preview }), { preferBaked: true })).toMatchObject({
        poster: local + 'preview.png', videoUrl: local + 'preview.mp4', loopHoldMs: null,
      });
      expect(inferPluginPreview(record, { workspaceContext })).toMatchObject({
        kind: 'html', src: `/api/plugins/${id}/preview` + scope,
      });
      expect(inferPluginPreview({ ...record, sourceKind: 'local' }, gallery))
        .toMatchObject({ videoUrl: bakedPreview.video });
      for (const video of ['/custom.mp4', base.replace(id, 'another-record') + 'preview.mp4']) {
        expect(inferPluginPreview(make({ id, preview, bakedPreview: { ...bakedPreview, video } }), gallery))
          .toMatchObject({ videoUrl: video, poster: bakedPreview.poster });
      }
      expect(inferPluginPreview(make({ id, preview: { ...preview, galleryPosterOnly: true }, bakedPreview }), gallery))
        .toMatchObject({ kind: 'html' });
      expect(inferPluginPreview(make({ id, preview: { ...preview, video: './../other.mp4' }, bakedPreview }), gallery))
        .toMatchObject({ videoUrl: bakedPreview.video });
    },
  );

  it('uses matching local gallery files without replacing the live HTML details', () => {
    for (const [id, holdMs] of Object.entries(localGallery)) {
      const path = `../../../../plugins/_official/examples/${id.replace(/^example-/, '')}/open-design.json`;
      const manifest = JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
      expect(manifest.name).toBe(id);
      const base = `/community-templates/gallery/${id}`;
      const record = make({
        id, preview: manifest.od.preview,
        bakedPreview: {
          poster: 'https://repo-assets.open-design.ai/plugin-previews/old.jpg',
          video: 'https://repo-assets.open-design.ai/plugin-previews/old.mp4',
        },
      });
      const gallery = inferPluginPreview(record, { preferBaked: true });
      expect(gallery).toMatchObject({
        kind: 'media', poster: base + '.webp',
        videoUrl: holdMs ? base + '.mp4' : null, loopHoldMs: holdMs,
      });
      for (const ext of holdMs ? ['webp', 'mp4'] : ['webp']) {
        expect(statSync(new URL(`../../public${base}.${ext}`, import.meta.url)).size).toBeGreaterThan(0);
      }
      expect(inferPluginPreview(record)).toMatchObject({
        kind: 'html', src: `/api/plugins/${id}/preview`,
      });
    }
  });

  it('preserves custom recordings and does not override installed copies of bundled examples', () => {
    const record = make({
      id: 'example-critique',
      preview: { type: 'html', entry: './example.html' },
      bakedPreview: { poster: '/api/custom/cover.jpg', video: '/api/custom/video.mp4' },
    });
    expect(inferPluginPreview(record, { preferBaked: true })).toMatchObject({
      videoUrl: '/api/custom/video.mp4',
    });
    const local = make({ id: record.id, preview: { type: 'html', entry: './example.html' } });
    expect(inferPluginPreview({ ...local, sourceKind: 'local' }, { preferBaked: true }).kind).toBe('html');
  });

  it.each([
    ['image-templates/illustration-crayon-kid-drawing-rework', 'preview.jpg', null],
    ['video-templates/frame-build-minimal', 'preview.png', 'preview.mp4'],
    ['examples/motion-visual-lesson', 'assets/cover.jpg', null],
    ['examples/motion-showreel', 'assets/cover.jpg', null],
  ] as const)('keeps the local %s preview in both personal and team galleries', (path, poster, video) => {
    const root = new URL(`../../../../plugins/_official/${path}/`, import.meta.url);
    const manifest = JSON.parse(readFileSync(new URL('open-design.json', root), 'utf8'));
    const record = make({
      id: manifest.name, preview: manifest.od.preview,
      bakedPreview: { poster: '/stale/cover.jpg', video: '/stale/clip.mp4' },
    });
    const base = `/api/plugins/${record.id}/asset/`;
    const workspaceContext = workspaceContextFixture({ workspaceId: 'w', workspaceMemberId: 'm' });
    const scope = '?workspaceId=w&workspaceMemberId=m';
    for (const file of [poster, video]) {
      if (file) expect(readFileSync(new URL(file, root)).length).toBeGreaterThan(0);
    }
    expect(inferPluginPreview(record, { preferBaked: true, workspaceContext })).toMatchObject({
      kind: 'media', poster: base + poster + scope, videoUrl: video ? base + video + scope : null,
    });
    expect(inferPluginPreview(record)).toMatchObject(manifest.od.preview.type === 'html'
      ? { kind: 'html', src: `/api/plugins/${record.id}/preview` }
      : { kind: 'media', poster: base + poster, videoUrl: video ? base + video : null });
  });

  it('does not resolve relative preview paths outside a plugin', () => {
    const record = make({
      id: 'local', preview: { type: 'video', poster: './../cover.jpg', video: './a/../../clip.mp4' },
    });
    expect(inferPluginPreview(record)).toMatchObject({ poster: null, videoUrl: null });
  });

  it('shows the bundled depth gallery cover before CDN previews exist, keeping details live', () => {
    const manifest = JSON.parse(readFileSync(new URL(
      '../../../../plugins/_official/examples/webgl-depth-gallery/open-design.json', import.meta.url,
    ), 'utf8'));
    const record = make({
      id: manifest.name, preview: manifest.od.preview,
    });
    expect(inferPluginPreview(record, { preferBaked: true })).toMatchObject({
      kind: 'media', mediaType: 'image', imageOnly: true,
      poster: '/api/plugins/example-webgl-depth-gallery/asset/example.webp', videoUrl: null,
    });
    expect(inferPluginPreview(record)).toMatchObject({
      kind: 'html', src: '/api/plugins/example-webgl-depth-gallery/preview',
    });
  });

  it('keeps the homepage gallery on its rendered cover even with a stale loading-screen bake', () => {
    const manifest = JSON.parse(readFileSync(new URL(
      '../../../../plugins/_official/examples/open-design-homepage/open-design.json', import.meta.url,
    ), 'utf8'));
    const record = make({
      id: manifest.name,
      preview: manifest.od.preview,
      bakedPreview: { poster: '/stale/loading.jpg', video: '/stale/loading.mp4', holdMs: 2500 },
    });
    expect(inferPluginPreview(record, { preferBaked: true })).toMatchObject({
      kind: 'media', mediaType: 'image', imageOnly: true,
      poster: '/api/plugins/example-open-design-homepage/asset/example.webp', videoUrl: null,
    });
    expect(inferPluginPreview(record)).toMatchObject({
      kind: 'html', src: '/api/plugins/example-open-design-homepage/preview',
    });
  });

  it('classifies image-template plugins as media/image', () => {
    const out = inferPluginPreview(
      make({
        id: 'img',
        preview: { type: 'image', poster: 'https://cdn/example.jpg' },
      }),
    );
    expect(out.kind).toBe('media');
    if (out.kind !== 'media') return;
    expect(out.mediaType).toBe('image');
    expect(out.poster).toBe('https://cdn/example.jpg');
    expect(out.imageOnly).toBe(true);
  });

  it('classifies video-template plugins as media/video with playable url', () => {
    const out = inferPluginPreview(
      make({
        id: 'vid',
        preview: {
          type: 'video',
          poster: 'https://cdn/poster.jpg',
          video: 'https://cdn/clip.mp4',
        },
      }),
    );
    expect(out.kind).toBe('media');
    if (out.kind !== 'media') return;
    expect(out.mediaType).toBe('video');
    expect(out.videoUrl).toBe('https://cdn/clip.mp4');
    expect(out.poster).toBe('https://cdn/poster.jpg');
    expect(out.imageOnly).toBe(false);
  });

  it('classifies audio plugins as media/audio with a playable audio url', () => {
    const out = inferPluginPreview(
      make({
        id: 'aud',
        preview: { type: 'audio', audio: 'https://cdn/jingle.mp3' },
      }),
    );
    expect(out.kind).toBe('media');
    if (out.kind !== 'media') return;
    expect(out.mediaType).toBe('audio');
    expect(out.audioUrl).toBe('https://cdn/jingle.mp3');
    expect(out.videoUrl).toBeNull();
  });

  it('classifies html-preview plugins as iframe-backed html surface', () => {
    const out = inferPluginPreview(
      make({
        id: 'ex',
        preview: { type: 'html', entry: './example.html' },
      }),
    );
    expect(out.kind).toBe('html');
    if (out.kind !== 'html') return;
    expect(out.src).toBe('/api/plugins/ex/preview');
    expect(out.label).toBe('example.html');
  });

  it('uses a bundled HTML poster on cards before CDN previews exist, keeping details live', () => {
    const record = make({
      id: 'new-motion',
      preview: { type: 'html', entry: './example.html', poster: './assets/cover.jpg' },
    });
    expect(inferPluginPreview(record).kind).toBe('html');
    expect(inferPluginPreview(record, { preferBaked: true })).toMatchObject({
      kind: 'media', mediaType: 'image', imageOnly: true,
      poster: '/api/plugins/new-motion/asset/assets/cover.jpg', videoUrl: null,
    });
  });

  it('uses baked previews only when the gallery explicitly opts in', () => {
    const record = make({
      id: 'baked-html',
      preview: { type: 'html', entry: './index.html', poster: './assets/cover.jpg' },
      bakedPreview: {
        poster: '/api/plugin-previews/baked-html/hash/poster.jpg',
        video: '/api/plugin-previews/baked-html/hash/preview.mp4',
        holdMs: 2500,
      },
    });

    const detail = inferPluginPreview(record);
    expect(detail.kind).toBe('html');
    if (detail.kind !== 'html') return;
    expect(detail.src).toBe('/api/plugins/baked-html/preview');

    const gallery = inferPluginPreview(record, { preferBaked: true });
    expect(gallery.kind).toBe('media');
    if (gallery.kind !== 'media') return;
    expect(gallery.mediaType).toBe('video');
    expect(gallery.poster).toBe('/api/plugin-previews/baked-html/hash/poster.jpg');
    expect(gallery.videoUrl).toBe('/api/plugin-previews/baked-html/hash/preview.mp4');
    expect(gallery.loopHoldMs).toBe(2500);
  });

  it('uses baked previews for commercial slide templates when available', () => {
    const record = make({
      id: 'commercial-deck',
      tags: ['commercial-slide-agent'],
      preview: { type: 'html', entry: './example.html' },
      bakedPreview: {
        poster: '/api/plugin-previews/commercial-deck/current/poster.jpg',
        video: '/api/plugin-previews/commercial-deck/current/preview.mp4',
        holdMs: 2500,
      },
    });

    const gallery = inferPluginPreview(record, { preferBaked: true });
    expect(gallery.kind).toBe('media');
    if (gallery.kind !== 'media') return;
    expect(gallery.mediaType).toBe('video');
    expect(gallery.poster).toBe('/api/plugin-previews/commercial-deck/current/poster.jpg');
    expect(gallery.videoUrl).toBe('/api/plugin-previews/commercial-deck/current/preview.mp4');
    expect(gallery.loopHoldMs).toBe(2500);
  });

  it('falls back to live HTML for commercial slide templates without a baked preview', () => {
    const record = make({
      id: 'commercial-deck',
      tags: ['commercial-slide-agent'],
      preview: { type: 'html', entry: './example.html' },
    });

    const gallery = inferPluginPreview(record, { preferBaked: true });
    expect(gallery.kind).toBe('html');
    if (gallery.kind !== 'html') return;
    expect(gallery.src).toBe('/api/plugins/commercial-deck/preview');
    expect(gallery.label).toBe('example.html');
  });

  it('falls back to the first exampleOutputs entry when no preview block is set', () => {
    const out = inferPluginPreview(
      make({
        id: 'wbr',
        exampleOutputs: [{ path: './examples/weekly/index.html', title: 'Weekly' }],
      }),
    );
    expect(out.kind).toBe('html');
    if (out.kind !== 'html') return;
    expect(out.src).toBe('/api/plugins/wbr/example/index');
    expect(out.label).toBe('Weekly');
  });

  it('renders design-system plugins (mode signal) as showcase-backed design surfaces', () => {
    const a = inferPluginPreview(
      make({
        id: 'ds-a',
        mode: 'design-system',
        title: 'Airbnb',
        designSystemRef: 'airbnb',
      }),
    );
    const b = inferPluginPreview(
      make({
        id: 'ds-a',
        mode: 'design-system',
        title: 'Airbnb',
        designSystemRef: 'airbnb',
      }),
    );
    expect(a.kind).toBe('design');
    if (a.kind !== 'design' || b.kind !== 'design') return;
    expect(a.brand).toBe('Airbnb');
    expect(a.designSystemId).toBe('airbnb');
    expect(a.swatches).toHaveLength(3);
    expect(a.swatches).toEqual(b.swatches);
  });

  it('treats the design-system tag as a fallback signal when mode is missing', () => {
    const out = inferPluginPreview(make({ id: 'ds-tag', tags: ['design-system'] }));
    expect(out.kind).toBe('design');
    if (out.kind !== 'design') return;
    expect(out.designSystemId).toBeNull();
  });

  it('returns text fallback for plain scenario plugins without preview material', () => {
    const out = inferPluginPreview(make({ id: 'scn', mode: 'prototype' }));
    expect(out.kind).toBe('text');
  });
});
