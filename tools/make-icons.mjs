// Render PWA PNG icons from the SVG sources in ../icons/.
//
//   cd tools && npm install && node make-icons.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.join(here, '..', 'icons');

const jobs = [
  { src: 'icon.svg', out: 'icon-192.png', size: 192 },
  { src: 'icon.svg', out: 'icon-512.png', size: 512 },
  { src: 'icon.svg', out: 'apple-touch-icon.png', size: 180, background: '#07090f' },
  { src: 'maskable.svg', out: 'maskable-512.png', size: 512, background: '#07090f' },
];

for (const { src, out, size, background } of jobs) {
  const svg = fs.readFileSync(path.join(iconsDir, src), 'utf8');
  const opts = { fitTo: { mode: 'width', value: size } };
  if (background) opts.background = background;
  const png = new Resvg(svg, opts).render().asPng();
  fs.writeFileSync(path.join(iconsDir, out), png);
  console.log(`wrote icons/${out} (${size}x${size}, ${png.length} bytes)`);
}
