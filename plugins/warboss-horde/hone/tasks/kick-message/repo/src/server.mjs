import { problemWith } from './messages.mjs';
import { isAllowed } from './permissions.mjs';
import { apply } from './state.mjs';

const refuse = (error) => ({ ok: false, error });

export function handle(state, message) {
  const problem = problemWith(message);
  if (problem) return refuse(problem);
  if (!isAllowed(state, message)) return refuse(`${message.from} may not ${message.type}`);
  if (message.type === 'promote' && !state.users[message.target]) return refuse(`${message.target} is not in the room`);
  const event = { ...message };
  return { ok: true, event, state: apply(state, event) };
}
