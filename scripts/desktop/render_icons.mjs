// Renders the app icon set from the single tracked master `src/app/icon.png`,
// the operator-approved full-bleed artwork used byte-for-byte as supplied.
// Repeat with: node scripts/desktop/render_icons.mjs
// Output: src-tauri/icons/icon.{png,icns,ico}; every size is resampled from the
// master PNG with the pinned resvg renderer, nothing is downloaded and no
// platform tool is required. A second run produces identical output.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

// SHA-256 of the full-bleed master. Its provenance is the T0415 trace: a
// one-off crop of the T0410 operator artwork to the tile, with the dark
// background extended to the edges and the baked shadow and light fringe
// removed. Rendering from any other master would silently change the shipped
// artwork.
const MASTER_SHA256 =
  "d5b67cd7f4ed6d259f2b72d46330631a5ca0c5ac3c651526190c3e167eeb536e";

const root = new URL("../../", import.meta.url);
const master = await readFile(new URL("src/app/icon.png", root));
const digest = createHash("sha256").update(master).digest("hex");
if (digest !== MASTER_SHA256)
  throw new Error(
    `src/app/icon.png digest ${digest} is not the approved master`,
  );
// Full-bleed means every pixel is opaque: a transparent margin would bring back
// the grey plate that macOS draws behind non-full-bleed icons.
requireOpaquePng(master);

await initWasm(
  readFile(new URL("node_modules/@resvg/resvg-wasm/index_bg.wasm", root)),
);

// resvg rasterises SVG only, so the master PNG is embedded as a full-canvas
// image; every output size is a resample of the untouched master pixels.
const { width, height } = pngSize(master);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${master.toString("base64")}"/></svg>`;

const png = (size) =>
  Buffer.from(
    new Resvg(svg, { fitTo: { mode: "width", value: size } }).render().asPng(),
  );

// ICNS: PNG payloads keyed by the standard type codes (size in pixels).
const ICNS = [
  ["ic11", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
];
const chunks = ICNS.map(([type, size]) => {
  const data = png(size);
  const head = Buffer.alloc(8);
  head.write(type, 0, "ascii");
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
});
const icnsHead = Buffer.alloc(8);
icnsHead.write("icns", 0, "ascii");
icnsHead.writeUInt32BE(8 + chunks.reduce((sum, c) => sum + c.length, 0), 4);

// ICO: PNG-compressed entries.
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const images = ICO_SIZES.map(png);
const icoHead = Buffer.alloc(6);
icoHead.writeUInt16LE(1, 2);
icoHead.writeUInt16LE(images.length, 4);
let offset = 6 + 16 * images.length;
const entries = images.map((data, i) => {
  const entry = Buffer.alloc(16);
  const size = ICO_SIZES[i];
  entry.writeUInt8(size === 256 ? 0 : size, 0);
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += data.length;
  return entry;
});

const out = (name) => new URL(`src-tauri/icons/${name}`, root);
await writeFile(out("icon.png"), png(512));
await writeFile(out("icon.icns"), Buffer.concat([icnsHead, ...chunks]));
await writeFile(
  out("icon.ico"),
  Buffer.concat([icoHead, ...entries, ...images]),
);

// Reads width and height from the PNG IHDR chunk (bytes 16-23, big-endian).
function pngSize(buffer) {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// Refuses any master with a pixel whose alpha is below 255. Supports 8-bit
// RGB (opaque by definition) and 8-bit RGBA, non-interlaced; anything else is
// refused rather than guessed.
function requireOpaquePng(buffer) {
  const signature = "\x89PNG\r\n\x1a\n";
  if (buffer.toString("latin1", 0, 8) !== signature)
    throw new Error("src/app/icon.png is not a PNG");
  const { width, height } = pngSize(buffer);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const interlace = buffer[28];
  const channels = { 2: 3, 6: 4 }[colorType];
  if (bitDepth !== 8 || !channels || interlace !== 0)
    throw new Error(
      `src/app/icon.png must be 8-bit RGB or RGBA, non-interlaced (depth ${bitDepth}, colour type ${colorType}, interlace ${interlace})`,
    );
  if (channels === 3) return;

  let data = Buffer.alloc(0);
  for (let at = 8; at < buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.toString("latin1", at + 4, at + 8);
    if (type === "IDAT")
      data = Buffer.concat([data, buffer.subarray(at + 8, at + 8 + length)]);
    at += 12 + length;
  }
  const stride = width * channels;
  const raw = inflateSync(data);
  if (raw.length !== (stride + 1) * height)
    throw new Error("src/app/icon.png has unexpected image data size");

  // Undo the per-row PNG filters, keeping only the previous row, and check alpha.
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = Buffer.from(
      raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)),
    );
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      if (filter === 1) row[i] = (row[i] + left) & 255;
      else if (filter === 2) row[i] = (row[i] + up) & 255;
      else if (filter === 3) row[i] = (row[i] + ((left + up) >> 1)) & 255;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        row[i] = (row[i] + predictor) & 255;
      } else if (filter !== 0)
        throw new Error(`src/app/icon.png uses unknown PNG filter ${filter}`);
    }
    for (let x = 3; x < stride; x += 4)
      if (row[x] !== 255)
        throw new Error(
          `src/app/icon.png is not fully opaque: pixel (${(x - 3) / 4}, ${y}) has alpha ${row[x]}`,
        );
    previous = row;
  }
}
