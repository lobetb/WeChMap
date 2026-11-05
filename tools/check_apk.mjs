// Verifies that a built APK contains the web app and a loadable habitat grid.
// Usage: node tools/check_apk.mjs path/to/app.apk
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const apk = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'apk-'));
execFileSync('unzip', ['-q', apk, 'assets/public/*', '-d', dir]);
const pub = join(dir, 'assets/public');
for (const f of ['index.html', 'data/grid.json', 'data/grid.bin', 'data/belgium.geojson']) {
  if (!existsSync(join(pub, f))) throw new Error(`missing in APK: assets/public/${f}`);
}
const meta = JSON.parse(readFileSync(join(pub, 'data/grid.json')));
let bin = readFileSync(join(pub, 'data/grid.bin'));
if (bin[0] === 0x1f && bin[1] === 0x8b) bin = gunzipSync(bin);
const expected = meta.layers.length * meta.grid.cols * meta.grid.rows;
if (bin.length !== expected) throw new Error(`grid.bin decodes to ${bin.length} bytes, expected ${expected}`);
console.log(`APK OK: web app + habitat grid (${meta.layers.length} layers, soil=${meta.available.soil}, gbif=${meta.available.gbif})`);
