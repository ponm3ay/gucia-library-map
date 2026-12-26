'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_PORT = 41731;
const PORT_MIN = 1024;
const PORT_MAX = 65535;
const PORT_SPAN = PORT_MAX - PORT_MIN + 1;

function normalizePort(value) {
  const port = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new RangeError('端口需为 1024–65535 之间的整数。');
  }
  return port;
}

function loadConfig(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return { port: normalizePort(parsed.port) };
  } catch (error) {
    if (error.code !== 'ENOENT') {
      // A corrupt or hand-edited config should not prevent the launcher from opening.
      return { port: DEFAULT_PORT, warning: error.message };
    }
    return { port: DEFAULT_PORT };
  }
}

function saveConfig(filePath, config) {
  const clean = { port: normalizePort(config.port) };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(clean, null, 2)}\n`, 'utf8');
  fs.renameSync(temporaryPath, filePath);
  return clean;
}

function nextPortCandidates(preferredPort, limit = 32) {
  const start = normalizePort(preferredPort);
  const candidates = [];
  for (let offset = 1; offset <= limit; offset += 1) {
    const candidate = ((start - PORT_MIN + offset) % PORT_SPAN) + PORT_MIN;
    if (candidate !== start) candidates.push(candidate);
  }
  return candidates;
}

module.exports = { DEFAULT_PORT, normalizePort, loadConfig, saveConfig, nextPortCandidates };
