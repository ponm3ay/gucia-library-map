import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const launcherRoot = path.resolve(here, '..');
const projectRoot = path.resolve(launcherRoot, '..');
const pkg = JSON.parse(await fs.readFile(path.join(launcherRoot, 'package.json'), 'utf8'));
const installerPath = path.join(projectRoot, 'release', `GuciaLibrary-Setup-${pkg.version}.exe`);
const testRoot = path.join(projectRoot, 'data', 'installer-test');
const installDir = path.join(testRoot, 'installed');
const appExeName = 'GuciaLibrary.exe';
const shortcutName = 'Gucia Library.lnk';
const failures = [];
let installDirMayExist = false;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check, { timeout = 15000, interval = 200, label = 'condition' } = {}) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try { value = await check(); } catch { value = false; }
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await delay(interval);
  }
}

function check(condition, message) {
  if (!condition) {
    failures.push(message);
    console.error(`  ✗ ${message}`);
  } else {
    console.log(`  ✓ ${message}`);
  }
}

function run(file, args, { cwd = launcherRoot, env = process.env, timeout = 180000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, stdio: 'inherit' });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Timed out: ${file} ${args.join(' ')}`));
    }, timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

function getDesktopDir() {
  const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8' }).trim();
  return raw;
}

async function findStartMenuShortcut() {
  const programs = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const direct = path.join(programs, shortcutName);
  try {
    await fs.access(direct);
    return direct;
  } catch {
    // Electron Builder may place the shortcut inside a folder depending on menuCategory.
  }
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === shortcutName) return full;
      if (entry.isDirectory()) {
        const found = await walk(full);
        if (found) return found;
      }
    }
    return null;
  }
  return walk(programs);
}

async function findUninstaller(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const match = entries.find((entry) => entry.isFile() && /^Uninstall.*\.exe$/i.test(entry.name));
  return match ? path.join(dir, match.name) : null;
}

console.log(`\nGucia Library installer verification · v${pkg.version}`);
console.log(`Installer: ${installerPath}`);

try {
  await fs.access(installerPath);
  const installerStat = await fs.stat(installerPath);
  check(installerStat.size > 100 * 1024 * 1024, `single EXE installer exists (${(installerStat.size / 1024 / 1024).toFixed(1)} MB)`);

  await fs.rm(testRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  const desktopDir = getDesktopDir();
  const desktopShortcut = path.join(desktopDir, shortcutName);

  console.log('\n[1] Silent per-user installation into an isolated test directory');
  const installResult = await run(installerPath, ['/S', `/D=${installDir}`]);
  check(installResult.code === 0, `installer exited with 0 (got ${installResult.code})`);
  installDirMayExist = true;

  const installedExe = path.join(installDir, appExeName);
  await waitUntil(async () => {
    const stat = await fs.stat(installedExe);
    return stat.isFile();
  }, { label: 'installed executable' });
  check(true, 'GuciaLibrary.exe is installed');
  const installedEntries = await fs.readdir(installDir);
  const uninstallerPath = await findUninstaller(installDir);
  check(Boolean(uninstallerPath), 'uninstaller is present beside the app');
  check(installedEntries.some((name) => name === 'resources'), 'resources directory is present');

  const resourcesDir = path.join(installDir, 'resources');
  const indexPath = path.join(resourcesDir, 'gucia-app', 'index.html');
  const manifestPath = path.join(resourcesDir, 'deployment.json');
  const asarPath = path.join(resourcesDir, 'app.asar');
  check((await fs.stat(indexPath)).isFile(), 'map index.html is bundled in resources/gucia-app');
  check((await fs.stat(manifestPath)).isFile(), 'deployment.json is bundled in resources');
  const asarStat = await fs.stat(asarPath);
  check(asarStat.size < 20 * 1024 * 1024, `launcher asar stays lean (${(asarStat.size / 1024 / 1024).toFixed(1)} MB) and does not duplicate the map`);
  check((await fs.readFile(manifestPath, 'utf8')).includes('"version": "1.0.3"'), 'bundled deployment manifest carries upstream v1.0.3');

  const desktopBefore = await waitUntil(async () => {
    try { await fs.access(desktopShortcut); return true; } catch { return false; }
  }, { timeout: 8000, label: 'desktop shortcut' }).catch(() => false);
  check(Boolean(desktopBefore), 'desktop shortcut is created by the installer');
  const startMenuShortcut = await waitUntil(async () => await findStartMenuShortcut(), { timeout: 8000, label: 'start menu shortcut' }).catch(() => null);
  check(Boolean(startMenuShortcut), 'Start Menu shortcut is created by the installer');

  console.log('\n[2] Full E2E against the installed executable');
  const e2eResult = await run(process.execPath, [path.join(here, 'e2e.mjs'), '--target=installed', `--exe=${installedExe}`], { timeout: 240000 });
  check(e2eResult.code === 0, `installed app passes the full E2E suite (exit ${e2eResult.code})`);
  await waitUntil(async () => {
    try { await fs.access(path.join(installDir, 'resources', 'app.asar')); return true; } catch { return false; }
  }, { label: 'installed files still present before uninstall' });

  console.log('\n[3] Silent uninstall & cleanup');
  const uninstallResult = await run(uninstallerPath, ['/S']);
  check(uninstallResult.code === 0, `uninstaller exited with 0 (got ${uninstallResult.code})`);
  const removed = await waitUntil(async () => {
    try { await fs.access(installedExe); return false; } catch { return true; }
  }, { timeout: 20000, interval: 300, label: 'installed executable removal' }).catch(() => false);
  check(removed, 'installed executable is removed by the uninstaller');
  const desktopAfter = await waitUntil(async () => {
    try { await fs.access(desktopShortcut); return false; } catch { return true; }
  }, { timeout: 10000, interval: 250, label: 'desktop shortcut removal' }).catch(() => false);
  check(desktopAfter, 'desktop shortcut is removed by the uninstaller');
  const startMenuAfter = await waitUntil(async () => !(await findStartMenuShortcut()), { timeout: 10000, interval: 250, label: 'Start Menu shortcut removal' }).catch(() => false);
  check(startMenuAfter, 'Start Menu shortcut is removed by the uninstaller');
  console.log('  leftover install directory entries:', JSON.stringify(await fs.readdir(installDir).catch(() => [])));
} catch (error) {
  failures.push(error.stack || String(error));
  console.error('\nInstaller verification aborted:', error.stack || error);
} finally {
  await delay(400);
  await fs.rm(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
  if (installDirMayExist) {
    // Best-effort cleanup if an error interrupted the normal uninstall flow.
    const leftoverExe = path.join(installDir, appExeName);
    try { await fs.access(leftoverExe); } catch {
      // already removed
    }
  }
  if (failures.length > 0) {
    console.error(`\nINSTALLER VERIFICATION FAILED: ${failures.length} problem(s).`);
    process.exitCode = 1;
  } else {
    console.log('\nINSTALLER VERIFICATION PASSED — install, run, E2E, uninstall and shortcut cleanup all verified.');
  }
}
