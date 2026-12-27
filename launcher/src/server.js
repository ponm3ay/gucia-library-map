'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const HOST = '127.0.0.1';

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/markdown; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.mp3', 'audio/mpeg'],
  ['.ogg', 'audio/ogg'],
  ['.wav', 'audio/wav'],
  ['.m4a', 'audio/mp4'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.wasm', 'application/wasm'],
  ['.pdf', 'application/pdf'],
]);

class StaticServer {
  constructor({ rootDir }) {
    this.rootDir = path.resolve(rootDir);
    this.realRoot = this.rootDir;
    this.server = null;
    this.port = null;
  }

  async start(port) {
    if (this.server) throw new Error('Static server is already running.');
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      const error = new RangeError('端口必须是 0–65535 之间的整数。');
      error.code = 'INVALID_PORT';
      throw error;
    }

    const indexPath = path.join(this.rootDir, 'index.html');
    try {
      await fsp.access(indexPath, fs.constants.R_OK);
      this.realRoot = await fsp.realpath(this.rootDir);
    } catch {
      const error = new Error('未找到地图文件，请重新安装 Gucia Library，或确认 app 文件夹完整。');
      error.code = 'APP_MISSING';
      throw error;
    }

    const server = http.createServer((request, response) => {
      this.handle(request, response).catch((error) => {
        if (!response.headersSent) {
          response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        }
        if (!response.writableEnded) response.end('Internal Server Error');
        this.onRequestError?.(error);
      });
    });
    server.keepAliveTimeout = 5000;

    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.removeListener('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen({ host: HOST, port, exclusive: true });
    }).catch((error) => {
      server.close();
      throw error;
    });

    this.server = server;
    this.port = server.address().port;
    return this.port;
  }

  async stop() {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.port = null;
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  async setRoot(rootDir) {
    const resolved = path.resolve(rootDir);
    await fsp.access(path.join(resolved, 'index.html'), fs.constants.R_OK);
    this.realRoot = await fsp.realpath(resolved);
    this.rootDir = resolved;
  }

  async handle(request, response) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, {
        Allow: 'GET, HEAD',
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end('Method Not Allowed');
      return;
    }

    let pathname;
    try {
      const url = new URL(request.url || '/', `http://${HOST}`);
      pathname = decodeURIComponent(url.pathname);
    } catch {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Bad Request');
      return;
    }

    if (pathname.includes('\0')) {
      response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Bad Request');
      return;
    }

    const relative = pathname.replace(/^[/\\]+/, '').replaceAll('\\', '/');
    const parts = relative.split('/').filter(Boolean);
    if (parts.some((part) => part.startsWith('.'))) {
      this.sendNotFound(response);
      return;
    }

    let filePath = path.resolve(this.rootDir, ...parts);
    if (filePath !== this.rootDir && !filePath.startsWith(this.rootDir + path.sep)) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Forbidden');
      return;
    }

    let stat;
    try {
      stat = await fsp.stat(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, 'index.html');
        stat = await fsp.stat(filePath);
      }
      if (!stat.isFile()) throw new Error('Not a file');
      const realFile = await fsp.realpath(filePath);
      if (realFile !== this.realRoot && !realFile.startsWith(this.realRoot + path.sep)) {
        throw new Error('Resolved outside the app directory');
      }
    } catch {
      this.sendNotFound(response);
      return;
    }

    const extension = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES.get(extension) || 'application/octet-stream';
    const etag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
    const isAsset = parts[0] === 'assets';
    const baseHeaders = {
      'Accept-Ranges': 'bytes',
      'Cache-Control': isAsset ? 'public, max-age=86400' : 'no-cache',
      'Content-Type': contentType,
      'Content-Security-Policy': "frame-ancestors 'none'",
      'Last-Modified': stat.mtime.toUTCString(),
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      ETag: etag,
    };

    if (request.headers['if-none-match'] === etag) {
      response.writeHead(304, baseHeaders);
      response.end();
      return;
    }

    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = parseRange(request.headers.range, stat.size);

    if (range?.invalid || range?.unsatisfiable) {
      response.writeHead(416, {
        ...baseHeaders,
        'Content-Range': `bytes */${stat.size}`,
      });
      response.end();
      return;
    }
    if (range) {
      ({ start, end } = range);
      status = 206;
    }

    const contentLength = stat.size === 0 ? 0 : end - start + 1;
    response.writeHead(status, {
      ...baseHeaders,
      ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}),
      'Content-Length': String(contentLength),
    });

    if (request.method === 'HEAD' || contentLength === 0) {
      response.end();
      return;
    }

    const stream = fs.createReadStream(filePath, { start, end });
    stream.on('error', (error) => {
      this.onRequestError?.(error);
      response.destroy(error);
    });
    stream.pipe(response);
  }

  sendNotFound(response) {
    response.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end('Not Found');
  }
}

function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === '' && match[2] === '')) return { invalid: true };

  let start;
  let end;
  if (match[1] === '') {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return { invalid: true };
    if (size === 0) return { unsatisfiable: true };
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
      return { invalid: true };
    }
    if (start >= size) return { unsatisfiable: true };
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

module.exports = { StaticServer, parseRange, MIME_TYPES, HOST };
