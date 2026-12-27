'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);

const REPOSITORY = Object.freeze({
  owner: 'Mercynuonuo',
  name: 'gucia-library-map',
  url: 'https://github.com/Mercynuonuo/gucia-library-map',
});
const RELEASE_API_BASE = `https://api.github.com/repos/${REPOSITORY.owner}/${REPOSITORY.name}/releases/latest`;
const RELEASE_DOWNLOAD_BASE = `https://github.com/${REPOSITORY.owner}/${REPOSITORY.name}/releases/download`;

// The direct GitHub API is tried first; mirrors keep update checks alive on domestic networks.
const RELEASE_API_ENDPOINTS = Object.freeze([
  RELEASE_API_BASE,
  `https://gh.nxnow.top/${RELEASE_API_BASE}`,
  `https://gh-proxy.org/${RELEASE_API_BASE}`,
  `https://gh-proxy.com/${RELEASE_API_BASE}`,
  `https://ghfast.top/${RELEASE_API_BASE}`,
]);

// Ordered by measured availability from China. A mirror failing is skipped automatically.
// TUNA's github-release mirror does not carry this repository (verified 2026-12-27), so it is not listed.
const DOWNLOAD_MIRRORS = Object.freeze([
  { id: 'mihomo', label: 'ghproxy.mihomo.me', prefix: 'https://ghproxy.mihomo.me/' },
  { id: 'gh-proxy-org', label: 'gh-proxy.org', prefix: 'https://gh-proxy.org/' },
  { id: 'ghproxy-net', label: 'ghproxy.net', prefix: 'https://ghproxy.net/' },
  { id: 'gh-nxnow', label: 'gh.nxnow.top', prefix: 'https://gh.nxnow.top/' },
  { id: 'gh-sixyin', label: 'gh.sixyin.com', prefix: 'https://gh.sixyin.com/' },
  { id: 'gh-proxy-com', label: 'gh-proxy.com', prefix: 'https://gh-proxy.com/' },
  { id: 'github', label: 'GitHub 直连', prefix: '' },
  { id: 'ghfast', label: 'ghfast.top', prefix: 'https://ghfast.top/' },
  { id: 'moeyy', label: 'github.moeyy.xyz', prefix: 'https://github.moeyy.xyz/' },
  { id: 'gh-llkk', label: 'gh.llkk.cc', prefix: 'https://gh.llkk.cc/' },
]);

const USER_AGENT = 'GuciaLibraryLauncher/1.2 (+https://github.com/ponm3ay/gucia-library-map)';
const TAG_PATTERN = /^v?\d+(?:\.\d+){0,3}(?:-[0-9A-Za-z.]+)?$/;
const ASSET_NAME_PATTERN = /^[A-Za-z0-9._-]+\.zip$/i;
const PROGRESS_EMIT_INTERVAL_MS = 100;

class UpdateError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'UpdateError';
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isSuccessful(response) {
  return Boolean(response && response.ok);
}

function describeFetchError(error) {
  if (error?.code === 'HTTP_ERROR') return `更新服务返回 HTTP ${error.status}`;
  if (error?.code === 'TIMEOUT' || error?.name === 'AbortError' || error?.name === 'TimeoutError') return '连接更新服务超时';
  return error?.message || '未知网络错误';
}

function normalizeVersion(tag) {
  return String(tag ?? '').trim().replace(/^v/i, '');
}

function parseVersion(tag) {
  const match = /^v?(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(tag ?? '').trim());
  if (!match) return null;
  return { numbers: match[1].split('.').map(Number), prerelease: match[2] || null };
}

function compareVersions(left, right) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  const length = Math.max(a.numbers.length, b.numbers.length);
  for (let i = 0; i < length; i += 1) {
    const x = a.numbers[i] || 0;
    const y = b.numbers[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease.localeCompare(b.prerelease, 'en', { numeric: true });
}

function isNewerVersion(latestTag, currentTag) {
  const result = compareVersions(latestTag, currentTag);
  if (result !== null) return result > 0;
  const a = normalizeVersion(latestTag);
  const b = normalizeVersion(currentTag);
  return Boolean(a) && a !== b;
}

function normalizeDigest(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const match = /^(?:sha256:)?([0-9a-f]{64})$/.exec(raw);
  return match ? match[1] : null;
}

function assetDownloadUrl(tag, assetName) {
  return `${RELEASE_DOWNLOAD_BASE}/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;
}

function selectWebAsset(assets) {
  if (!Array.isArray(assets)) return null;
  return assets.find((asset) => {
    if (!asset || typeof asset.name !== 'string') return false;
    if (!ASSET_NAME_PATTERN.test(asset.name) || /\.sha256$/i.test(asset.name)) return false;
    return /(?:^|[._-])web(?:[._-]|$)/i.test(asset.name);
  }) || null;
}

function normalizeRelease(raw) {
  if (!raw || typeof raw !== 'object') throw new UpdateError('上游返回了无法识别的发布信息', 'INVALID_RELEASE');
  if (raw.draft || raw.prerelease) throw new UpdateError('上游返回的不是正式版本', 'INVALID_RELEASE');
  const tag = typeof raw.tag_name === 'string' ? raw.tag_name.trim() : '';
  if (!TAG_PATTERN.test(tag)) throw new UpdateError('上游版本号格式无法识别', 'INVALID_RELEASE');

  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const webAsset = selectWebAsset(assets);
  if (!webAsset) throw new UpdateError('上游发布中缺少 Web 地图包', 'INVALID_RELEASE');
  const size = Number(webAsset.size);
  if (!Number.isSafeInteger(size) || size <= 0) throw new UpdateError('上游 Web 地图包缺少有效大小', 'INVALID_RELEASE');

  const checksumAsset = assets.find((asset) => asset?.name === `${webAsset.name}.sha256`) || null;
  const digest = normalizeDigest(webAsset.digest);
  if (!digest && !checksumAsset) throw new UpdateError('上游发布缺少 SHA-256 校验值', 'INVALID_RELEASE');

  const version = normalizeVersion(tag);
  const notes = typeof raw.body === 'string' ? raw.body.slice(0, 4000) : '';
  const htmlUrl = typeof raw.html_url === 'string' && /^https:\/\/github\.com\//.test(raw.html_url)
    ? raw.html_url
    : `${REPOSITORY.url}/releases/tag/${encodeURIComponent(tag)}`;

  return {
    tag,
    version,
    name: typeof raw.name === 'string' ? raw.name.slice(0, 200) : `Gucia Library ${tag}`,
    notes,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : null,
    htmlUrl,
    asset: {
      name: webAsset.name,
      size,
      url: assetDownloadUrl(tag, webAsset.name),
      digest,
    },
    checksumAsset: checksumAsset && typeof checksumAsset.name === 'string'
      ? { name: checksumAsset.name, url: assetDownloadUrl(tag, checksumAsset.name) }
      : null,
  };
}

function mirrorUrl(mirror, githubUrl) {
  return `${mirror.prefix || ''}${githubUrl}`;
}

async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function pathExists(target) {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function writeJsonAtomic(filePath, data) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await fsp.writeFile(temporaryPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fsp.rename(temporaryPath, filePath);
}

function tarExecutable() {
  const systemRoot = process.env.SystemRoot || process.env.windir;
  if (systemRoot) {
    const candidate = path.join(systemRoot, 'System32', 'tar.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'tar.exe';
}

async function runTar(args) {
  try {
    return await execFileAsync(tarExecutable(), args, {
      windowsHide: true,
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
    });
  } catch (error) {
    if (error?.code === 'ENOENT') throw new UpdateError('系统中缺少 tar 解压组件，无法安装新版地图', 'TAR_MISSING');
    throw new UpdateError('地图压缩包解压失败', 'EXTRACT_FAILED');
  }
}

function validateArchiveEntries(listing) {
  const entries = String(listing || '').split(/\r?\n/).filter(Boolean);
  if (entries.length === 0) throw new UpdateError('地图压缩包为空', 'EXTRACT_FAILED');
  if (entries.length > 20000) throw new UpdateError('地图压缩包文件数量异常', 'EXTRACT_FAILED');
  for (const entry of entries) {
    if (entry.includes('\0') || entry.startsWith('/') || entry.startsWith('\\') || /^[A-Za-z]:/.test(entry)) {
      throw new UpdateError('地图压缩包包含不安全的路径', 'EXTRACT_FAILED');
    }
    if (entry.replaceAll('\\', '/').split('/').includes('..')) {
      throw new UpdateError('地图压缩包包含不安全的路径', 'EXTRACT_FAILED');
    }
  }
  return entries;
}

async function locateMapRoot(stagingDir) {
  if (await pathExists(path.join(stagingDir, 'index.html'))) return stagingDir;
  const entries = await fsp.readdir(stagingDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(stagingDir, entry.name);
    if (await pathExists(path.join(candidate, 'index.html'))) return candidate;
  }
  throw new UpdateError('地图压缩包内缺少 index.html', 'EXTRACT_FAILED');
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`;
  return `${value} B`;
}

function describeUpdateError(error) {
  if (error?.code === 'ENOSPC') return '磁盘空间不足，无法写入新版地图。';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return '没有权限写入更新目录，请检查应用数据文件夹。';
  if (error?.code === 'EIO') return '读写磁盘失败，请检查磁盘后重试。';
  if (error instanceof UpdateError) return error.message;
  return `更新失败：${error?.message || '未知错误'}`;
}

class MapUpdater {
  constructor({
    bundledDir,
    dataDir,
    bundledInfo = {},
    log = () => {},
    fetchImpl = (...args) => globalThis.fetch(...args),
    apiEndpoints = RELEASE_API_ENDPOINTS,
    mirrors = DOWNLOAD_MIRRORS,
    activate = null,
    apiTimeoutMs = 9000,
    stallTimeoutMs = 25000,
  }) {
    this.bundledDir = path.resolve(bundledDir);
    this.dataDir = path.resolve(dataDir);
    this.bundledInfo = bundledInfo;
    this.log = log;
    this.fetchImpl = fetchImpl;
    this.apiEndpoints = [...apiEndpoints];
    this.mirrors = mirrors.map((mirror) => ({ ...mirror }));
    this.activate = activate;
    this.apiTimeoutMs = apiTimeoutMs;
    this.stallTimeoutMs = stallTimeoutMs;

    this.mapsDir = path.join(this.dataDir, 'maps');
    this.workDir = path.join(this.dataDir, 'updates');
    this.stateFile = path.join(this.dataDir, 'map-state.json');
    this.active = this.resolveActive();
    this.latestRelease = null;
    this.installPromise = null;
    this.lastCheckedAt = 0;
    this._lastProgressEmit = 0;
    this.state = {
      phase: 'idle',
      available: null,
      progress: null,
      error: null,
      errorStage: null,
      checkedAt: null,
      attempts: [],
      lastUpdated: null,
    };
  }

  resolveActive() {
    const bundled = {
      dir: this.bundledDir,
      source: 'bundled',
      tag: this.bundledInfo.tag || null,
      version: this.bundledInfo.version || null,
      commit: this.bundledInfo.commit || null,
      installedAt: null,
      sha256: this.bundledInfo.sha256 || null,
      mirror: null,
    };
    try {
      const persisted = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      const tag = String(persisted.tag || '').trim();
      const relativeDir = String(persisted.dir || '');
      if (!tag || !relativeDir) throw new Error('缺少版本或目录字段');
      const dir = path.resolve(this.dataDir, relativeDir);
      if (dir !== this.dataDir && !dir.startsWith(this.dataDir + path.sep)) throw new Error('路径越界');
      if (!fs.existsSync(path.join(dir, 'index.html')) || !fs.existsSync(path.join(dir, 'data.js'))) {
        throw new Error('新版地图文件不完整');
      }
      return {
        dir,
        source: 'downloaded',
        tag,
        version: String(persisted.version || normalizeVersion(tag)),
        commit: persisted.commit || null,
        installedAt: persisted.installedAt || null,
        sha256: persisted.sha256 || null,
        mirror: persisted.mirror || null,
      };
    } catch (error) {
      if (error?.code !== 'ENOENT') this.log('WARN', `Saved map state ignored: ${error.message}`);
      return bundled;
    }
  }

  getActive() {
    return { ...this.active };
  }

  isBusy() {
    return Boolean(this.installPromise) || ['checking', 'downloading', 'applying'].includes(this.state.phase);
  }

  snapshot() {
    return {
      phase: this.state.phase,
      available: this.state.available ? { ...this.state.available } : null,
      progress: this.state.progress ? { ...this.state.progress } : null,
      error: this.state.error || null,
      errorStage: this.state.errorStage || null,
      checkedAt: this.state.checkedAt || null,
      attempts: this.state.attempts.map((attempt) => ({ ...attempt })),
      lastUpdated: this.state.lastUpdated ? { ...this.state.lastUpdated } : null,
      mirrorCount: this.mirrors.length,
      latestVersion: this.latestRelease?.version || null,
    };
  }

  onChange() {}

  emitUpdate(force = true) {
    if (!force) {
      const now = Date.now();
      if (now - this._lastProgressEmit < PROGRESS_EMIT_INTERVAL_MS) return;
      this._lastProgressEmit = now;
    } else {
      this._lastProgressEmit = Date.now();
    }
    this.onChange(this.snapshot());
  }

  async fetchText(url, { timeoutMs, headers = {} }) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      let response;
      try {
        response = await this.fetchImpl(url, {
          redirect: 'follow',
          signal: controller.signal,
          headers: {
            'User-Agent': USER_AGENT,
            'Cache-Control': 'no-cache',
            Accept: 'application/vnd.github+json',
            ...headers,
          },
        });
      } catch (error) {
        if (timedOut) throw new UpdateError('连接更新服务超时', 'TIMEOUT');
        throw new UpdateError('无法连接更新服务', 'NETWORK');
      }
      if (!isSuccessful(response)) {
        const error = new UpdateError(`更新服务返回 HTTP ${response.status}`, 'HTTP_ERROR');
        error.status = response.status;
        throw error;
      }
      return await response.text();
    } catch (error) {
      if (timedOut) throw new UpdateError('读取更新信息超时', 'TIMEOUT');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async check({ trigger = 'manual' } = {}) {
    if (this.isBusy()) return this.snapshot();
    this.state.phase = 'checking';
    this.state.error = null;
    this.state.errorStage = null;
    this.state.attempts = [];
    this.state.progress = null;
    this.emitUpdate();
    this.log('INFO', `Checking upstream updates (${trigger}): ${this.apiEndpoints.length} metadata source(s)`);

    let lastError = null;
    for (const endpoint of this.apiEndpoints) {
      try {
        const text = await this.fetchText(endpoint, { timeoutMs: this.apiTimeoutMs });
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new UpdateError('上游发布信息不是有效的 JSON', 'INVALID_RELEASE');
        }
        const release = normalizeRelease(parsed);
        this.latestRelease = release;
        this.lastCheckedAt = Date.now();
        this.state.checkedAt = this.lastCheckedAt;
        if (isNewerVersion(release.tag, this.active.tag || this.active.version || '0')) {
          this.state.available = {
            tag: release.tag,
            version: release.version,
            name: release.name,
            publishedAt: release.publishedAt,
            htmlUrl: release.htmlUrl,
            size: release.asset.size,
            assetName: release.asset.name,
            notes: release.notes,
          };
          this.state.phase = 'available';
          this.log('INFO', `Update available: ${this.active.tag || this.active.version} -> ${release.tag}`);
        } else {
          this.state.available = null;
          this.state.phase = 'latest';
          this.log('INFO', `Upstream ${release.tag} is current (installed ${this.active.tag || this.active.version}).`);
        }
        this.emitUpdate();
        return this.snapshot();
      } catch (error) {
        lastError = error;
        this.log('WARN', `Update check failed via ${endpoint}: ${describeFetchError(error)}`);
      }
    }

    this.lastCheckedAt = Date.now();
    this.state.checkedAt = this.lastCheckedAt;
    this.state.phase = 'error';
    this.state.errorStage = 'check';
    this.state.available = null;
    this.state.error = `检查更新失败：${lastError?.code === 'INVALID_RELEASE' ? lastError.message : describeFetchError(lastError)}。请检查网络或稍后重试。`;
    this.emitUpdate();
    return this.snapshot();
  }

  async resolveSha256(release) {
    if (release.asset.digest) return release.asset.digest;
    if (!release.checksumAsset) throw new UpdateError('上游未提供 SHA-256 校验值，暂时无法自动更新', 'NO_CHECKSUM');
    let lastError = null;
    for (const mirror of this.mirrors) {
      try {
        const text = await this.fetchText(mirrorUrl(mirror, release.checksumAsset.url), { timeoutMs: this.apiTimeoutMs });
        const match = /^([0-9a-fA-F]{64})(?:\s|$)/.exec(text.trim());
        if (!match) throw new UpdateError('校验文件格式无效', 'NO_CHECKSUM');
        return match[1].toLowerCase();
      } catch (error) {
        lastError = error;
      }
    }
    throw new UpdateError(`无法获取上游校验文件：${describeFetchError(lastError)}`, 'NO_CHECKSUM');
  }

  async downloadFromMirrors(release, partPath, expectedSha) {
    const total = release.asset.size;
    await fsp.rm(partPath, { force: true });
    await fsp.mkdir(path.dirname(partPath), { recursive: true });
    let received = 0;
    let lastError = null;
    const resetCodes = new Set(['HTTP_ERROR', 'RANGE_ERROR', 'NOT_ZIP', 'INCOMPLETE', 'SIZE_ERROR', 'CHECKSUM_MISMATCH']);

    for (let index = 0; index < this.mirrors.length; index += 1) {
      const mirror = this.mirrors[index];
      const url = mirrorUrl(mirror, release.asset.url);
      const attempt = { mirror: mirror.label, result: '正在连接…' };
      this.state.attempts.push(attempt);

      try {
        received = (await fsp.stat(partPath).catch(() => ({ size: 0 }))).size;
        if (received > total) {
          await fsp.rm(partPath, { force: true });
          received = 0;
        }
        this.state.progress = {
          percent: total ? Math.min(100, Math.floor((received / total) * 1000) / 10) : 0,
          received,
          total,
          mirrorIndex: index,
          mirrorCount: this.mirrors.length,
          mirrorLabel: mirror.label,
        };
        this.emitUpdate();
        this.log('INFO', `Downloading ${release.asset.name} from mirror ${index + 1}/${this.mirrors.length}: ${mirror.label}`);

        const controller = new AbortController();
        let stalled = false;
        let timer = null;
        const armStallTimer = () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            stalled = true;
            controller.abort();
          }, this.stallTimeoutMs);
        };
        armStallTimer();

        let response;
        try {
          const headers = {
            'User-Agent': USER_AGENT,
            Accept: 'application/zip, application/octet-stream, */*',
            'Accept-Encoding': 'identity',
            'Cache-Control': 'no-cache',
          };
          if (received > 0) headers.Range = `bytes=${received}-`;
          response = await this.fetchImpl(url, { redirect: 'follow', signal: controller.signal, headers });
          if (!isSuccessful(response)) throw new UpdateError(`镜像返回 HTTP ${response.status}`, 'HTTP_ERROR');
          if (!response.body) throw new UpdateError('镜像没有返回下载内容', 'HTTP_ERROR');

          let append = false;
          if (received > 0) {
            if (response.status === 206) {
              const contentRange = response.headers.get('content-range') || '';
              const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(contentRange.trim());
              if (!match || Number(match[1]) !== received || (match[3] !== '*' && Number(match[3]) !== total)) {
                throw new UpdateError('镜像返回的续传范围不一致', 'RANGE_ERROR');
              }
              append = true;
            } else {
              // The mirror ignored Range and sent the whole archive again.
              received = 0;
            }
          }

          const fileHandle = await fsp.open(partPath, append ? 'a' : 'w');
          try {
            for await (const chunk of response.body) {
              armStallTimer();
              const buffer = Buffer.from(chunk);
              if (received === 0 && buffer.length >= 2 && !(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
                throw new UpdateError('镜像返回的不是 ZIP 文件', 'NOT_ZIP');
              }
              if (received + buffer.length > total) throw new UpdateError('镜像返回的文件大小超出预期', 'SIZE_ERROR');
              await fileHandle.write(buffer, 0, buffer.length, null);
              received += buffer.length;
              this.state.progress = {
                percent: Math.floor((received / total) * 1000) / 10,
                received,
                total,
                mirrorIndex: index,
                mirrorCount: this.mirrors.length,
                mirrorLabel: mirror.label,
              };
              this.emitUpdate(false);
            }
          } finally {
            await fileHandle.close();
          }
        } catch (error) {
          if (stalled) throw new UpdateError('镜像响应超时或连接中断', 'STALLED');
          if (error instanceof UpdateError) throw error;
          if (typeof error?.code === 'string' && /^(ENOSPC|EACCES|EPERM|EIO|EROFS)$/.test(error.code)) throw error;
          throw new UpdateError('镜像下载连接中断', 'NETWORK');
        } finally {
          if (timer) clearTimeout(timer);
        }

        if (received !== total) throw new UpdateError(`下载不完整（${formatBytes(received)} / ${formatBytes(total)}）`, 'INCOMPLETE');
        const handle = await fsp.open(partPath, 'r');
        try {
          const magic = Buffer.alloc(2);
          await handle.read(magic, 0, 2, 0);
          if (magic[0] !== 0x50 || magic[1] !== 0x4b) throw new UpdateError('镜像返回的不是 ZIP 文件', 'NOT_ZIP');
        } finally {
          await handle.close();
        }
        const actualSha = await sha256File(partPath);
        if (actualSha !== expectedSha) throw new UpdateError('下载文件未通过 SHA-256 校验', 'CHECKSUM_MISMATCH');

        attempt.result = '成功';
        this.emitUpdate();
        this.log('INFO', `Downloaded ${release.asset.name} via ${mirror.label}; SHA-256 verified.`);
        return { path: partPath, mirror, bytes: received, sha256: actualSha };
      } catch (error) {
        lastError = error;
        attempt.result = `失败：${error?.message || error}`;
        this.log('WARN', `Mirror ${mirror.label} failed: ${error?.message || error}`);
        if (typeof error?.code === 'string' && /^(ENOSPC|EACCES|EPERM|EIO|EROFS)$/.test(error.code)) throw error;
        const reset = error instanceof UpdateError && resetCodes.has(error.code);
        if (reset) {
          received = 0;
          await fsp.rm(partPath, { force: true }).catch(() => {});
        }
        this.state.progress = {
          percent: total ? Math.min(100, Math.floor((received / total) * 1000) / 10) : 0,
          received,
          total,
          mirrorIndex: Math.min(index + 1, this.mirrors.length - 1),
          mirrorCount: this.mirrors.length,
          mirrorLabel: this.mirrors[Math.min(index + 1, this.mirrors.length - 1)].label,
          switching: index + 1 < this.mirrors.length,
        };
        this.emitUpdate();
      }
    }

    await fsp.rm(partPath, { force: true }).catch(() => {});
    const message = lastError?.code === 'CHECKSUM_MISMATCH'
      ? '下载文件未通过 SHA-256 校验，请重试。'
      : '所有下载源都不可用，请检查网络后重试。';
    throw new UpdateError(message, 'ALL_MIRRORS_FAILED');
  }

  async extractAndStage(release, zipPath, expectedSha, mirror) {
    await fsp.mkdir(this.mapsDir, { recursive: true });
    const finalDir = path.join(this.mapsDir, release.tag);
    const stagingDir = await fsp.mkdtemp(path.join(this.mapsDir, '.staging-'));
    try {
      const listing = await runTar(['-tf', zipPath]);
      validateArchiveEntries(typeof listing === 'string' ? listing : listing.stdout);
      await runTar(['-xf', zipPath, '-C', stagingDir]);
      const root = await locateMapRoot(stagingDir);
      if (!(await pathExists(path.join(root, 'data.js')))) throw new UpdateError('地图压缩包内缺少 data.js', 'EXTRACT_FAILED');
      if (await pathExists(finalDir)) await fsp.rm(finalDir, { recursive: true, force: true });
      await fsp.rename(root, finalDir);
      const record = {
        schemaVersion: 1,
        tag: release.tag,
        version: release.version,
        dir: path.relative(this.dataDir, finalDir).split(path.sep).join('/'),
        assetName: release.asset.name,
        sha256: expectedSha,
        mirror: mirror.label,
        installedAt: new Date().toISOString(),
      };
      return { dir: finalDir, record };
    } finally {
      await fsp.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async activateInstalled(installed) {
    const previousDir = this.active.dir;
    let switched = false;
    try {
      if (typeof this.activate === 'function') {
        await this.activate(installed.dir);
        switched = true;
      }
      await writeJsonAtomic(this.stateFile, installed.record);
    } catch (error) {
      if (switched && typeof this.activate === 'function') {
        await this.activate(previousDir).catch((rollbackError) => this.log('WARN', `Could not roll back file root: ${rollbackError.message}`));
      }
      await fsp.rm(installed.dir, { recursive: true, force: true }).catch(() => {});
      throw new UpdateError(`无法启用新版地图：${error.message}`, 'ACTIVATE_FAILED');
    }
    this.active = {
      dir: installed.dir,
      source: 'downloaded',
      tag: installed.record.tag,
      version: installed.record.version,
      commit: null,
      installedAt: installed.record.installedAt,
      sha256: installed.record.sha256,
      mirror: installed.record.mirror,
    };
  }

  async _install() {
    const release = this.latestRelease;
    this.state.phase = 'downloading';
    this.state.error = null;
    this.state.errorStage = null;
    this.state.attempts = [];
    this.state.progress = null;
    this.emitUpdate();
    try {
      const expectedSha = await this.resolveSha256(release);
      const workDir = path.join(this.workDir, release.tag.replace(/^v/i, '').replace(/[^0-9A-Za-z._-]/g, '_'));
      await fsp.mkdir(workDir, { recursive: true });
      const partPath = path.join(workDir, 'package.zip.part');

      const downloaded = await this.downloadFromMirrors(release, partPath, expectedSha);
      this.state.phase = 'applying';
      this.state.progress = null;
      this.emitUpdate();

      const installed = await this.extractAndStage(release, partPath, expectedSha, downloaded.mirror);
      await this.activateInstalled(installed);
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});

      this.state.phase = 'ready';
      this.state.available = null;
      this.state.error = null;
      this.state.progress = null;
      this.state.lastUpdated = {
        tag: release.tag,
        version: release.version,
        mirror: downloaded.mirror.label,
        at: installed.record.installedAt,
      };
      this.emitUpdate();
      this.log('INFO', `Map updated to ${release.tag} via ${downloaded.mirror.label}.`);
      return this.snapshot();
    } catch (error) {
      this.state.phase = 'error';
      this.state.errorStage = 'update';
      this.state.progress = null;
      this.state.error = describeUpdateError(error);
      this.emitUpdate();
      this.log('ERROR', `Map update failed: ${error?.message || error}`);
      return this.snapshot();
    }
  }

  async installUpdate() {
    if (this.installPromise) return this.installPromise;
    if (!this.latestRelease || !this.state.available) return this.snapshot();
    this.installPromise = this._install().finally(() => {
      this.installPromise = null;
    });
    return this.installPromise;
  }
}

module.exports = {
  MapUpdater,
  UpdateError,
  REPOSITORY,
  RELEASE_API_ENDPOINTS,
  DOWNLOAD_MIRRORS,
  normalizeRelease,
  normalizeDigest,
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  mirrorUrl,
  assetDownloadUrl,
  sha256File,
  validateArchiveEntries,
  formatBytes,
  sleep,
};
