import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const source = path.join(root, 'assets', 'icon.svg');
const rendererAssets = path.join(root, 'src', 'renderer', 'assets');

const svg = await fs.readFile(source);
await fs.mkdir(rendererAssets, { recursive: true });

const sizes = [16, 24, 32, 48, 64, 128, 256];
const buffers = [];
for (const size of sizes) {
  const png = await sharp(svg, { density: 384 }).resize(size, size).png().toBuffer();
  buffers.push(png);
  if (size === 256) {
    await fs.writeFile(path.join(root, 'assets', 'icon.png'), png);
    await fs.writeFile(path.join(rendererAssets, 'icon.png'), png);
  }
  if (size === 32) {
    await fs.writeFile(path.join(root, 'assets', 'tray.png'), png);
    await fs.writeFile(path.join(rendererAssets, 'tray.png'), png);
  }
}

const ico = await pngToIco(buffers);
await fs.writeFile(path.join(root, 'assets', 'icon.ico'), ico);
console.log(`Built icon.ico (${sizes.join(', ')}px), icon.png and tray.png`);
