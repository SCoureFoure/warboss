const WHO = {
  join: 'outsider',
  leave: 'member',
  say: 'member',
  typing: 'member',
  promote: 'moderator',
};

export function isAllowed(state, message) {
  const role = state.users[message.from]?.role;
  const who = WHO[message.type];
  if (who === 'outsider') return role === undefined;
  if (who === 'member') return role !== undefined;
  return who === 'moderator' && role === 'moderator';
}
