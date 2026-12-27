import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { StaticServer, parseRange } = require('../src/server');
const { DEFAULT_PORT, normalizePort, loadConfig, saveConfig, nextPortCandidates } = require('../src/config');

const here = path.dirname(fileURLToPath(import.meta.url));
const tempRoot = path.join(here, '.tmp', 'server-tests');
let fixtureDir;
let server;
let port;
const binaryBody = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

function rawRequest(pathname, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) });
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

before(async () => {
  await fs.mkdir(tempRoot, { recursive: true });
  fixtureDir = await fs.mkdtemp(path.join(tempRoot, 'fixture-'));
  await fs.mkdir(path.join(fixtureDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(fixtureDir, 'sub'), { recursive: true });
  await fs.writeFile(path.join(fixtureDir, 'index.html'), '<!doctype html><title>Fixture</title><h1>Gucia</h1>\n');
  await fs.writeFile(path.join(fixtureDir, 'hello.txt'), 'hello-gucia');
  await fs.writeFile(path.join(fixtureDir, 'assets', 'app.js'), 'console.log("map");\n');
  await fs.writeFile(path.join(fixtureDir, 'assets', 'blob.bin'), binaryBody);
  await fs.writeFile(path.join(fixtureDir, 'sub', 'index.html'), 'nested index');
  await fs.writeFile(path.join(fixtureDir, '.secret'), 'do not serve');
  server = new StaticServer({ rootDir: fixtureDir });
  port = await server.start(0);
});

after(async () => {
  await server.stop();
  await fs.rm(tempRoot, { recursive: true, force: true });
});

test('serve index and accurate MIME types', async () => {
  const home = await rawRequest('/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.body.toString(), /Fixture/);
  assert.equal(home.headers['x-frame-options'], 'DENY');
  assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(home.headers['cache-control'], 'no-cache');

  const css = await rawRequest('/assets/app.js');
  assert.equal(css.status, 200);
  assert.match(css.headers['content-type'], /^text\/javascript/);
  assert.equal(css.headers['cache-control'], 'public, max-age=86400');
});

test('serve nested directory index', async () => {
  const response = await rawRequest('/sub/');
  assert.equal(response.status, 200);
  assert.equal(response.body.toString(), 'nested index');
});

test('support byte ranges, suffix ranges, HEAD, and reject invalid ranges', async () => {
  const partial = await rawRequest('/assets/blob.bin', { headers: { Range: 'bytes=2-5' } });
  assert.equal(partial.status, 206);
  assert.deepEqual([...partial.body], [2, 3, 4, 5]);
  assert.equal(partial.headers['content-range'], 'bytes 2-5/16');
  assert.equal(partial.headers['accept-ranges'], 'bytes');

  const suffix = await rawRequest('/assets/blob.bin', { headers: { Range: 'bytes=-4' } });
  assert.equal(suffix.status, 206);
  assert.deepEqual([...suffix.body], [12, 13, 14, 15]);

  const openEnded = await rawRequest('/assets/blob.bin', { headers: { Range: 'bytes=12-' } });
  assert.equal(openEnded.status, 206);
  assert.deepEqual([...openEnded.body], [12, 13, 14, 15]);

  const head = await rawRequest('/assets/blob.bin', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers['content-length']), 16);

  const unsatisfiable = await rawRequest('/assets/blob.bin', { headers: { Range: 'bytes=99-' } });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers['content-range'], 'bytes */16');

  for (const bad of ['bytes=5-2', 'bytes=abc', 'items=0-2', 'bytes=0-1,4-5']) {
    assert.deepEqual(parseRange(bad, 16), { invalid: true }, bad);
    const response = await rawRequest('/assets/blob.bin', { headers: { Range: bad } });
    assert.equal(response.status, 416, bad);
  }
});

test('revalidate with ETag and return 304 when unchanged', async () => {
  const first = await rawRequest('/hello.txt');
  assert.equal(first.status, 200);
  assert.ok(first.headers.etag);
  const cached = await rawRequest('/hello.txt', { headers: { 'If-None-Match': first.headers.etag } });
  assert.equal(cached.status, 304);
  assert.equal(cached.body.length, 0);
});

test('support HEAD and reject unsupported methods', async () => {
  const head = await rawRequest('/hello.txt', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);

  const post = await rawRequest('/', { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
});

test('refuse path traversal and dotfiles', async () => {
  for (const badPath of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/assets/..%5c..%5cpackage.json', '/.secret', '/%00']) {
    const response = await rawRequest(badPath);
    assert.ok([400, 403, 404].includes(response.status), `${badPath} returned ${response.status}`);
    assert.doesNotMatch(response.body.toString(), /dependencies|do not serve|"name"/);
  }
});

test('return a clean 404 for unknown paths and directories without index', async () => {
  assert.equal((await rawRequest('/missing.png')).status, 404);
  await fs.mkdir(path.join(fixtureDir, 'empty'), { recursive: true });
  assert.equal((await rawRequest('/empty/')).status, 404);
});

test('refuse to start for a missing app directory and recover after stop', async () => {
  const broken = new StaticServer({ rootDir: path.join(tempRoot, 'does-not-exist') });
  await assert.rejects(() => broken.start(0), (error) => error.code === 'APP_MISSING');
  assert.equal(broken.server, null);
  assert.equal(broken.port, null);

  const second = new StaticServer({ rootDir: fixtureDir });
  const secondPort = await second.start(0);
  assert.ok(secondPort > 0);
  await assert.rejects(async () => {
    const conflict = new StaticServer({ rootDir: fixtureDir });
    await conflict.start(secondPort);
  }, (error) => error.code === 'EADDRINUSE');
  await second.stop();
  assert.equal(second.server, null);
});

test('port validation and config persistence', async () => {
  assert.equal(DEFAULT_PORT, 41731);
  assert.equal(normalizePort('41731'), 41731);
  assert.equal(normalizePort(50000), 50000);
  for (const bad of [80, 1023, 65536, 12.5, 'abc', '', null, undefined, NaN]) {
    assert.throws(() => normalizePort(bad), RangeError, String(bad));
  }

  const configDir = await fs.mkdtemp(path.join(tempRoot, 'config-'));
  const configPath = path.join(configDir, 'config.json');
  assert.deepEqual(loadConfig(configPath), { port: DEFAULT_PORT });
  assert.deepEqual(saveConfig(configPath, { port: 43117, ignored: true }), { port: 43117 });
  assert.deepEqual(loadConfig(configPath), { port: 43117 });
  await fs.writeFile(configPath, '{ not json');
  const fallback = loadConfig(configPath);
  assert.equal(fallback.port, DEFAULT_PORT);
  assert.ok(fallback.warning);

  assert.deepEqual(nextPortCandidates(41731, 3), [41732, 41733, 41734]);
  assert.deepEqual(nextPortCandidates(65535, 3), [1024, 1025, 1026]);
  assert.deepEqual(nextPortCandidates(1024, 2), [1025, 1026]);
  assert.equal(nextPortCandidates(41731, 32).length, 32);
  assert.ok(!nextPortCandidates(41731, 32).includes(41731));
  for (const candidate of nextPortCandidates(41731, 32)) {
    assert.ok(candidate >= 1024 && candidate <= 65535);
    assert.equal(normalizePort(candidate), candidate);
  }
});
