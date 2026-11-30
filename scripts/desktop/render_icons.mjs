// Renders the app icon set from the single tracked master `src/app/icon.png`,
// the operator-approved artwork used byte-for-byte as supplied.
// Repeat with: node scripts/desktop/render_icons.mjs
// Output: src-tauri/icons/icon.{png,icns,ico}; every size is resampled from the
// master PNG with the pinned resvg renderer, nothing is downloaded and no
// platform tool is required. A second run produces identical output.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { initWasm, Resvg } from "@resvg/resvg-wasm";

// SHA-256 of the operator-approved reference (see the T0410 trace). Rendering
// from any other master would silently change the shipped artwork.
const MASTER_SHA256 =
  "4c2c8292493300fad0002c92b9425ad81bce046c66450128b77a3b30f050373d";

const root = new URL("../../", import.meta.url);
const master = await readFile(new URL("src/app/icon.png", root));
const digest = createHash("sha256").update(master).digest("hex");
if (digest !== MASTER_SHA256)
  throw new Error(
    `src/app/icon.png digest ${digest} is not the approved master`,
  );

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
