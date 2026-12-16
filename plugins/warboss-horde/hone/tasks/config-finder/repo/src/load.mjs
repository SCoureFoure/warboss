import fs from 'node:fs';
import path from 'node:path';

export const CONFIG_NAME = '.tool.json';

// The config that applies in `cwd`, with its entries as absolute paths.
export function loadConfig(cwd) {
  const file = path.resolve(cwd, CONFIG_NAME);
  if (!fs.existsSync(file)) throw new Error(`no ${CONFIG_NAME} found for ${cwd}`);
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { file, entries: (config.entries ?? []).map((e) => path.resolve(cwd, e)) };
}
