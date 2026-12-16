# chat-room

One chat room, driven by messages.

- `handle(state, message)` in `src/server.mjs` returns `{ ok: true, event, state }`, or `{ ok: false, error }` when the
  message is refused. A refused message changes nothing.
- The log of accepted events is the only thing saved. After a restart, `replay(lines)` in `src/history.mjs` must give
  exactly the state the room had before.
- `describe(event)` in `src/format.mjs` gives the line shown in the room for an event.
- `at` is the time in milliseconds. Every message has it. Nothing reads the clock.
- Only people who are in the room can be shown as typing.

| message | who | fields |
| --- | --- | --- |
| `join` | anyone not in the room; the first person in an empty room becomes moderator | `from` |
| `leave` | members | `from` |
| `say` | members | `from`, `text`, `replyTo?` |
| `typing` | members | `from` |
| `promote` | moderators | `from`, `target` |
