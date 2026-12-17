import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/load.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tool-'));

test('loads the config of the current folder', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '.tool.json'), '{"entries":["a.js","../b.js"]}');
  assert.deepEqual(loadConfig(dir), {
    file: path.join(dir, '.tool.json'),
    entries: [path.join(dir, 'a.js'), path.join(path.dirname(dir), 'b.js')],
  });
});

test('says so when there is no config', () => {
  assert.throws(() => loadConfig(tmp()), /no \.tool\.json found/);
});
