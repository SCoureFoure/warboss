// Every assertion follows from TASK.md, README.md or the existing code of this task's repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (f) => import(pathToFileURL(path.resolve(process.env.TASK_DIR, f)).href);
const { findConfig } = await load('src/find-config.mjs');
const { loadConfig } = await load('src/load.mjs');

// Builds a tree in a fresh temp folder: names ending in "/" are folders, everything else is a file.
function tree(...entries) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'finder-')));
  for (const e of entries) {
    const [name, text = '{}'] = [].concat(e);
    const full = path.join(base, name);
    if (name.endsWith('/')) fs.mkdirSync(full, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, text);
    }
  }
  return (...p) => path.join(base, ...p);
}

test('finds the config in the start folder', () => {
  const at = tree('repo/.git/', 'repo/a/.tool.json');
  assert.equal(findConfig(at('repo/a')), at('repo/a/.tool.json'));
});

test('the nearest one wins', () => {
  const at = tree('repo/.git/', 'repo/.tool.json', 'repo/a/.tool.json', 'repo/a/b/c/');
  assert.equal(findConfig(at('repo/a/b/c')), at('repo/a/.tool.json'));
});

test('the repo root itself is searched', () => {
  const at = tree('repo/.git/', 'repo/.tool.json', 'repo/a/b/');
  assert.equal(findConfig(at('repo/a/b')), at('repo/.tool.json'));
  assert.equal(findConfig(at('repo')), at('repo/.tool.json'));
});

test('never looks above the repo root', () => {
  const at = tree('.tool.json', 'repo/.git/', 'repo/a/');
  assert.equal(findConfig(at('repo/a')), null);
  assert.equal(findConfig(at('repo')), null);
});

test('a .git file marks the root too, as in worktrees and submodules', () => {
  const at = tree('outer/.git/', 'outer/.tool.json', ['outer/sub/.git', 'gitdir: ../.git/modules/sub'], 'outer/sub/a/');
  assert.equal(findConfig(at('outer/sub/a')), null);
});

test('outside a git repo only the start folder is searched', () => {
  const at = tree('home/.tool.json', 'home/x/y/', 'home/z/.tool.json');
  assert.equal(findConfig(at('home/x/y')), null);
  assert.equal(findConfig(at('home/z')), at('home/z/.tool.json'));
});

test('a relative start folder still gives an absolute path', () => {
  const at = tree('repo/.git/', 'repo/.tool.json', 'repo/a/b/');
  const before = process.cwd();
  process.chdir(at('repo/a'));
  try {
    assert.equal(findConfig('b'), at('repo/.tool.json'));
    assert.equal(findConfig('.'), at('repo/.tool.json'));
  } finally {
    process.chdir(before);
  }
});

test('loadConfig works from a subfolder and keeps entries relative to the config', () => {
  const at = tree('repo/.git/', ['repo/.tool.json', '{"entries":["src/main.js","../shared/util.js"]}'], 'repo/a/b/');
  assert.deepEqual(loadConfig(at('repo/a/b')), {
    file: at('repo/.tool.json'),
    entries: [at('repo/src/main.js'), at('shared/util.js')],
  });
});

test('loadConfig still says so when there is no config', () => {
  const at = tree('.tool.json', 'repo/.git/', 'repo/a/');
  assert.throws(() => loadConfig(at('repo/a')), /no \.tool\.json found/);
});
