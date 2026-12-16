// Version stamp for every run: records which plugin version and delegate-skill text ran.
// Used by hone-loop phase 1 so each run can be traced to the skill version that produced it.
// See specs/hone-loop.spec.md (D2, D3).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Absolute path of the plugin root (the directory above this script's directory).
export const DEFAULT_PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

// `version` from `<pluginRoot>/.claude-plugin/plugin.json` when a non-empty string, else null; never throws.
function pluginVersion(pluginRoot) {
  try {
    const raw = fs.readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8');
    const version = JSON.parse(raw).version;
    return typeof version === 'string' && version !== '' ? version : null;
  } catch {
    return null;
  }
}

// First 12 hex chars of SHA-256 over `skills/delegate/SKILL.md` with CRLF normalised to LF, else null; never throws.
function skillHash(pluginRoot) {
  try {
    const text = fs
      .readFileSync(path.join(pluginRoot, 'skills', 'delegate', 'SKILL.md'), 'utf8')
      .replace(/\r\n/g, '\n');
    return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

// Stamp for the plugin at `pluginRoot`. Each field fails independently; never throws.
export function versionStamp(pluginRoot) {
  return { plugin_version: pluginVersion(pluginRoot), skill_hash: skillHash(pluginRoot) };
}
