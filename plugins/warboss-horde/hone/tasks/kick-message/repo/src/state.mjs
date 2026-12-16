export const emptyState = () => ({ users: {}, typing: [] });

const without = (list, name) => list.filter((n) => n !== name);

// The state after an event. Used for live messages and for replay, so it may only look at the state and the event.
export function apply(state, event) {
  switch (event.type) {
    case 'join': {
      const role = Object.keys(state.users).length === 0 ? 'moderator' : 'member';
      return { ...state, users: { ...state.users, [event.from]: { role } } };
    }
    case 'leave': {
      const { [event.from]: _gone, ...users } = state.users;
      return { ...state, users, typing: without(state.typing, event.from) };
    }
    case 'say':
      return { ...state, typing: without(state.typing, event.from) };
    case 'typing':
      return { ...state, typing: [...without(state.typing, event.from), event.from] };
    case 'promote':
      return { ...state, users: { ...state.users, [event.target]: { role: 'moderator' } } };
    default:
      return state;
  }
}
