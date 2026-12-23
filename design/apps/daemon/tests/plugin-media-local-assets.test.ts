import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { request, type IncomingHttpHeaders, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerPluginAssetRoutes } from '../src/routes/plugins/assets.js';

// One solid blue 16 x 16 H.264 frame generated with the ffmpeg color source.
// Keep a complete, playable file so these tests work without any video tools.
const movie = Buffer.from(
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAALwbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAA' +
  'AAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAA' +
  'Aj90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAA' +
  'AAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAG3bWRpYQAAACBtZGhk' +
  'AAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABYm1p' +
  'bmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAASJzdGJsAAAAvnN0c2QA' +
  'AAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABDExhdmMgbGlieDI2NAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADAAg8SJZYAQAGaOvjyyLA/fj4AAAAABBw' +
  'YXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAADQAAAA0AAAABhzdHRzAAAAAAAAAAEAAAABAABAAAAAABxzdHNjAAAAAAAAAAEAAAAB' +
  'AAAAAQAAAAEAAAAUc3RzegAAAAAAAAAaAAAAAQAAABRzdGNvAAAAAAAAAAEAAAMgAAAAPXVkdGEAAAA1bWV0YQAAAAAAAAAhaGRs' +
  'cgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAIaWxzdAAAAAhmcmVlAAAAIm1kYXQAAAAWZYiEABX//uzPfgU3IDyL9ZQIdLVv' +
  'gQ==',
  'base64',
);
const marker = 'SYNTHETIC-PRIVATE-MEDIA';
const outsideMarker = 'SYNTHETIC-SIBLING-MEDIA';
const encodedName = encodeURIComponent('蓝 色.mp4');
let fixtureRoot: string;
let server: Server;
let port: number;

beforeAll(async () => {
  const repo = path.resolve(import.meta.dirname, '../../../..');
  const scratch = tmpdir().startsWith(repo + path.sep) ? tmpdir() : repo;
  fixtureRoot = await mkdtemp(path.join(scratch, 'plugin-media-'));
  const visible = path.join(fixtureRoot, 'plugins', 'movie');
  const hidden = path.join(fixtureRoot, '.local', 'plugins', 'movie');
  const linkedRoot = path.join(fixtureRoot, 'linked-movie');
  for (const dir of [visible, hidden]) {
    const sibling = dir + '-other';
    await mkdir(sibling, { recursive: true });
    await writeFile(path.join(sibling, 'outside.mp4'), outsideMarker);
    await mkdir(path.join(dir, 'scenes', 'nested'), { recursive: true });
    await writeFile(path.join(dir, 'preview.mp4'), movie);
    await writeFile(path.join(dir, 'scenes', 'nested', '蓝 色.mp4'), movie);
    await mkdir(path.join(dir, 'scenes', '.internal'));
    await writeFile(path.join(dir, '.hidden.mp4'), marker);
    await writeFile(path.join(dir, 'scenes', '.internal', 'clip.mp4'), marker);
    // On POSIX, a backslash may be a real filename character. Exercise the
    // route's rejection even when a literal matching file exists.
    if (path.sep === '/') await writeFile(path.join(dir, 'scenes\\nested\\蓝 色.mp4'), marker);
    await symlink(path.join(sibling, 'outside.mp4'), path.join(dir, 'linked.mp4'), 'file');
    await symlink(sibling, path.join(dir, 'external'), 'dir');
    await symlink(path.join(dir, 'scenes'), path.join(dir, 'internal'), 'dir');
  }
  await symlink(hidden + '-other', linkedRoot, 'dir');
  const roots = new Map([
    ['visible', visible], ['hidden', hidden], ['linked', linkedRoot], ['installed', hidden],
  ]);
  const app = express();
  app.set('env', 'test');
  registerPluginAssetRoutes(app, {
    db: {} as never,
    getWorkspacePlugin: (_db, id) => {
      const fsPath = roots.get(id);
      return fsPath ? {
        fsPath,
        sourceKind: id === 'installed' ? 'local' : 'bundled',
        manifest: { od: { context: { assets: ['./preview.mp4'] } } },
      } : null;
    },
    pluginAssetCache: { get: async () => { throw new Error('External assets are off limits'); } },
    AssetCacheError: class extends Error {
      status = 502;
      constructor(...args: unknown[]) { super(String(args[0])); }
    },
    assetCacheRewriteUrl: url => url,
    isCacheableExternalUrl: () => false,
    assembleExample: html => html,
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    throw new Error('Expected a loopback-only listener');
  }
  port = address.port;
});

afterAll(async () => {
  if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  if (fixtureRoot) await rm(fixtureRoot, { recursive: true, force: true });
});

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  bytes: Buffer;
}

// Pass the path verbatim. A URL constructor or fetch would collapse ../ and
// percent-encoded dot segments before the request reaches the route.
function readAsset(id: string, filename: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, method, headers, agent: false,
      path: '/api/plugins/' + id + '/asset/' + filename,
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode ?? 0, headers: response.headers, bytes: Buffer.concat(chunks),
      }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('Asset request timed out')));
    req.on('error', reject);
    req.end();
  });
}

function expectPrivate(reply: Reply, status: number) {
  expect(reply.bytes.includes(outsideMarker)).toBe(false);
  expect(reply.bytes.includes(marker)).toBe(false);
  expect(reply.bytes.includes(movie)).toBe(false);
  expect(reply.headers['content-type']).not.toContain('video/mp4');
  expect(reply.headers['access-control-allow-origin']).toBeUndefined();
  expect(reply.status).toBe(status);
}

describe.each(['visible', 'hidden'])('video under %s installation parent', id => {
  it.each(['preview.mp4', 'scenes/nested/' + encodedName])('reads the full clip and HEAD for %s', async filename => {
    const full = await readAsset(id, filename);
    expect(full.status).toBe(200);
    expect(full.headers['content-type']).toBe('video/mp4');
    expect(full.headers['accept-ranges']).toBe('bytes');
    expect(full.headers['x-content-type-options']).toBe('nosniff');
    expect(full.headers['content-security-policy']).toContain("default-src 'none'");
    expect(full.bytes.equals(movie)).toBe(true);
    const head = await readAsset(id, filename, {}, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers['content-type']).toBe('video/mp4');
    expect(head.headers['content-length']).toBe(String(movie.length));
    expect(head.bytes.length).toBe(0);
  });

  it('seeks by byte range through an encoded nested filename', async () => {
    const range = await readAsset(id, 'scenes/nested/' + encodedName, { Range: 'bytes=4-19' });
    expect(range.status).toBe(206);
    expect(range.headers['content-type']).toBe('video/mp4');
    expect(range.headers['content-range']).toBe('bytes 4-19/' + movie.length);
    expect(range.headers['content-length']).toBe('16');
    expect(range.bytes.equals(movie.subarray(4, 20))).toBe(true);
  });

  it('honors suffix ranges and refuses a seek past the last byte', async () => {
    const suffix = await readAsset(id, 'preview.mp4', { Range: 'bytes=-8' });
    expect(suffix.status).toBe(206);
    expect(suffix.bytes.equals(movie.subarray(-8))).toBe(true);
    const past = await readAsset(id, 'preview.mp4', { Range: 'bytes=' + movie.length + '-' });
    expect(past.status).toBe(416);
    expect(past.headers['content-range']).toBe('bytes */' + movie.length);
    expect(past.bytes.includes(movie)).toBe(false);
  });

  it.each([
    ['.hidden.mp4', 404],
    ['%2Ehidden.mp4', 404],
    ['scenes/.internal/clip.mp4', 404],
    ['scenes/%2einternal/clip.mp4', 404],
    ['linked.mp4', 404],
    ['external/outside.mp4', 404],
    ['internal/nested/' + encodedName, 404],
    ['../movie-other/outside.mp4', 400],
    ['%2E%2e/movie-other/outside.mp4', 400],
    ['%2e%2e%2fmovie-other%2foutside.mp4', 400],
    ['%252e%252e%252fmovie-other%252foutside.mp4', 404],
    ['scenes/nested/' + encodeURIComponent(encodedName), 404],
    ['%2Fpreview.mp4', 400],
    ['scenes\\nested\\' + encodedName, 404],
    ['scenes%5Cnested%5C' + encodedName, 404],
    ['..%5Cmovie-other%5Coutside.mp4', 400],
    ['preview.mp4%00.mp4', 400],
  ] as const)('rejects %s with %i and no private bytes', async (filename, status) => {
    expectPrivate(await readAsset(id, filename, { Range: 'bytes=0-127' }), status);
  });
});

it('refuses a symlinked plugin root and an absolute path to a sibling sharing the root prefix', async () => {
  expectPrivate(await readAsset('linked', 'outside.mp4'), 404);
  const sibling = path.join(fixtureRoot, '.local', 'plugins', 'movie-other', 'outside.mp4');
  expectPrivate(await readAsset('hidden', encodeURIComponent(sibling)), 400);
  expectPrivate(await readAsset('hidden', sibling.split(path.sep).map(encodeURIComponent).join('/')), 400);
});

it('permits opaque origins only for declared files of a bundled plugin', async () => {
  const headers = { Origin: 'null' };
  const allowed = await readAsset('hidden', 'preview.mp4', headers);
  expect(allowed.status).toBe(200);
  expect(allowed.headers['access-control-allow-origin']).toBe('null');
  expect(allowed.headers.vary).toContain('Origin');
  expect(allowed.bytes.equals(movie)).toBe(true);
  expectPrivate(await readAsset('hidden', 'scenes/nested/' + encodedName, headers), 403);
  expectPrivate(await readAsset('installed', 'preview.mp4', headers), 403);
});
