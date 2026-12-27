import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const {
  MapUpdater,
  normalizeRelease,
  compareVersions,
  isNewerVersion,
  normalizeDigest,
  mirrorUrl,
  assetDownloadUrl,
  validateArchiveEntries,
} = require('../src/updater.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const tempRoot = path.join(here, '.tmp', 'updater-tests');
const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

let server;
let baseUrl;
let zipBuffer;
let release;
let modes;

async function makeDataDir(name) {
  const dir = path.join(tempRoot, name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function makeBundled(dir) {
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Gucia Library</title><h1>bundled-v1.0.3</h1>');
  await fs.writeFile(path.join(dir, 'data.js'), "window.__fixture='bundled-v1.0.3';");
  return dir;
}

before(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
  await fs.mkdir(tempRoot, { recursive: true });
  const sourceRoot = path.join(tempRoot, 'zip-source');
  const mapRoot = path.join(sourceRoot, 'Gucia-Library-Web');
  await fs.mkdir(path.join(mapRoot, 'assets'), { recursive: true });
  await fs.writeFile(path.join(mapRoot, 'index.html'), '<!doctype html><title>Gucia Library</title><h1>fixture-v1.0.4</h1><script src="./data.js"></script>');
  await fs.writeFile(path.join(mapRoot, 'data.js'), "window.__fixture='fixture-v1.0.4';");
  await fs.writeFile(path.join(mapRoot, 'main.js'), 'document.documentElement.dataset.fixtureReady="1";');
  await fs.writeFile(path.join(mapRoot, 'assets', 'note.txt'), 'nested file');
  const zipPath = path.join(tempRoot, 'fixture.zip');
  execFileSync('tar.exe', ['-a', '-c', '-f', zipPath, '-C', sourceRoot, 'Gucia-Library-Web']);
  zipBuffer = await fs.readFile(zipPath);
  const digest = sha256(zipBuffer);
  const tag = 'v1.0.4';
  release = {
    tag_name: tag,
    name: `Gucia Library ${tag}`,
    draft: false,
    prerelease: false,
    body: 'Fixture release notes',
    html_url: 'https://github.com/Mercynuonuo/gucia-library-map/releases/tag/v1.0.4',
    published_at: '2026-12-27T00:00:00Z',
    assets: [
      { name: `Gucia-Library-${tag}-Web.zip`, size: zipBuffer.length, digest: `sha256:${digest}` },
      { name: `Gucia-Library-${tag}-Web.zip.sha256`, size: digest.length + 25, digest: null },
    ],
  };
  modes = { mode: 'current', mirrors: { 'mirror-a': 'valid', 'mirror-b': 'valid', 'mirror-c': 'valid' }, requestLog: [], payload: null };
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/api/latest') {
      const payload = modes.mode === 'current'
        ? { ...release, tag_name: 'v1.0.3', name: 'Gucia Library v1.0.3', html_url: 'https://github.com/Mercynuonuo/gucia-library-map/releases/tag/v1.0.3' }
        : release;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(payload));
      return;
    }
    const match = /^\/(mirror-[a-z])\//.exec(url.pathname);
    if (match) {
      const name = match[1];
      modes.requestLog.push({ mirror: name, path: url.pathname, range: request.headers.range || null });
      const action = modes.mirrors[name] || 'valid';
      if (action === '503') {
        response.writeHead(503, { 'Content-Type': 'text/plain' });
        response.end('mirror unavailable');
        return;
      }
      if (modes.mode === 'checksum-file' && url.pathname.endsWith('.sha256')) {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.end(`${sha256(zipBuffer)}  Gucia-Library-v1.0.4-Web.zip\n`);
        return;
      }
      if (modes.mode === 'checksum-file' && name === 'mirror-a') {
        response.writeHead(503);
        response.end('no checksum here');
        return;
      }
      let payload = Buffer.from(modes.payload || zipBuffer);
      if (action === 'corrupt') {
        payload = Buffer.from(payload);
        payload[payload.length - 1] ^= 0xff;
      }
      if (action === 'truncated') {
        response.writeHead(200, { 'Content-Length': payload.length });
        response.write(payload.subarray(0, 20));
        response.destroy();
        return;
      }
      if (action === 'badzip') {
        payload = Buffer.from('<html>proxy error</html>');
      }
      if (action === 'drop-once' && !modes.dropped) {
        modes.dropped = true;
        response.writeHead(200, { 'Content-Length': payload.length });
        response.write(payload.subarray(0, 300));
        setTimeout(() => response.destroy(), 30);
        return;
      }
      const start = request.headers.range ? Number(/^bytes=(\d+)-$/.exec(request.headers.range)?.[1] || 0) : 0;
      const body = payload.subarray(start);
      const headers = { 'Content-Type': 'application/zip', 'Content-Length': body.length };
      if (start > 0) headers['Content-Range'] = `bytes ${start}-${payload.length - 1}/${payload.length}`;
      response.writeHead(start > 0 ? 206 : 200, headers);
      response.end(body);
      return;
    }
    response.writeHead(404);
    response.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await fs.rm(tempRoot, { recursive: true, force: true });
});

function makeUpdater({ dataDir, activate }) {
  const logs = [];
  const bundledDir = path.join(tempRoot, 'bundled');
  const updater = new MapUpdater({
    bundledDir,
    dataDir,
    bundledInfo: { tag: 'v1.0.3', version: '1.0.3', commit: 'dcf0e7e87e' },
    apiEndpoints: [`${baseUrl}/api/latest`],
    mirrors: ['mirror-a', 'mirror-b', 'mirror-c'].map((name) => ({ id: name, label: `镜像 ${name.slice(-1).toUpperCase()}`, prefix: `${baseUrl}/${name}/` })),
    apiTimeoutMs: 2000,
    stallTimeoutMs: 2000,
    activate,
    log: (level, message) => logs.push({ level, message }),
  });
  return { updater, logs };
}

test('semver comparison and digest helpers', () => {
  assert.equal(compareVersions('v1.0.10', 'v1.0.3'), 1);
  assert.equal(compareVersions('1.0.4', 'v1.0.3'), 1);
  assert.equal(compareVersions('v1.0.3', '1.0.3'), 0);
  assert.equal(compareVersions('v1.0.3-rc.1', 'v1.0.3'), -1);
  assert.equal(compareVersions('v2.0.0', 'v1.9.9'), 1);
  assert.equal(isNewerVersion('v1.0.4', 'v1.0.3'), true);
  assert.equal(isNewerVersion('v1.0.3', 'v1.0.3'), false);
  assert.equal(normalizeDigest('sha256:' + 'a'.repeat(64)), 'a'.repeat(64));
  assert.equal(normalizeDigest('not-a-hash'), null);
  assert.equal(mirrorUrl({ prefix: 'https://mirror.example/' }, 'https://github.com/a/b.zip'), 'https://mirror.example/https://github.com/a/b.zip');
  assert.equal(mirrorUrl({ prefix: '' }, 'https://github.com/a/b.zip'), 'https://github.com/a/b.zip');
  assert.equal(assetDownloadUrl('v1.0.4', 'Gucia Library.zip'), 'https://github.com/Mercynuonuo/gucia-library-map/releases/download/v1.0.4/Gucia%20Library.zip');
});

test('release normalisation accepts valid releases and rejects incomplete ones', () => {
  const normalized = normalizeRelease(release);
  assert.equal(normalized.tag, 'v1.0.4');
  assert.equal(normalized.version, '1.0.4');
  assert.equal(normalized.asset.name, 'Gucia-Library-v1.0.4-Web.zip');
  assert.equal(normalized.asset.digest, sha256(zipBuffer));
  assert.equal(normalized.asset.url, 'https://github.com/Mercynuonuo/gucia-library-map/releases/download/v1.0.4/Gucia-Library-v1.0.4-Web.zip');
  assert.equal(normalized.checksumAsset.name, 'Gucia-Library-v1.0.4-Web.zip.sha256');
  assert.throws(() => normalizeRelease({ tag_name: 'v1.0.4', assets: [] }), /缺少 Web/);
  assert.throws(() => normalizeRelease({ tag_name: 'not a tag', assets: release.assets }), /版本号/);
  const noDigest = normalizeRelease({ ...release, assets: [{ name: release.assets[0].name, size: zipBuffer.length }, release.assets[1]] });
  assert.equal(noDigest.asset.digest, null);
});

test('archive path validation rejects traversal and absolute paths', () => {
  assert.deepEqual(validateArchiveEntries('Gucia-Library-Web/\nGucia-Library-Web/index.html\n'), ['Gucia-Library-Web/', 'Gucia-Library-Web/index.html']);
  for (const bad of ['../evil', 'a/../../evil', '/etc/passwd', '\\windows\\system32', 'C:/evil', 'x\0y']) {
    assert.throws(() => validateArchiveEntries(`Gucia-Library-Web/index.html\n${bad}\n`), /不安全|异常/, bad);
  }
  assert.throws(() => validateArchiveEntries(''), /为空/);
});

test('startup check reports latest or available and does not download', async () => {
  const dataDir = await makeDataDir('check-only');
  const { updater } = makeUpdater({ dataDir });
  assert.equal(updater.getActive().source, 'bundled');
  assert.equal(updater.getActive().version, '1.0.3');
  let seen = null;
  updater.onChange = (state) => { seen = state; };
  modes.mode = 'current';
  const latest = await updater.check();
  assert.equal(latest.phase, 'latest');
  assert.equal(latest.available, null);
  assert.equal(latest.checkedAt > 0, true);
  assert.equal(seen.phase, 'latest');
  modes.mode = 'update';
  const available = await updater.check();
  assert.equal(available.phase, 'available');
  assert.equal(available.available.version, '1.0.4');
  assert.equal(available.available.size, zipBuffer.length);
  assert.equal(available.available.notes, 'Fixture release notes');
  assert.equal(modes.requestLog.filter((r) => r.mirror.startsWith('mirror')).length, 0);
});

test('check falls back across metadata failures and reports friendly errors', async () => {
  const dataDir = await makeDataDir('meta-fallback');
  const responses = [new Error('offline'), new Error('offline')];
  const updater = new MapUpdater({
    bundledDir: path.join(tempRoot, 'bundled'),
    dataDir,
    bundledInfo: { tag: 'v1.0.3', version: '1.0.3' },
    apiEndpoints: ['https://one.invalid/latest', 'https://two.invalid/latest', `${baseUrl}/api/latest`],
    fetchImpl: (url, init) => {
      if (url.startsWith('https://')) {
        const error = responses.shift() || new Error('offline');
        return Promise.reject(error);
      }
      return fetch(url, init);
    },
    apiTimeoutMs: 1000,
  });
  modes.mode = 'current';
  const ok = await updater.check();
  assert.equal(ok.phase, 'latest');
  const broken = new MapUpdater({
    bundledDir: path.join(tempRoot, 'bundled'),
    dataDir,
    bundledInfo: { tag: 'v1.0.3', version: '1.0.3' },
    apiEndpoints: ['https://one.invalid/latest', 'https://two.invalid/latest'],
    fetchImpl: () => Promise.reject(new Error('offline')),
    apiTimeoutMs: 1000,
  });
  const failed = await broken.check();
  assert.equal(failed.phase, 'error');
  assert.equal(failed.errorStage, 'check');
  assert.match(failed.error, /检查更新失败.*请检查网络/);
  assert.equal(broken.getActive().dir, path.join(tempRoot, 'bundled'), 'failed check leaves active map unchanged');
});

test('update falls back from dead and corrupt mirrors, verifies SHA-256, installs and persists', async () => {
  const dataDir = await makeDataDir('install-success');
  const bundledDir = await makeBundled(path.join(dataDir, 'bundled'));
  const activated = [];
  const { updater, logs } = makeUpdater({ dataDir });
  const previousDir = path.join(tempRoot, 'bundled');
  updater.bundledDir = previousDir;
  updater.active = { ...updater.active, dir: previousDir };
  updater.activate = async (dir) => { activated.push(dir); };
  modes.mode = 'update';
  modes.mirrors = { 'mirror-a': '503', 'mirror-b': 'corrupt', 'mirror-c': 'valid' };
  modes.requestLog = [];
  modes.dropped = false;
  const checking = await updater.check();
  assert.equal(checking.phase, 'available');
  const ready = await updater.installUpdate();
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.error, null);
  assert.equal(ready.lastUpdated.version, '1.0.4');
  assert.equal(ready.lastUpdated.mirror, '镜像 C');
  assert.equal(ready.attempts.length, 3);
  assert.match(ready.attempts[0].result, /失败/);
  assert.match(ready.attempts[1].result, /失败/);
  assert.equal(ready.attempts[2].result, '成功');
  assert.equal(activated.length, 1);
  assert.equal(updater.getActive().source, 'downloaded');
  assert.equal(updater.getActive().version, '1.0.4');
  assert.equal(updater.getActive().dir, path.join(dataDir, 'maps', 'v1.0.4'));
  assert.match(await fs.readFile(path.join(updater.getActive().dir, 'index.html'), 'utf8'), /fixture-v1\.0\.4/);
  assert.equal(await fs.readFile(path.join(updater.getActive().dir, 'data.js'), 'utf8'), "window.__fixture='fixture-v1.0.4';");
  assert.equal(await fs.readFile(path.join(updater.getActive().dir, 'assets', 'note.txt'), 'utf8'), 'nested file');
  const persisted = JSON.parse(await fs.readFile(path.join(dataDir, 'map-state.json'), 'utf8'));
  assert.equal(persisted.tag, 'v1.0.4');
  assert.equal(persisted.sha256, sha256(zipBuffer));
  assert.equal(persisted.mirror, '镜像 C');
  assert.equal(persisted.dir, 'maps/v1.0.4');
  assert.equal(ready.available, null);
  assert.ok(logs.some((entry) => entry.message.includes('Mirror 镜像 A failed')));
  assert.ok(logs.some((entry) => entry.message.includes('Mirror 镜像 B failed')));
  assert.equal(await fs.stat(path.join(dataDir, 'updates', '1.0.4')).then(() => true).catch(() => false), false, 'temporary download folder cleaned after success');

  const reloaded = new MapUpdater({
    bundledDir: previousDir,
    dataDir,
    bundledInfo: { tag: 'v1.0.3', version: '1.0.3', commit: 'dcf0e7e87e' },
    apiEndpoints: [`${baseUrl}/api/latest`],
    mirrors: [],
    apiTimeoutMs: 2000,
  });
  assert.equal(reloaded.getActive().source, 'downloaded');
  assert.equal(reloaded.getActive().version, '1.0.4');
  assert.equal(reloaded.getActive().mirror, '镜像 C');
  const after = await reloaded.check();
  assert.equal(after.phase, 'latest');
  void bundledDir;
});

test('download resumes a partial file with Range on the next mirror', async () => {
  const dataDir = await makeDataDir('resume-partial');
  const { updater } = makeUpdater({ dataDir });
  updater.bundledDir = path.join(tempRoot, 'bundled');
  updater.active = { ...updater.active, dir: updater.bundledDir };
  modes.mode = 'update';
  modes.mirrors = { 'mirror-a': 'drop-once', 'mirror-b': 'valid', 'mirror-c': '503' };
  modes.requestLog = [];
  modes.dropped = false;
  updater.stallTimeoutMs = 500;
  await updater.check();
  const ready = await updater.installUpdate();
  assert.equal(ready.phase, 'ready');
  assert.equal(ready.lastUpdated.mirror, '镜像 B');
  const bRequest = modes.requestLog.find((entry) => entry.mirror === 'mirror-b');
  assert.ok(bRequest?.range && bRequest.range.startsWith('bytes='), 'second mirror is asked to resume from the partial offset');
});

test('checksum file fallback works when the API has no digest', async () => {
  const dataDir = await makeDataDir('checksum-file');
  const original = release.assets[0];
  release.assets[0] = { name: original.name, size: original.size };
  modes.mode = 'checksum-file';
  modes.mirrors = { 'mirror-a': 'valid', 'mirror-b': 'valid', 'mirror-c': 'valid' };
  modes.requestLog = [];
  const { updater } = makeUpdater({ dataDir });
  updater.bundledDir = path.join(tempRoot, 'bundled');
  updater.active = { ...updater.active, dir: updater.bundledDir };
  const checking = await updater.check();
  assert.equal(checking.phase, 'available');
  const ready = await updater.installUpdate();
  assert.equal(ready.phase, 'ready');
  assert.match(modes.requestLog[0].path, /\.sha256$/);
  assert.equal(updater.getActive().sha256, sha256(zipBuffer));
  release.assets[0] = original;
  modes.mode = 'update';
});

test('all mirrors failing keeps the old map and allows retry; bad archives roll back', async () => {
  const dataDir = await makeDataDir('failure-retry');
  const bundledDir = await makeBundled(path.join(dataDir, 'bundled'));
  const { updater } = makeUpdater({ dataDir });
  updater.bundledDir = bundledDir;
  updater.active = { ...updater.active, dir: bundledDir };
  const activated = [];
  updater.activate = async (dir) => { activated.push(dir); };
  modes.mode = 'update';
  modes.mirrors = { 'mirror-a': '503', 'mirror-b': '503', 'mirror-c': '503' };
  modes.requestLog = [];
  await updater.check();
  const failed = await updater.installUpdate();
  assert.equal(failed.phase, 'error');
  assert.equal(failed.errorStage, 'update');
  assert.match(failed.error, /所有下载源都不可用/);
  assert.equal(failed.available.version, '1.0.4');
  assert.equal(updater.getActive().dir, bundledDir);
  assert.equal(updater.getActive().source, 'bundled');
  assert.equal(activated.length, 0);

  // Retry succeeds without needing another metadata check.
  modes.mirrors['mirror-c'] = 'valid';
  const retried = await updater.installUpdate();
  assert.equal(retried.phase, 'ready');
  assert.equal(updater.getActive().version, '1.0.4');

  // A fresh data dir with a valid checksum but bad archive content must leave the old map active.
  const badDataDir = await makeDataDir('bad-archive');
  const badBundled = await makeBundled(path.join(badDataDir, 'bundled'));
  const badUpdater = makeUpdater({ dataDir: badDataDir }).updater;
  badUpdater.bundledDir = badBundled;
  badUpdater.active = { ...badUpdater.active, dir: badBundled };
  modes.mirrors = { 'mirror-a': 'valid', 'mirror-b': 'valid', 'mirror-c': 'valid' };
  modes.requestLog = [];
  await badUpdater.check();
  // Swap in a non-map archive whose digest still matches the mocked metadata.
  const strayDir = path.join(tempRoot, 'stray');
  await fs.mkdir(path.join(strayDir, 'Gucia-Library-Web'), { recursive: true });
  await fs.writeFile(path.join(strayDir, 'Gucia-Library-Web', 'readme.txt'), 'not a map');
  const strayZip = path.join(tempRoot, 'stray.zip');
  execFileSync('tar.exe', ['-a', '-c', '-f', strayZip, '-C', strayDir, 'Gucia-Library-Web']);
  const strayBuffer = await fs.readFile(strayZip);
  const originalDigest = release.assets[0].digest;
  const originalSize = release.assets[0].size;
  release.assets[0].digest = `sha256:${sha256(strayBuffer)}`;
  release.assets[0].size = strayBuffer.length;
  modes.payload = strayBuffer;
  // Re-check so the new digest enters latestRelease.
  badUpdater.latestRelease = null;
  badUpdater.state.phase = 'available';
  await badUpdater.check();
  const badResult = await badUpdater.installUpdate();
  assert.equal(badResult.phase, 'error');
  assert.match(badResult.error, /缺少 index\.html/);
  assert.equal(badUpdater.getActive().dir, badBundled);
  release.assets[0].digest = originalDigest;
  release.assets[0].size = originalSize;
  modes.payload = null;
  modes.mode = 'current';
});

test('setRoot switches fixtures atomically', async () => {
  const { StaticServer } = require('../src/server');
  const rootA = await makeDataDir('root-a');
  const rootB = await makeDataDir('root-b');
  await fs.writeFile(path.join(rootA, 'index.html'), 'root-A');
  await fs.writeFile(path.join(rootB, 'index.html'), 'root-B');
  const staticServer = new StaticServer({ rootDir: rootA });
  const port = await staticServer.start(0);
  try {
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'root-A');
    await staticServer.setRoot(rootB);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'root-B');
    await assert.rejects(() => staticServer.setRoot(path.join(tempRoot, 'missing')), /ENOENT/);
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'root-B', 'failed setRoot leaves the previous root serving');
  } finally {
    await staticServer.stop();
  }
});
