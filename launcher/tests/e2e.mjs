import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { _electron as electron, chromium } from 'playwright-core';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const launcherRoot = path.resolve(here, '..');
const projectRoot = path.resolve(launcherRoot, '..');
const shotsDir = path.join(projectRoot, 'docs', 'screenshots');
const testDataDir = path.join(projectRoot, 'data', 'e2e-runtime');
const configPath = path.join(testDataDir, 'config.json');
const targetArg = process.argv.find((arg) => arg.startsWith('--target='));
const exeArg = process.argv.find((arg) => arg.startsWith('--exe='));
const target = targetArg?.split('=')[1] || 'dev';
const isPackaged = target !== 'dev';
const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const electronPath = isPackaged
  ? path.resolve(process.cwd(), exeArg ? exeArg.slice('--exe='.length) : '../release/win-unpacked/GuciaLibrary.exe')
  : require('electron');
const launchEnv = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true', GUCIA_DATA_DIR: testDataDir };
const launchArgs = isPackaged ? [] : [launcherRoot];

const AUTHOR = {
  name: '五号（Hyperlayer）',
  github: 'https://github.com/Mercynuonuo',
  bilibili: 'https://space.bilibili.com/544927780',
  online: 'https://gucia-library.pages.dev/',
  repository: 'https://github.com/Mercynuonuo/gucia-library-map',
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check, { timeout = 12000, interval = 100, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await delay(interval);
  }
}

async function probe(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await response.arrayBuffer();
    return { status: response.status, headers: response.headers };
  } catch (error) {
    return { status: 0, error: error.cause?.code || error.message };
  }
}

async function getFreePort() {
  const temporary = net.createServer();
  await new Promise((resolve, reject) => {
    temporary.once('error', reject);
    temporary.listen(0, '127.0.0.1', resolve);
  });
  const { port } = temporary.address();
  await new Promise((resolve) => temporary.close(resolve));
  return port;
}

async function occupyPort(port = 0) {
  const blocker = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(port, '127.0.0.1', resolve);
  });
  return { blocker, port: blocker.address().port };
}

await fs.mkdir(shotsDir, { recursive: true });
await fs.rm(testDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
await fs.mkdir(testDataDir, { recursive: true });

// Local upstream fixture: one metadata feed, one dead mirror, one corrupt mirror and one working mirror.
const mockRoot = path.join(testDataDir, 'mock-fixture');
const mockMapRoot = path.join(mockRoot, 'Gucia-Library-Web');
await fs.mkdir(path.join(mockMapRoot, 'assets'), { recursive: true });
await fs.writeFile(path.join(mockMapRoot, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Gucia Library</title></head><body><h1>fixture-v1.0.4</h1><script src="./data.js"></script></body></html>');
await fs.writeFile(path.join(mockMapRoot, 'data.js'), "window.__fixture = 'fixture-v1.0.4';");
await fs.writeFile(path.join(mockMapRoot, 'assets', 'build.txt'), 'fixture asset');
const mockZipPath = path.join(mockRoot, 'new-map.zip');
execFileSync('tar.exe', ['-a', '-c', '-f', mockZipPath, '-C', mockRoot, 'Gucia-Library-Web']);
const mockZip = await fs.readFile(mockZipPath);
const mockZipSha256 = crypto.createHash('sha256').update(mockZip).digest('hex');
const mockAssetName = 'Gucia-Library-v1.0.4-Web.zip';
const mockRelease = {
  tag_name: 'v1.0.4',
  name: 'Gucia Library updater fixture v1.0.4',
  draft: false,
  prerelease: false,
  body: 'Fixture release for automated tests.',
  html_url: 'https://github.com/Mercynuonuo/gucia-library-map/releases/tag/v1.0.4',
  published_at: '2026-12-27T00:00:00Z',
  assets: [
    { name: mockAssetName, size: mockZip.length, digest: `sha256:${mockZipSha256}` },
  ],
};
const mockCurrentRelease = { ...mockRelease, tag_name: 'v1.0.3', name: 'Gucia Library v1.0.3', html_url: 'https://github.com/Mercynuonuo/gucia-library-map/releases/tag/v1.0.3' };
let mockMode = 'current';
const mockRequests = [];
const mockServer = http.createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/api/latest') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(mockMode === 'current' ? mockCurrentRelease : mockRelease));
    return;
  }
  if (url.pathname.startsWith('/mirror-')) {
    mockRequests.push(url.pathname + '?range=' + (request.headers.range || ''));
    if (url.pathname.startsWith('/mirror-a/')) {
      response.writeHead(503, { 'Content-Type': 'text/plain' });
      response.end('mirror A is down');
      return;
    }
    if (url.pathname.startsWith('/mirror-b/')) {
      const corrupt = Buffer.from(mockZip);
      corrupt[corrupt.length - 1] ^= 0xff;
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': corrupt.length });
      response.end(corrupt);
      return;
    }
    if (url.pathname.startsWith('/mirror-c/')) {
      response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': mockZip.length });
      const chunkSize = Math.max(1, Math.ceil(mockZip.length / 4));
      for (let offset = 0; offset < mockZip.length; offset += chunkSize) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        response.write(mockZip.subarray(offset, offset + chunkSize));
      }
      response.end();
      return;
    }
  }
  response.writeHead(404, { 'Content-Type': 'text/plain' });
  response.end('not found');
});
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
launchEnv.GUCIA_UPDATE_TEST_BASE = `http://127.0.0.1:${mockServer.address().port}`;
const failures = [];
let app = null;
let blocker = null;
let blocker2 = null;

function check(condition, message) {
  if (!condition) {
    failures.push(message);
    console.error(`  ✗ ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

try {
  console.log(`\nGucia Launcher E2E · target=${target} · ${isPackaged ? electronPath : 'Electron dev runtime'}`);
  app = await electron.launch({
    executablePath: electronPath,
    args: launchArgs,
    env: launchEnv,
    timeout: 30000,
  });
  const page = await app.firstWindow();
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true', null, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('#updatePanel')?.dataset.phase === 'latest', null, { timeout: 10000 });
  await page.waitForTimeout(250);

  const stubbed = await app.evaluate(({ shell }) => {
    globalThis.__guciaTest = { opened: [], paths: [] };
    shell.openExternal = async (url) => {
      globalThis.__guciaTest.opened.push(url);
    };
    shell.openPath = async (targetPath) => {
      globalThis.__guciaTest.paths.push(targetPath);
      return '';
    };
    return true;
  });
  assert.equal(stubbed, true);

  const testState = () => app.evaluate(() => globalThis.__guciaTest);
  const uiState = () => page.evaluate(() => window.gucia.getState());
  const text = async (selector) => (await page.locator(selector).innerText()).trim();
  const toastIncludes = async (part) => {
    await page.waitForFunction((expected) => {
      const toast = document.querySelector('#toast');
      return toast?.classList.contains('is-visible') && toast.textContent.includes(expected);
    }, part, { timeout: 5000 });
  };
  const clickSecondaryAndWait = async (status) => {
    await Promise.all([
      page.waitForFunction((expected) => document.querySelector('#app')?.dataset.status === expected && !document.querySelector('#secondaryBtn')?.disabled, status, { timeout: 12000 }),
      page.locator('#secondaryBtn').click(),
    ]);
  };
  const clickPrimaryAndWait = async (status) => {
    await Promise.all([
      page.waitForFunction((expected) => document.querySelector('#app')?.dataset.status === expected && !document.querySelector('#primaryBtn')?.disabled, status, { timeout: 12000 }),
      page.locator('#primaryBtn').click(),
    ]);
  };
  const waitRunningPort = async (port, label = `running port ${port}`) => waitUntil(async () => {
    const current = await uiState();
    return current.status === 'running' && current.port === port && (await probe(`http://127.0.0.1:${port}/`)).status === 200;
  }, { timeout: 12000, label });
  const clickLink = async (selector, expectedUrl, label) => {
    const before = (await testState()).opened.length;
    await page.locator(selector).click();
    await waitUntil(async () => (await testState()).opened.length === before + 1, { label });
    const result = await testState();
    return result.opened.at(-1) === expectedUrl;
  };

  // 1. Initial view, author credits, replaced link strip, and layout constraints.
  console.log('\n[1] Initial window, credits & visual layout');
  const initial = await uiState();
  check(initial.status === 'running', 'local service starts automatically');
  check(initial.port === 41731, 'default port is 41731');
  check(initial.launcherVersion === '1.2.0', 'launcher reports version 1.2.0');
  check(initial.upstream.version === '1.0.3', 'deployment manifest reports upstream map v1.0.3');
  check(initial.upstream.commit === 'dcf0e7e87e89793ce8ba7c2fa4d2e11be8b2d69c', 'map commit is pinned to the v1.0.3 release');
  check(initial.upstream.source === 'bundled', 'fresh installation starts from the bundled map');
  check(initial.update?.phase === 'latest' && initial.update.checkedAt > 0, 'startup automatically checks upstream and reports latest');
  const bootLog = await fs.readFile(path.join(testDataDir, 'logs', 'launcher.log'), 'utf8');
  check(bootLog.includes('Checking upstream updates (auto)'), 'startup log records the automatic update check');
  check((await text('#updateTitle')) === '地图已是最新版本 v1.0.3', 'update panel shows the latest-version state');
  check((await text('#updateAction')) === '重新检查', 'latest state offers a manual re-check');
  check(initial.author?.name === AUTHOR.name, 'state credits the original author as 五号（Hyperlayer）');
  check(initial.links?.github === AUTHOR.github && initial.links?.bilibili === AUTHOR.bilibili && initial.links?.online === AUTHOR.online, 'external link allowlist matches the author and online map');
  check((await text('#primaryLabel')) === '打开地图', 'primary action reads 打开地图 when ready');
  check((await text('#statusLabel')) === '运行中', 'status pill reads 运行中');
  check((await text('#versionValue')) === 'v1.0.3', 'card shows upstream map version');
  check((await text('#dataDirLabel')) === testDataDir, 'footer shows the active data directory');
  check((await text('.cover__footer')).includes(AUTHOR.name), 'cover credits the original author');
  check((await text('.workspace__footer')).includes(AUTHOR.name), 'footer credits the original author');
  check((await page.locator('#addressValue').count()) === 0 && (await page.locator('#copyBtn').count()) === 0, 'local host address row and copy button are removed');
  const bodyText = await page.locator('body').innerText();
  check(!bodyText.includes('127.0.0.1') && !bodyText.includes('本地访问地址'), 'main screen no longer displays the local host address');
  const resourceButtons = page.locator('.resource-links .resource-link');
  check((await resourceButtons.count()) === 3, 'three resource links replace the address row');
  check((await text('.resource-links [data-link="github"]')).replace(/\s+/g, ' ').includes('原作者 GitHub'), 'GitHub link names the original author');
  check((await text('.resource-links [data-link="github"]')).includes('github.com/Mercynuonuo'), 'GitHub URL is visible on the card');
  check((await text('.resource-links [data-link="bilibili"]')).includes('原作者 B站') && (await text('.resource-links [data-link="bilibili"]')).includes('space.bilibili.com/544927780'), 'Bilibili author link and URL are visible on the card');
  check((await text('.resource-links [data-link="online"]')).includes('在线网页') && (await text('.resource-links [data-link="online"]')).includes('gucia-library.pages.dev'), 'official online map link and URL are visible on the card');
  check((await page.locator('.resource-links [data-link="github"]').getAttribute('title')).includes(AUTHOR.github), 'GitHub button tooltip exposes the full URL');
  check((await page.locator('.resource-links [data-link="bilibili"]').getAttribute('title')).includes(AUTHOR.bilibili), 'Bilibili button tooltip exposes the full URL');

  const layout = await page.evaluate(async () => {
    await document.fonts.ready;
    const round = (n) => Math.round(n * 10) / 10;
    const rect = (selector) => {
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      return { x: round(r.x), y: round(r.y), w: round(r.width), h: round(r.height), bottom: round(r.bottom), right: round(r.right) };
    };
    const workspace = document.querySelector('.workspace');
    return {
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      body: { sw: document.body.scrollWidth, sh: document.body.scrollHeight },
      workspace: { scrollH: workspace.scrollHeight, clientH: workspace.clientHeight, scrollW: workspace.scrollWidth, clientW: workspace.clientWidth },
      card: rect('.service-card'), links: rect('.resource-links'), updatePanel: rect('#updatePanel'), updateAction: rect('#updateAction'), footer: rect('.workspace__footer'), primary: rect('#primaryBtn'), secondary: rect('#secondaryBtn'), hint: rect('#shortcutHint'),
      coverFooter: rect('.cover__footer'), art: rect('.cover__art'), h1: rect('.cover__intro h1'),
      h1Font: getComputedStyle(document.querySelector('.cover__intro h1')).fontFamily,
      h2Font: getComputedStyle(document.querySelector('#heroTitle')).fontFamily,
      fontsReady: {
        noto: document.fonts.check('600 56px "Noto Serif SC"', '白银之城'),
        inter: document.fonts.check('500 16px "Inter"', 'Local Desk'),
        cormorant: document.fonts.check('italic 500 32px "Cormorant Garamond"', 'Gucia Library'),
      },
      linkGeometry: [...document.querySelectorAll('.resource-link')].map((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: round(r.top), bottom: round(r.bottom), left: round(r.left), right: round(r.right), width: round(r.width), height: round(r.height),
          labelOverflow: el.querySelector('.resource-link__name').scrollWidth > el.querySelector('.resource-link__name').clientWidth + 1,
          valueOverflow: el.querySelector('.resource-link__value').scrollWidth > el.querySelector('.resource-link__value').clientWidth + 1,
        };
      }),
      textOverflow: [...document.querySelectorAll('.workspace button, .workspace p, .workspace h2, .workspace h3, .workspace h4, .cover h1')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.tagName}#${el.id}.${el.className}`),
    };
  });
  console.log('  viewport:', JSON.stringify(layout.viewport), 'card:', JSON.stringify(layout.card), 'links:', JSON.stringify(layout.links), 'updatePanel:', JSON.stringify(layout.updatePanel), 'footer:', JSON.stringify(layout.footer));
  check(layout.viewport.w >= 1000 && layout.viewport.h >= 680, 'window opens at a comfortable desktop size');
  check(layout.body.sw <= layout.viewport.w && layout.body.sh <= layout.viewport.h, 'no page-level overflow');
  check(layout.workspace.scrollH <= layout.workspace.clientH + 1, 'workspace content fits without a scrollbar at default size');
  check(layout.card.bottom < layout.updatePanel.y && layout.updatePanel.bottom < layout.footer.y, 'card, update panel, and footer do not overlap');
  check(layout.updateAction.right <= layout.updatePanel.right && layout.updateAction.x >= layout.updatePanel.x, 'update action sits inside the update panel');
  check(layout.links.bottom < layout.card.bottom && layout.links.h < 80, 'resource links sit neatly inside the card');
  check(layout.linkGeometry.length === 3 && Math.abs(layout.linkGeometry[0].top - layout.linkGeometry[2].top) < 1, 'resource links form a single tidy row');
  check(layout.linkGeometry.every((link) => !link.labelOverflow && !link.valueOverflow), 'all resource labels and URLs are fully legible at default size');
  check(layout.linkGeometry.every((link) => link.left >= layout.card.x && link.right <= layout.card.right), 'resource links do not spill outside the card');
  check(layout.hint.right <= layout.card.right, 'shortcut hint stays inside the card');
  check(layout.primary.right < layout.secondary.x, 'primary and secondary actions do not collide');
  check(layout.textOverflow.length === 0, `no clipped text in primary controls (${layout.textOverflow.join(', ') || 'none'})`);
  check(layout.fontsReady.noto && layout.fontsReady.inter && layout.fontsReady.cormorant, 'Inter, Noto Serif SC and Cormorant Garamond load offline');
  check(layout.h1Font.includes('Noto Serif SC') && layout.h2Font.includes('Noto Serif SC'), 'display headings use bundled Noto Serif SC');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-home.png') });

  // 2. External resource links and local map opening.
  console.log('\n[2] Author links, online map & local map opening');
  check(await clickLink('.resource-links [data-link="github"]', AUTHOR.github, 'GitHub link'), '原作者 GitHub opens https://github.com/Mercynuonuo');
  check(await clickLink('.resource-links [data-link="bilibili"]', AUTHOR.bilibili, 'Bilibili link'), '原作者 B站 opens https://space.bilibili.com/544927780');
  check(await clickLink('.resource-links [data-link="online"]', AUTHOR.online, 'online map link'), '在线网页 opens https://gucia-library.pages.dev/');
  await clickPrimaryAndWait('running');
  const afterOpen = await testState();
  check(afterOpen.opened.at(-1) === 'http://127.0.0.1:41731/', 'clicking 打开地图 opens the localhost URL in the default browser');
  await toastIncludes('已在地图中打开');
  check(true, 'success toast confirms the local launch');

  // 3. Actual map application in a separate, fresh headless Edge profile.
  console.log('\n[3] Real map in Microsoft Edge');
  const homeProbe = await probe('http://127.0.0.1:41731/');
  check(homeProbe.status === 200 && /text\/html/.test(homeProbe.headers.get('content-type')), 'local server responds with HTML');
  check(homeProbe.headers.get('x-frame-options') === 'DENY' && /frame-ancestors 'none'/.test(homeProbe.headers.get('content-security-policy')), 'security headers mirror the upstream hosting config');
  const browser = await chromium.launch({ executablePath: edgePath, headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const mapPage = await context.newPage();
    const mapErrors = [];
    const badResponses = [];
    mapPage.on('pageerror', (error) => mapErrors.push(error.message));
    mapPage.on('console', (message) => { if (message.type() === 'error') mapErrors.push(`[console] ${message.text()}`); });
    mapPage.on('response', (response) => { if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`); });
    await mapPage.goto('http://127.0.0.1:41731/', { waitUntil: 'load', timeout: 60000 });
    await mapPage.waitForTimeout(3200);
    const mapInfo = await mapPage.evaluate(() => {
      const visibleImages = [...document.images].filter((img) => {
        if (img.closest('[hidden], template, dialog:not([open])')) return false;
        const style = getComputedStyle(img);
        const rect = img.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 1 && rect.height > 1;
      });
      const mapLayer = document.querySelector('#map img.leaflet-image-layer');
      return {
        title: document.title,
        text: document.body.innerText,
        markers: document.querySelectorAll('.leaflet-marker-icon').length,
        mapLayerLoaded: Boolean(mapLayer && mapLayer.complete && mapLayer.naturalWidth > 500),
        mapLayerSize: mapLayer ? `${mapLayer.naturalWidth}x${mapLayer.naturalHeight}` : null,
        brokenVisibleImages: visibleImages.filter((img) => img.complete && img.naturalWidth === 0).length,
        visibleImageCount: visibleImages.length,
        viewport: { w: innerWidth, h: innerHeight },
      };
    });
    check(mapInfo.title === 'Gucia Library', 'map document title is Gucia Library');
    check(mapInfo.markers > 5, `interactive map markers render (${mapInfo.markers} visible at first view)`);
    check(mapInfo.mapLayerLoaded, `upstream base map layer renders (${mapInfo.mapLayerSize})`);
    check(mapInfo.brokenVisibleImages === 0, `no broken visible images in the initial map view (${mapInfo.visibleImageCount} visible checked)`);
    check(badResponses.length === 0, `no failed/4xx/5xx asset requests (${badResponses.slice(0, 3).join('; ') || 'none'})`);
    check(mapErrors.length === 0, `no JavaScript errors in the map (${mapErrors.slice(0, 2).join('; ') || 'none'})`);
    console.log('  map text sample:', mapInfo.text.replace(/\s+/g, ' ').slice(0, 130));
    await mapPage.screenshot({ path: path.join(shotsDir, 'map-home.png') });

    // Reload to confirm browser storage and all refreshed assets are stable.
    await mapPage.reload({ waitUntil: 'load', timeout: 60000 });
    await mapPage.waitForTimeout(1200);
    check((await mapPage.title()) === 'Gucia Library' && (await mapPage.locator('.leaflet-marker-icon').count()) > 5, 'map reloads cleanly from the local server');
  } finally {
    await browser.close();
  }

  // 4. Stop, start-and-open, start-only state transitions.
  console.log('\n[4] Start / stop state transitions');
  await clickSecondaryAndWait('stopped');
  check((await text('#primaryLabel')) === '启动并打开地图', 'stopped state changes primary action');
  check((await text('#secondaryLabel')) === '仅启动服务', 'stopped state offers start-only secondary action');
  check((await probe('http://127.0.0.1:41731/')).status === 0, 'stopped service no longer accepts connections');
  await toastIncludes('本地服务已停止');

  const openedBeforeRestart = (await testState()).opened.length;
  await clickPrimaryAndWait('running');
  check((await probe('http://127.0.0.1:41731/')).status === 200, 'open-map from stopped state restarts the server');
  check((await testState()).opened.at(-1) === 'http://127.0.0.1:41731/' && (await testState()).opened.length === openedBeforeRestart + 1, 'open-map from stopped state also opens the browser');
  check((await text('#primaryLabel')) === '打开地图', 'primary action returns to 打开地图');

  await clickSecondaryAndWait('stopped');
  await clickSecondaryAndWait('running');
  check((await probe('http://127.0.0.1:41731/')).status === 200, 'start-only brings the service back');
  check((await testState()).opened.length === openedBeforeRestart + 1, 'start-only does not open the browser');
  check((await text('#primaryLabel')) === '打开地图' && (await text('#secondaryLabel')) === '停止服务', 'running labels are restored after start-only');

  // 5. Help dialog, author credits, and secondary actions.
  console.log('\n[5] Help dialog, author credits, external links, data folder');
  await page.locator('#helpBtn').click();
  await page.locator('#helpDialog').waitFor({ state: 'visible' });
  await page.waitForTimeout(320);
  const helpCard = await page.locator('#helpDialog .dialog-card').evaluate((el) => ({ scrollH: el.scrollHeight, clientH: el.clientHeight, rect: el.getBoundingClientRect().toJSON() }));
  console.log('  help card:', JSON.stringify(helpCard));
  check(helpCard.scrollH <= helpCard.clientH + 1, 'help dialog fits without internal scrolling at default size');
  check((await text('#helpDialog')).includes('关闭窗口不等于退出服务'), 'help explains tray behaviour');
  check((await text('#helpDialog')).includes(`地图原作者：${AUTHOR.name}`), 'help dialog credits the original author');
  check((await page.locator('.help-author [data-link]').count()) === 4, 'help provides GitHub, Bilibili, online map and repository links');
  check((await text('#helpMeta')).includes('v1.0.3') && (await text('#helpMeta')).includes('dcf0e7e87e') && (await text('#helpMeta')).includes('v1.2.0'), 'help shows map version, commit and launcher version');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-help.png') });
  check(await clickLink('#helpDialog .help-author [data-link="repository"]', AUTHOR.repository, 'repository link'), 'help link opens the official project repository');
  await page.locator('#openDataDirBtn').click();
  await waitUntil(async () => (await testState()).paths.at(-1) === testDataDir, { label: 'data folder open' });
  check(true, 'open data directory targets the active data directory');
  await page.locator('#helpDialog .dialog-footer [data-close]').click();
  await page.locator('#helpDialog').waitFor({ state: 'hidden' });

  // 6. Settings: validation, live port change, and rollback on conflict.
  console.log('\n[6] Settings, validation & port conflict rollback');
  await page.locator('#settingsBtn').click();
  await page.locator('#settingsDialog').waitFor({ state: 'visible' });
  await page.waitForTimeout(320);
  const settingsCard = await page.locator('#settingsDialog .dialog-card').evaluate((el) => ({ scrollH: el.scrollHeight, clientH: el.clientHeight, rect: el.getBoundingClientRect().toJSON() }));
  console.log('  settings card:', JSON.stringify(settingsCard));
  check(settingsCard.scrollH <= settingsCard.clientH + 1, 'settings dialog fits without internal scrolling');
  check((await page.locator('#portInput').inputValue()) === '41731', 'settings loads the current port');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-settings.png') });

  await page.locator('#portInput').fill('80');
  await page.locator('#savePortBtn').click();
  await page.locator('#portError').waitFor({ state: 'visible' });
  check((await text('#portError')).includes('1024'), 'client validation rejects ports below 1024 with an explanation');
  check(await page.locator('#settingsDialog').evaluate((el) => el.open), 'dialog stays open after invalid input');
  await page.locator('#portInput').fill('abc');
  await page.locator('#savePortBtn').click();
  check((await text('#portError')).includes('数字'), 'client validation rejects non-numeric input');

  const alternatePort = await getFreePort();
  await page.locator('#portInput').fill(String(alternatePort));
  await page.locator('#savePortBtn').click();
  await page.locator('#settingsDialog').waitFor({ state: 'hidden', timeout: 12000 });
  await waitRunningPort(alternatePort);
  const changed = await uiState();
  check(changed.status === 'running' && changed.port === alternatePort, `save & restart moves the service to ${alternatePort}`);
  check((await probe(changed.url)).status === 200, 'new port responds over HTTP');
  check((await probe('http://127.0.0.1:41731/')).status === 0, 'old port is released after the change');
  const savedConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
  check(savedConfig.port === alternatePort, 'config.json persists the new port inside the active data directory');
  await toastIncludes(`已切换到端口 ${alternatePort}`);
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(shotsDir, 'launcher-running-alt.png') });

  // Restore default port before testing conflict rollback.
  await page.locator('#settingsBtn').click();
  await page.locator('#settingsDialog').waitFor({ state: 'visible' });
  await page.locator('#portInput').fill('41731');
  await page.locator('#savePortBtn').click();
  await page.locator('#settingsDialog').waitFor({ state: 'hidden', timeout: 12000 });
  await waitRunningPort(41731);
  check((await uiState()).port === 41731 && (await probe('http://127.0.0.1:41731/')).status === 200, 'default port restored and running');

  const occupied = await occupyPort();
  blocker = occupied.blocker;
  await page.locator('#settingsBtn').click();
  await page.locator('#settingsDialog').waitFor({ state: 'visible' });
  await page.locator('#portInput').fill(String(occupied.port));
  await page.locator('#savePortBtn').click();
  await page.locator('#portError').waitFor({ state: 'visible', timeout: 12000 });
  const conflictMessage = await text('#portError');
  check(conflictMessage.includes('已被占用'), 'occupied port produces a clear, actionable error');
  check(await page.locator('#settingsDialog').evaluate((el) => el.open), 'settings dialog remains open when the new port fails');
  const rolledBack = await uiState();
  check(rolledBack.status === 'running' && rolledBack.port === 41731, 'failed port change rolls back to the previous working port');
  check((await probe('http://127.0.0.1:41731/')).status === 200, 'rolled-back service is actually reachable');
  const rolledConfig = JSON.parse(await fs.readFile(configPath, 'utf8'));
  check(rolledConfig.port === 41731, 'config.json is rolled back with the failed change');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-port-error.png') });
  await page.locator('#settingsDialog .dialog-footer [data-close]').click();
  await page.locator('#settingsDialog').waitFor({ state: 'hidden' });
  await new Promise((resolve) => blocker.close(resolve));
  blocker = null;

  // 6b. Compact layout: the window is resizable down to 900×600.
  console.log('\n[6b] Compact layout at minimum window size');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 600));
  await page.waitForTimeout(450);
  const compact = await page.evaluate(() => {
    const rect = (selector) => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const workspace = document.querySelector('.workspace');
    return {
      viewport: { w: innerWidth, h: innerHeight },
      workspace: { scrollH: workspace.scrollHeight, clientH: workspace.clientHeight, scrollW: workspace.scrollWidth, clientW: workspace.clientWidth },
      card: rect('.service-card'), links: rect('.resource-links'), updatePanel: rect('#updatePanel'), updateAction: rect('#updateAction'), footer: rect('.workspace__footer'),
      art: rect('.cover__art'), coverFooter: rect('.cover__footer'), subtitle: rect('.cover__subtitle'),
      linkLabelsClipped: [...document.querySelectorAll('.resource-link__name')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
      outside: [...document.querySelectorAll('.workspace button, .workspace h2, .workspace p, .workspace h4, .cover h1, .cover footer')]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1);
        }).map((el) => `${el.tagName}#${el.id}.${el.className}`),
    };
  });
  console.log('  compact:', JSON.stringify(compact));
  check(compact.workspace.scrollW <= compact.workspace.clientW && compact.outside.length === 0, 'no horizontal overflow at 900×600');
  check(compact.workspace.scrollH <= compact.workspace.clientH + 1, 'workspace still fits vertically at minimum size');
  check(compact.card.bottom < compact.updatePanel.top && compact.updatePanel.bottom < compact.footer.top, 'compact card, update panel and footer do not overlap');
  check(compact.updateAction.left >= compact.updatePanel.left && compact.updateAction.right <= compact.updatePanel.right, 'compact update action stays inside the panel');
  check(compact.links.bottom < compact.card.bottom && compact.linkLabelsClipped === 0, 'compact resource links remain inside the card and readable');
  check(compact.subtitle.bottom < compact.art.top && compact.art.bottom < compact.coverFooter.top, 'compact cover art sits between subtitle and footer');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-compact.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 700));
  await page.waitForTimeout(450);

  // 7. Close-to-tray while running.
  console.log('\n[7] Close-to-tray & clean exit');
  await page.locator('#closeBtn').click();
  await waitUntil(async () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((win) => !win.isVisible())), { label: 'window hidden on close' });
  check(true, 'closing the window while running hides it instead of quitting');
  await delay(350);
  check((await probe('http://127.0.0.1:41731/')).status === 200, 'service remains reachable after the window is hidden');
  await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    window.show();
    window.focus();
  });
  await page.waitForTimeout(350);
  check(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), 'launcher window can be brought back');

  // 7b. One-click upstream map update with automatic mirror fallback.
  console.log('\n[7b] Upstream map update & automatic mirror fallback');
  mockMode = 'update';
  await page.locator('#updateAction').click();
  await page.waitForFunction(() => document.querySelector('#updatePanel')?.dataset.phase === 'available', null, { timeout: 10000 });
  check((await text('#updateTitle')) === '上游发布新版 v1.0.4', 'manual check finds the newer upstream release');
  check(await page.locator('#updateBadge').isVisible(), 'new-version badge is shown when an update is available');
  check((await text('#updateAction')) === '立即更新', 'available state offers an immediate update action');
  check((await text('#versionValue')) === 'v1.0.3', 'active map stays on v1.0.3 until the update is installed');
  check((await text('#updateText')).includes('安装包') && (await text('#updateText')).includes('3 个下载源自动切换'), 'available state shows the installer size and built-in mirror count');
  await toastIncludes('发现新版 v1.0.4');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-update-available.png') });

  const mockBefore = mockRequests.length;
  await page.locator('#updateAction').click();
  await page.waitForFunction(() => document.querySelector('#updatePanel')?.dataset.phase === 'ready', null, { timeout: 20000 });
  await page.waitForTimeout(250);
  const updated = await uiState();
  check(updated.upstream.version === '1.0.4' && updated.upstream.source === 'downloaded', 'state switches the active map to downloaded v1.0.4');
  check(updated.update.lastUpdated?.mirror === '镜像 C', 'update falls back A → B → C and reports the working mirror');
  check(updated.update.attempts.length === 3 && updated.update.attempts[0].result.startsWith('失败') && updated.update.attempts[1].result.startsWith('失败') && updated.update.attempts[2].result === '成功', 'dead and corrupt mirrors are skipped automatically');
  check((await text('#versionValue')) === 'v1.0.4', 'card shows the updated map version');
  check((await text('#updateTitle')) === '已更新到 v1.0.4', 'update panel confirms the finished update');
  check((await text('#updateText')).includes('镜像 C') && (await text('#updateText')).includes('重新打开地图'), 'update panel explains which mirror delivered the verified package');
  check(await page.locator('#updateProgress').isHidden(), 'progress bar hides after the update completes');
  const updatedIndex = await (await fetch('http://127.0.0.1:41731/index.html')).text();
  const updatedData = await (await fetch('http://127.0.0.1:41731/data.js')).text();
  check(updatedIndex.includes('fixture-v1.0.4') && updatedData.includes('fixture-v1.0.4'), 'local server now serves the new map from the update directory');
  const stateRecord = JSON.parse(await fs.readFile(path.join(testDataDir, 'map-state.json'), 'utf8'));
  check(stateRecord.tag === 'v1.0.4' && stateRecord.sha256 === mockZipSha256 && stateRecord.mirror === '镜像 C', 'installed map state persists version, checksum and mirror');
  const mockUsed = mockRequests.slice(mockBefore);
  check(mockUsed.some((entry) => entry.startsWith('/mirror-a/')) && mockUsed.some((entry) => entry.startsWith('/mirror-b/')) && mockUsed.some((entry) => entry.startsWith('/mirror-c/')), 'all three mirrors were actually contacted during fallback');
  await toastIncludes('已更新到 v1.0.4');
  await page.screenshot({ path: path.join(shotsDir, 'launcher-updated.png') });

  // 8. Stop service, then closing the window should exit the app.
  await clickSecondaryAndWait('stopped');
  check((await probe('http://127.0.0.1:41731/')).status === 0, 'service stopped before final exit');
  const processHandle = app.process();
  await page.locator('#closeBtn').click().catch(() => {});
  const exited = await waitUntil(async () => processHandle.exitCode !== null || processHandle.signalCode !== null, { timeout: 10000, label: 'launcher process exit' }).catch(() => false);
  check(Boolean(exited), 'closing the window with service stopped exits the launcher process');
  if (exited) app = null;
  else await app.close().catch(() => {});

  check(consoleErrors.length === 0, `launcher console has no errors (${consoleErrors.slice(0, 2).join('; ') || 'none'})`);
  check(pageErrors.length === 0, `launcher page has no uncaught exceptions (${pageErrors.slice(0, 2).join('; ') || 'none'})`);

  // 9. Port auto-adaptation for other people's machines.
  console.log('\n[9] Automatic port adaptation when 41731 is occupied');
  blocker = (await occupyPort(41731)).blocker;
  let secondBlockedPort = null;
  try {
    blocker2 = (await occupyPort(41732)).blocker;
    secondBlockedPort = 41732;
  } catch {
    blocker2 = null;
  }
  app = await electron.launch({
    executablePath: electronPath,
    args: launchArgs,
    env: launchEnv,
    timeout: 30000,
  });
  const autoPage = await app.firstWindow();
  const autoErrors = [];
  autoPage.on('pageerror', (error) => autoErrors.push(error.message));
  await autoPage.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true', null, { timeout: 20000 });
  await autoPage.waitForFunction(() => document.querySelector('#app')?.dataset.status === 'running', null, { timeout: 12000 });
  await autoPage.waitForFunction(() => document.querySelector('#updatePanel')?.dataset.phase === 'latest', null, { timeout: 10000 });
  await autoPage.waitForTimeout(400);
  const adapted = await autoPage.evaluate(() => window.gucia.getState());
  const autoText = async (selector) => (await autoPage.locator(selector).innerText()).trim();
  check(adapted.status === 'running' && adapted.port !== 41731 && adapted.port !== secondBlockedPort, `occupied default port is bypassed automatically (selected ${adapted.port})`);
  check(Number.isInteger(adapted.port) && adapted.port >= 1024 && adapted.port <= 65535, 'auto-selected port is a valid high port');
  check(adapted.configuredPort === adapted.port, 'auto-selected port becomes the remembered port');
  check(adapted.autoPort?.from === 41731 && adapted.autoPort?.to === adapted.port, 'state records the automatic port change');
  check(adapted.upstream.version === '1.0.4' && adapted.upstream.source === 'downloaded', 'relaunch keeps the downloaded v1.0.4 map active');
  check(adapted.update?.phase === 'latest', 'relaunch auto-checks upstream against the updated map');
  const autoMessage = await autoText('#statusMessage');
  check(autoMessage.includes(String(adapted.port)) && autoMessage.includes('自动改用') && autoMessage.includes('并保存'), 'UI explains the automatic port change and persistence');
  check((await autoText('#statusLabel')) === '运行中' && (await autoText('#primaryLabel')) === '打开地图', 'launcher is fully usable immediately after auto adaptation');
  check((await probe(adapted.url)).status === 200, 'auto-selected port serves the map');
  const autoLayout = await autoPage.evaluate(() => {
    const card = document.querySelector('.service-card').getBoundingClientRect();
    const updatePanel = document.querySelector('#updatePanel').getBoundingClientRect();
    const workspace = document.querySelector('.workspace');
    return { cardBottom: card.bottom, updatePanelTop: updatePanel.top, workspaceScrollH: workspace.scrollHeight, workspaceClientH: workspace.clientHeight, messageLines: Math.round(document.querySelector('#statusMessage').getBoundingClientRect().height / parseFloat(getComputedStyle(document.querySelector('#statusMessage')).lineHeight)) };
  });
  check(autoLayout.workspaceScrollH <= autoLayout.workspaceClientH + 1 && autoLayout.cardBottom < autoLayout.updatePanelTop, 'auto-port notice fits without overlap or scrollbar at default size');
  check(autoLayout.messageLines <= 2, `auto-port notice stays concise (${autoLayout.messageLines} line(s))`);
  check(JSON.parse(await fs.readFile(configPath, 'utf8')).port === adapted.port, 'auto-selected port is saved to config for this machine');
  check((await autoPage.locator('#addressValue').count()) === 0, 'adapted running screen still omits the local address row');
  await autoPage.screenshot({ path: path.join(shotsDir, 'launcher-auto-port.png') });
  await autoPage.locator('#secondaryBtn').click();
  await autoPage.waitForFunction(() => document.querySelector('#app')?.dataset.status === 'stopped', null, { timeout: 12000 });
  const autoProcess = app.process();
  await autoPage.locator('#closeBtn').click().catch(() => {});
  const autoExited = await waitUntil(async () => autoProcess.exitCode !== null || autoProcess.signalCode !== null, { timeout: 10000, label: 'auto-port launcher exit' }).catch(() => false);
  if (autoExited) app = null;
  else await app.close().catch(() => {});
  check(Boolean(autoExited), 'launcher exits cleanly after the auto-adaptation run');

  // 10. Relaunch: the saved fallback port is reused for a stable save origin.
  console.log('\n[10] Saved fallback port is reused on next launch');
  app = await electron.launch({
    executablePath: electronPath,
    args: launchArgs,
    env: launchEnv,
    timeout: 30000,
  });
  const relaunchPage = await app.firstWindow();
  const relaunchErrors = [];
  relaunchPage.on('pageerror', (error) => relaunchErrors.push(error.message));
  await relaunchPage.waitForFunction(() => document.querySelector('#app')?.dataset.ready === 'true', null, { timeout: 20000 });
  await relaunchPage.waitForFunction(() => document.querySelector('#app')?.dataset.status === 'running', null, { timeout: 12000 });
  await relaunchPage.waitForFunction(() => document.querySelector('#updatePanel')?.dataset.phase === 'latest', null, { timeout: 10000 });
  await relaunchPage.waitForTimeout(300);
  const relaunched = await relaunchPage.evaluate(() => window.gucia.getState());
  check(relaunched.status === 'running' && relaunched.port === adapted.port, `next launch reuses saved port ${adapted.port}`);
  check(relaunched.autoPort === null, 'no further port switch is needed on relaunch');
  check((await relaunchPage.locator('#statusMessage').innerText()).includes('运行正常'), 'normal status message returns when the saved port is free');
  check((await probe(relaunched.url)).status === 200, 'remembered port serves the map on relaunch');
  check(relaunched.upstream.version === '1.0.4' && relaunched.upstream.source === 'downloaded' && relaunched.update?.phase === 'latest', 'relaunch keeps v1.0.4 active and automatic update check reports latest');
  check((await (await fetch(`${relaunched.url}data.js`)).text()).includes('fixture-v1.0.4'), 'remembered port continues serving the updated map');
  for (const openBlocker of [blocker, blocker2]) {
    if (openBlocker) await new Promise((resolve) => openBlocker.close(resolve));
  }
  blocker = null;
  blocker2 = null;

  await relaunchPage.locator('#settingsBtn').click();
  await relaunchPage.locator('#settingsDialog').waitFor({ state: 'visible' });
  await relaunchPage.locator('#portInput').fill('41731');
  await relaunchPage.locator('#savePortBtn').click();
  await relaunchPage.locator('#settingsDialog').waitFor({ state: 'hidden', timeout: 12000 });
  await waitUntil(async () => {
    const current = await relaunchPage.evaluate(() => window.gucia.getState());
    return current.status === 'running' && current.port === 41731 && (await probe('http://127.0.0.1:41731/')).status === 200;
  }, { label: 'return to default port after auto adaptation' });
  check(JSON.parse(await fs.readFile(configPath, 'utf8')).port === 41731, 'port can be returned to the default once it is free');
  await relaunchPage.locator('#secondaryBtn').click();
  await relaunchPage.waitForFunction(() => document.querySelector('#app')?.dataset.status === 'stopped', null, { timeout: 12000 });
  const relaunchProcess = app.process();
  await relaunchPage.locator('#closeBtn').click().catch(() => {});
  const relaunchExited = await waitUntil(async () => relaunchProcess.exitCode !== null || relaunchProcess.signalCode !== null, { timeout: 10000, label: 'relaunch exit' }).catch(() => false);
  if (relaunchExited) app = null;
  else await app.close().catch(() => {});
  check(Boolean(relaunchExited), 'relaunch exits cleanly after stopping');
  check(autoErrors.length === 0 && relaunchErrors.length === 0, 'auto-port flows have no uncaught renderer exceptions');
  check(JSON.parse(await fs.readFile(configPath, 'utf8')).port === 41731, 'final persisted config is the default port');
} catch (error) {
  failures.push(error.stack || String(error));
  console.error('\nE2E aborted:', error.stack || error);
} finally {
  if (blocker) await new Promise((resolve) => blocker.close(resolve)).catch(() => {});
  if (blocker2) await new Promise((resolve) => blocker2.close(resolve)).catch(() => {});
  if (app) await app.close().catch(() => {});
  mockServer.closeAllConnections?.();
  await new Promise((resolve) => mockServer.close(resolve)).catch(() => {});
  await delay(300);
  await fs.rm(testDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 }).catch(() => {});
  if (failures.length > 0) {
    console.error(`\nE2E FAILED: ${failures.length} problem(s).`);
    process.exitCode = 1;
  } else {
    console.log('\nE2E PASSED — launcher, author links, local server, settings and map all verified.');
  }
}
