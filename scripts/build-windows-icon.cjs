const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { PNG } = require("pngjs");

const renderer = join(__dirname, "..", "dist", "renderer");
const artwork = readFileSync(join(renderer, "icon.png"));
const source = PNG.sync.read(artwork);
const large = new PNG({ width: 256, height: 256 });

// Keep the original artwork and add the larger size required by the packager.
for (let y = 0; y < large.height; y++) {
  for (let x = 0; x < large.width; x++) {
    const sourceX = Math.floor(x * source.width / large.width);
    const sourceY = Math.floor(y * source.height / large.height);
    const offset = (sourceY * source.width + sourceX) * 4;
    source.data.copy(large.data, (y * large.width + x) * 4, offset, offset + 4);
  }
}

const images = [
  { width: source.width, height: source.height, png: artwork },
  { width: large.width, height: large.height, png: PNG.sync.write(large) },
];
const directory = Buffer.alloc(6 + 16 * images.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(images.length, 4);
let offset = directory.length;
for (const [index, { width, height, png }] of images.entries()) {
  const entry = 6 + index * 16;
  directory[entry] = width % 256;
  directory[entry + 1] = height % 256;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(png.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += png.length;
}
writeFileSync(join(renderer, "icon.ico"), Buffer.concat([directory, ...images.map(image => image.png)]));
