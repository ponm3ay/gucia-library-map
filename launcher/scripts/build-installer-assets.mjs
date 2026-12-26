import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const buildDir = path.join(root, 'build');
const iconPath = path.join(root, 'assets', 'icon.ico');
const sidebarSvgPath = path.join(root, 'assets', 'installer-sidebar.svg');

await fs.mkdir(buildDir, { recursive: true });
await fs.copyFile(iconPath, path.join(buildDir, 'installerIcon.ico'));
await fs.copyFile(iconPath, path.join(buildDir, 'uninstallerIcon.ico'));

const WIDTH = 164;
const HEIGHT = 314;

function encodeBmp24(rgb, width, height) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowSize * height;
  const buffer = Buffer.alloc(54 + pixelBytes);

  buffer.write('BM', 0, 'ascii');
  buffer.writeUInt32LE(buffer.length, 2);
  buffer.writeUInt32LE(54, 10);
  buffer.writeUInt32LE(40, 14);
  buffer.writeInt32LE(width, 18);
  buffer.writeInt32LE(height, 22);
  buffer.writeUInt16LE(1, 26);
  buffer.writeUInt16LE(24, 28);
  buffer.writeUInt32LE(0, 30);
  buffer.writeUInt32LE(pixelBytes, 34);
  buffer.writeInt32LE(2835, 38);
  buffer.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y += 1) {
    const sourceRow = height - 1 - y;
    for (let x = 0; x < width; x += 1) {
      const source = (sourceRow * width + x) * 3;
      const target = 54 + y * rowSize + x * 3;
      buffer[target] = rgb[source + 2];
      buffer[target + 1] = rgb[source + 1];
      buffer[target + 2] = rgb[source];
    }
  }
  return buffer;
}

const { data, info } = await sharp(await fs.readFile(sidebarSvgPath), { density: 288 })
  .resize(WIDTH, HEIGHT, { fit: 'fill' })
  .removeAlpha()
  .toColourspace('srgb')
  .raw()
  .toBuffer({ resolveWithObject: true });

if (info.width !== WIDTH || info.height !== HEIGHT || info.channels !== 3) {
  throw new Error(`Unexpected sidebar render: ${JSON.stringify(info)}`);
}

const bmp = encodeBmp24(data, WIDTH, HEIGHT);
await fs.writeFile(path.join(buildDir, 'installerSidebar.bmp'), bmp);
await fs.writeFile(path.join(buildDir, 'uninstallerSidebar.bmp'), bmp);

console.log(`Built installer assets: 164×314 sidebar BMP, icons in ${buildDir}`);
