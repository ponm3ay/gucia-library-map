'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');
const { StaticServer } = require('./server');
const { DEFAULT_PORT, normalizePort, loadConfig, saveConfig, nextPortCandidates } = require('./config');
const { MapUpdater } = require('./updater');

const AUTHOR_NAME = '五号（Hyperlayer）';
const EXTERNAL_LINKS = Object.freeze({
  github: 'https://github.com/Mercynuonuo',
  bilibili: 'https://space.bilibili.com/544927780',
  online: 'https://gucia-library.pages.dev/',
  repository: 'https://github.com/Mercynuonuo/gucia-library-map',
});
const DEV_ROOT = path.resolve(__dirname, '..', '..');
const INSTALL_ROOT = app.isPackaged ? path.dirname(process.execPath) : DEV_ROOT;
const RESOURCE_ROOT = app.isPackaged ? process.resourcesPath : DEV_ROOT;
const APP_DIR = app.isPackaged ? path.join(RESOURCE_ROOT, 'gucia-app') : path.join(DEV_ROOT, 'app');
const DATA_DIR = process.env.GUCIA_DATA_DIR
  ? path.resolve(process.env.GUCIA_DATA_DIR)
  : app.isPackaged
    ? path.join(app.getPath('appData'), 'GuciaLibrary')
    : path.join(DEV_ROOT, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const LOG_PATH = path.join(LOG_DIR, 'launcher.log');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const DEPLOYMENT_PATH = app.isPackaged ? path.join(RESOURCE_ROOT, 'deployment.json') : path.join(DEV_ROOT, 'deployment.json');
const RENDERER_PATH = path.join(__dirname, 'renderer', 'index.html');
const ASSET_DIR = path.join(__dirname, 'renderer', 'assets');

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'electron'), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'crashes'), { recursive: true });
app.setPath('userData', path.join(DATA_DIR, 'electron'));
app.setPath('crashDumps', path.join(DATA_DIR, 'crashes'));

let mainWindow = null;
let tray = null;
let trayBalloonShown = false;
let isQuitting = false;
let quitInProgress = false;
let config = { port: DEFAULT_PORT };
let status = 'stopped';
let lastError = null;
let runningSince = null;
let startPromise = null;
let hasShownWindow = false;
let autoPort = null;

const deployment = readDeploymentInfo();
const bundledMapInfo = {
  tag: deployment.upstream?.tag || null,
  version: deployment.upstream?.version || null,
  commit: deployment.upstream?.commit || null,
  sha256: deployment.upstream?.sha256 || null,
};

function createUpdater() {
  const options = {
    bundledDir: APP_DIR,
    dataDir: DATA_DIR,
    bundledInfo: bundledMapInfo,
    log,
  };
  // Automated tests point the updater at a local HTTP fixture (metadata + three mirrors).
  const testBase = process.env.GUCIA_UPDATE_TEST_BASE;
  if (testBase) {
    const base = testBase.replace(/\/+$/, '');
    options.apiEndpoints = [`${base}/api/latest`];
    options.mirrors = [
      { id: 'mirror-a', label: '镜像 A', prefix: `${base}/mirror-a/` },
      { id: 'mirror-b', label: '镜像 B', prefix: `${base}/mirror-b/` },
      { id: 'mirror-c', label: '镜像 C', prefix: `${base}/mirror-c/` },
    ];
    options.apiTimeoutMs = 5000;
    options.stallTimeoutMs = 4000;
  }
  return new MapUpdater(options);
}

const updater = createUpdater();
const UPDATE_RECHECK_MS = 30 * 60 * 1000;

function refreshUpdatesIfStale() {
  if (updater.isBusy()) return;
  if (Date.now() - updater.lastCheckedAt < UPDATE_RECHECK_MS) return;
  updater.check({ trigger: 'auto-refresh' }).catch((error) => log('WARN', `Automatic update refresh failed: ${error.message}`));
}

const server = new StaticServer({ rootDir: updater.getActive().dir });
server.onRequestError = (error) => log('WARN', `Static server: ${error.message}`);
updater.activate = (dir) => server.setRoot(dir);
updater.onChange = () => broadcastState();

function log(level, message) {
  try {
    const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
    fs.appendFileSync(LOG_PATH, line, 'utf8');
  } catch {
    // Logging must never prevent the launcher from working.
  }
}

function rotateLogIfNeeded() {
  try {
    const stat = fs.statSync(LOG_PATH);
    if (stat.size > 1024 * 1024) {
      fs.renameSync(LOG_PATH, `${LOG_PATH}.old`);
    }
  } catch {
    // No log file yet.
  }
}

function readDeploymentInfo() {
  try {
    return JSON.parse(fs.readFileSync(DEPLOYMENT_PATH, 'utf8'));
  } catch {
    return {};
  }
}

function currentUrl() {
  return `http://127.0.0.1:${server.port ?? config.port}/`;
}

function getState() {
  const upstream = deployment.upstream || {};
  const active = updater.getActive();
  const commit = active.source === 'downloaded' ? active.commit || null : active.commit || upstream.commit || null;
  return {
    status,
    error: lastError,
    port: server.port ?? config.port,
    configuredPort: config.port,
    url: currentUrl(),
    autoPort,
    runningSince,
    startedAt: deployment.deployedAt || null,
    upstream: {
      version: active.version || upstream.version || null,
      tag: active.tag || upstream.tag || null,
      commit,
      source: active.source,
      installedAt: active.installedAt || null,
      mirror: active.mirror || null,
    },
    update: updater.snapshot(),
    launcherVersion: app.getVersion(),
    author: { name: AUTHOR_NAME },
    links: EXTERNAL_LINKS,
    rootDir: INSTALL_ROOT,
    dataDir: DATA_DIR,
    logPath: LOG_PATH,
    upstreamUrl: EXTERNAL_LINKS.repository,
  };
}

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('launcher:state', getState());
}

function setStatus(nextStatus, error = null) {
  status = nextStatus;
  lastError = error;
  updateTrayMenu();
  broadcastState();
}

function updateTrayMenu() {
  if (!tray) return;
  const hasService = Boolean(server.server);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开启动台', click: showWindow },
      {
        label: hasService ? '在地图中继续' : '启动并打开地图',
        enabled: status !== 'starting',
        click: async () => {
          const result = await openMap();
          if (!result.opened && result.state?.error) {
            showWindow();
          }
        },
      },
      { type: 'separator' },
      {
        label: '停止本地服务',
        enabled: hasService && status !== 'starting',
        click: () => stopService(),
      },
      { label: '退出 Gucia Library', click: quitApp },
    ]),
  );
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  refreshUpdatesIfStale();
}

function friendlyStartError(error, port) {
  if (error?.code === 'EADDRINUSE') {
    return `端口 ${port} 已被占用。请关闭占用该端口的程序，或在「服务设置」中换一个端口。`;
  }
  if (error?.code === 'EACCES') {
    return `没有权限使用端口 ${port}，请在「服务设置」中换一个更大的端口。`;
  }
  if (error?.code === 'APP_MISSING') return error.message;
  return `本地服务启动失败：${error?.message || '未知错误'}`;
}

function isPortUnavailable(error) {
  return error?.code === 'EADDRINUSE' || error?.code === 'EACCES';
}

async function startOnAvailablePort(preferredPort, { allowFallback = true } = {}) {
  try {
    return { port: await server.start(preferredPort), previousPort: null };
  } catch (error) {
    if (!allowFallback || !isPortUnavailable(error)) throw error;
    const originalError = error;
    for (const candidate of nextPortCandidates(preferredPort)) {
      try {
        return { port: await server.start(candidate), previousPort: preferredPort };
      } catch (candidateError) {
        if (!isPortUnavailable(candidateError)) throw candidateError;
      }
    }
    // Every nearby port is taken: let the OS choose any free high port as a last resort.
    try {
      return { port: await server.start(0), previousPort: preferredPort };
    } catch {
      throw originalError;
    }
  }
}

async function startService(port = config.port, { allowFallback = true } = {}) {
  if (startPromise) return startPromise;
  if (server.server && status === 'running') return getState();

  startPromise = (async () => {
    setStatus('starting');
    try {
      const { port: actualPort, previousPort } = await startOnAvailablePort(port, { allowFallback });
      runningSince = Date.now();
      if (previousPort !== null) {
        autoPort = { from: previousPort, to: actualPort };
        config = { port: actualPort };
        try {
          config = saveConfig(CONFIG_PATH, config);
        } catch (saveError) {
          log('WARN', `Port was auto-selected, but could not be saved: ${saveError.message}`);
        }
        log('WARN', `Port ${previousPort} unavailable; automatically selected ${actualPort}.`);
      } else {
        autoPort = null;
      }
      setStatus('running');
      log('INFO', `Serving ${updater.getActive().dir} at http://127.0.0.1:${actualPort}/`);
    } catch (error) {
      runningSince = null;
      const message = friendlyStartError(error, port);
      setStatus('error', message);
      log('ERROR', `Could not start server on port ${port}: ${error?.code || ''} ${error?.message || error}`);
    }
    return getState();
  })();

  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

async function stopService() {
  if (startPromise) await startPromise.catch(() => {});
  if (!server.server) {
    if (status !== 'error') setStatus('stopped');
    runningSince = null;
    return getState();
  }
  try {
    await server.stop();
    log('INFO', 'Local server stopped.');
  } catch (error) {
    log('WARN', `Error while stopping server: ${error.message}`);
  }
  runningSince = null;
  setStatus('stopped');
  return getState();
}

async function openMap() {
  let state = await startService(config.port);
  if (state.status !== 'running') return { state, opened: false };
  try {
    await shell.openExternal(state.url);
    state = { ...state, opened: true };
    log('INFO', `Opened map in default browser: ${state.url}`);
    return { state, opened: true };
  } catch (error) {
    log('ERROR', `Could not open browser: ${error.message}`);
    return { state, opened: false, openError: `无法打开浏览器：${error.message}` };
  }
}

async function changePort(rawPort) {
  if (status === 'starting') throw new Error('服务正在启动，请稍候再试。');
  const nextPort = normalizePort(rawPort);
  const previousPort = config.port;
  if (nextPort === previousPort) {
    if (status === 'running' || status === 'stopped' || status === 'starting') return getState();
    return startService(previousPort, { allowFallback: false });
  }

  const wasRunning = Boolean(server.server) || status === 'running';
  const shouldRun = wasRunning || status === 'error';
  if (wasRunning) await stopService();
  autoPort = null;

  try {
    config = saveConfig(CONFIG_PATH, { port: nextPort });
    log('INFO', `Saved port setting: ${nextPort}`);
  } catch (error) {
    log('ERROR', `Could not save config: ${error.message}`);
    if (wasRunning) await startService(previousPort, { allowFallback: false });
    throw new Error(`无法保存设置：${error.message}`);
  }

  if (!shouldRun) {
    setStatus('stopped');
    return getState();
  }

  const started = await startService(nextPort, { allowFallback: false });
  if (started.status === 'running') return getState();

  // A failed port change must not strand the user without the working map service.
  const portError = started.error || `端口 ${nextPort} 无法使用。`;
  config = saveConfig(CONFIG_PATH, { port: previousPort });
  await startService(previousPort, { allowFallback: false });
  log('WARN', `Port change to ${nextPort} failed; restored ${previousPort}.`);
  return { ...getState(), settingsError: portError };
}

async function quitApp() {
  if (quitInProgress) return;
  quitInProgress = true;
  isQuitting = true;
  try {
    await stopService();
  } catch (error) {
    log('WARN', `Quit cleanup: ${error.message}`);
  }
  app.quit();
}

function createWindow() {
  const { workAreaSize } = screen.getPrimaryDisplay();
  const width = Math.max(900, Math.min(1080, workAreaSize.width - 48));
  const height = Math.max(600, Math.min(700, workAreaSize.height - 48));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: false,
    backgroundColor: '#f6f5f4',
    title: 'Gucia Library · 本地藏书馆',
    icon: path.join(ASSET_DIR, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged || process.env.GUCIA_DEVTOOLS === '1',
    },
  });
  mainWindow.setMenuBarVisibility(false);

  mainWindow.once('ready-to-show', () => {
    if (!hasShownWindow) {
      hasShownWindow = true;
      mainWindow.center();
    }
    mainWindow.show();
  });
  mainWindow.on('maximize', () => mainWindow.webContents.send('window:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow.webContents.send('window:maximized', false));

  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    if (server.server) {
      event.preventDefault();
      mainWindow.hide();
      if (!trayBalloonShown && tray) {
        trayBalloonShown = true;
        tray.displayBalloon?.({
          iconType: 'info',
          title: '地图服务仍在运行',
          content: 'Gucia Library 已驻留系统托盘。右键托盘图标可打开地图或退出。',
        });
      }
    } else {
      isQuitting = true;
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== pathToFileURL(RENDERER_PATH).href) event.preventDefault();
  });

  mainWindow.loadFile(RENDERER_PATH);
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(ASSET_DIR, 'tray.png'));
  tray = new Tray(icon);
  tray.setToolTip('Gucia Library · 本地藏书馆');
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  updateTrayMenu();
}

function registerIpc() {
  ipcMain.handle('launcher:get-state', () => getState());
  ipcMain.handle('launcher:start', () => startService(config.port));
  ipcMain.handle('launcher:stop', () => stopService());
  ipcMain.handle('launcher:open-map', () => openMap());
  ipcMain.handle('launcher:save-port', (_event, port) => changePort(port));
  ipcMain.handle('launcher:check-updates', async () => {
    try {
      await updater.check({ trigger: 'manual' });
    } catch (error) {
      log('ERROR', `Manual update check failed unexpectedly: ${error.message}`);
    }
    return getState();
  });
  ipcMain.handle('launcher:install-update', async () => {
    try {
      await updater.installUpdate();
    } catch (error) {
      log('ERROR', `Map update failed unexpectedly: ${error.message}`);
    }
    return getState();
  });
  ipcMain.handle('launcher:open-data-folder', async () => {
    const error = await shell.openPath(DATA_DIR);
    return { ok: !error, error };
  });
  ipcMain.handle('launcher:open-external', async (_event, kind) => {
    const url = typeof kind === 'string' && Object.hasOwn(EXTERNAL_LINKS, kind) ? EXTERNAL_LINKS[kind] : null;
    if (!url) return { ok: false, error: '未知的外部链接。' };
    try {
      await shell.openExternal(url);
      log('INFO', `Opened external link (${kind}): ${url}`);
      return { ok: true, url };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    rotateLogIfNeeded();
    log('INFO', `Launcher ${app.getVersion()} starting; packaged=${app.isPackaged}; root=${INSTALL_ROOT}; data=${DATA_DIR}`);
    const loaded = loadConfig(CONFIG_PATH);
    config = { port: loaded.port };
    if (loaded.warning) log('WARN', `Config reset to defaults: ${loaded.warning}`);
    try {
      saveConfig(CONFIG_PATH, config);
    } catch (error) {
      log('WARN', `Could not persist initial config: ${error.message}`);
    }

    Menu.setApplicationMenu(null);
    registerIpc();
    await startService(config.port);
    createWindow();
    createTray();
    updater.check({ trigger: 'auto' }).catch((error) => log('WARN', `Automatic update check failed: ${error.message}`));
  }).catch((error) => {
    log('ERROR', `Fatal startup error: ${error.stack || error.message}`);
    app.quit();
  });

  app.on('activate', () => {
    if (mainWindow) showWindow();
  });

  app.on('before-quit', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      quitApp();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
