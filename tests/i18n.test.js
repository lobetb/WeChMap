import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { _dictionaries as D } from '../src/i18n.js';

const SPECIES = JSON.parse(readFileSync(new URL('../src/species.json', import.meta.url)));
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

test('French and English dictionaries have the same keys and placeholders', () => {
  const en = Object.keys(D.en).sort();
  const fr = Object.keys(D.fr).sort();
  assert.deepEqual(fr, en);
  // sp.otherNames intentionally lists the *other* languages' names
  for (const k of en) if (k !== 'sp.otherNames') assert.equal(placeholders(D.fr[k]), placeholders(D.en[k]), k);
});

test('every key used in the source exists in the dictionary', () => {
  const src = ['main.js', 'native.js'].map((f) => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8')).join('\n');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const used = new Set([
    ...[...src.matchAll(/\btr?\('([a-zA-Z]+\.[a-zA-Z0-9]+)'/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n(?:-aria)?="([^"]+)"/g)].map((m) => m[1]),
  ]);
  assert.ok(used.size > 100, `only ${used.size} keys found`);
  for (const k of used) assert.ok(k in D.en, `missing key ${k}`);
});

test('every species has French habitat, tips and look-alikes', () => {
  for (const s of SPECIES) {
    const fr = s.i18n?.fr;
    assert.ok(fr?.habitat && fr?.tips, s.id);
    assert.equal(fr.lookalikes.length, s.lookalikes.length, s.id);
    fr.lookalikes.forEach((l, i) => assert.equal(l.risk, s.lookalikes[i].risk, s.id));
  }
});
