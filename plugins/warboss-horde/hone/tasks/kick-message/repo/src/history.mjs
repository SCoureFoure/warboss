import { apply, emptyState } from './state.mjs';

// Column order per event type in a saved line. Lines written by older versions must stay readable.
const COLUMNS = {
  join: ['from'],
  leave: ['from'],
  say: ['from', 'text', 'replyTo'],
  typing: ['from'],
  promote: ['from', 'target'],
};

export const encode = (event) =>
  JSON.stringify([event.type, event.at, ...(COLUMNS[event.type] ?? []).map((c) => event[c] ?? null)]);

export function decode(line) {
  const [type, at, ...values] = JSON.parse(line);
  const event = { type, at };
  (COLUMNS[type] ?? []).forEach((c, i) => {
    if (values[i] !== null && values[i] !== undefined) event[c] = values[i];
  });
  return event;
}

export const replay = (lines) => lines.map(decode).reduce(apply, emptyState());
