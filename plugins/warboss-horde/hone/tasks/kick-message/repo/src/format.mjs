export function describe(event) {
  switch (event.type) {
    case 'join':
      return `${event.from} joined`;
    case 'leave':
      return `${event.from} left`;
    case 'say':
      return event.replyTo ? `${event.from} (to ${event.replyTo}): ${event.text}` : `${event.from}: ${event.text}`;
    case 'typing':
      return `${event.from} is typing`;
    case 'promote':
      return `${event.from} made ${event.target} a moderator`;
    default:
      return '';
  }
}
