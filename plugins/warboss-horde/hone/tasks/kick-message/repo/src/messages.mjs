// Fields of every message type. All values are strings except `at`.
export const FIELDS = {
  join: { required: ['from'], optional: [] },
  leave: { required: ['from'], optional: [] },
  say: { required: ['from', 'text'], optional: ['replyTo'] },
  typing: { required: ['from'], optional: [] },
  promote: { required: ['from', 'target'], optional: [] },
};

// What is wrong with the message, or null when it is well formed.
export function problemWith(message) {
  if (!Object.hasOwn(FIELDS, message?.type)) return `unknown message type: ${message?.type}`;
  if (!Number.isFinite(message.at)) return 'at must be a number';
  const { required, optional } = FIELDS[message.type];
  for (const f of required) if (typeof message[f] !== 'string' || message[f] === '') return `${f} is required`;
  for (const f of optional) if (message[f] !== undefined && typeof message[f] !== 'string') return `${f} must be text`;
  return null;
}
