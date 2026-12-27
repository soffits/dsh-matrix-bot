# Changelog

## 0.7.0

- Runs on DSH 0.4 as well as 0.3. The workspace lists read each workspace's folder the way DSH 0.4 stores it.
- Needs `@soffits/dsh-plugin-sdk` 0.7.0.

## 0.6.0

- A room's session title now carries the conversation's name behind the room: `Matrix-<person>-<room>-<name>`. DSH's title provider names it once, at the first model request after a typed message (by default on the chat's own model). Renaming the room, with `!rename` or in the client, changes only the room part. Without a title provider the title stays `Matrix-<person>-<room>`.
- Needs `@soffits/dsh-plugin-sdk` 0.4.0.

## 0.5.0

- Each account keeps its files in a directory of its own, `$DSH_HOME/matrix/accounts/<account>/`: the login, the sync position and the crypto store, `state.json` and the default recovery key. Pointing the bot at another homeserver or user used to carry over the old sync position, rooms and recovery key; now it starts clean, and pointing it back finds the first account as it was. A store from before this change is moved in on the first start when its stored login names the configured account, and otherwise moved untouched to `quarantine/` before the bot logs in afresh. A `recoveryKeyFile` you set is not moved. Changing only the homeserver in the settings now reconnects too. Proposed by @iia-arg in #25.

## 0.4.0

Fixes from an outside security review (thanks to @neuhaus):

- The homeserver must be HTTPS. A plain `http://` one is refused unless `allowInsecureHttp` is set, which is meant for local test servers only. The data folders stay private (0700), temporary files get random names, and text from people outside `allowedUsers` is no longer copied into prompts when someone replies to it. The README now says that everyone in `allowedUsers` is trusted with the DSH host.
- `!sessions` and `!workspace` list and switch only the sessions and workspaces that belong to the person in that room. A session that is running in another person's room can't be taken over. Sessions no room has shown (Web chats, jobs, subagents) stay usable from any room.
- `matrix_send` and the `matrixRooms` service send to and list only the rooms of the session's own person. A session no room has shown acts as the host and reaches every room.
- Files an agent sends are opened without following a symlink and checked for size on the open file, and an inline image in an answer needs a real image extension and real image bytes. The bot's own login, state, spool, password and recovery key files are never sent.
- A Space is adopted only from the person who made or administers it, a Space that belongs to someone else is refused, and only rooms added by its owner are joined.
- The room's encryption is checked before every media upload, so a room that turned encryption on later never gets a plain upload.
- Received media is held to its real size, names such as `..` are replaced by the event id, a message handled twice overwrites its own file, and files older than 30 days are removed at start.

## 0.3.3

- Runs on DeepSeek Harness 0.3 as well as 0.2: the supported range now ends below 0.4.0 instead of 0.3.0. Nothing else changed.

## 0.3.2

- The `matrix_send` description the model reads no longer names the harness, so it reads the same on any harness.

## 0.3.1

- The shared helpers now come from `@soffits/dsh-plugin-sdk` (its `/channel` part), which replaced `@soffits/dsh-channel-core`; nothing else changed.

## 0.3.0

- Session handling (finding, creating and claiming a room's session, admitting prompts once, recording notes, reading answers and titles) and the `dsh-matrix` request spool now come from `@soffits/dsh-channel-core` instead of a copy.
- A message for an archived session that this DSH cannot unarchive is logged instead of silently going unanswered.
- The subagent status message is the one the Telegram bot shows: subagents started by subagents are listed under their parent, each line has the model and time (refreshed once a minute while running), failures say why, and long lists fold their oldest finished lines. `!agents` shows each subagent's state, model, time and last report, also for runs before a restart. Both now say "subagent" instead of "helper".

## 0.2.2

- The answer, silent marker, model, voice and sender logic now comes from `@soffits/dsh-channel-core`, the package shared with the Telegram bot, instead of a copy. While an answer streams, a trailing `[SILENT]` that is still being written after real text no longer flashes in the room.
- `@deepseek-ai/schemastery` is a peer dependency, so the bot uses the harness's own copy and an update never brings a private one.

## 0.2.1

- `!model` and `!effort` switch only the room's session. They used to go through the Web UI's model picker, which also saves every pick as the default for new sessions, so a switch in one room changed the model every other new session started on. The model is still checked with the host before the switch, and `/reset` in the room still starts on the room's pick.

## 0.2.0

- Prompts carry metadata only: the sender on `source.principal` (the room is now `chat: { id, name }`, was `room`), and the send time and the replied-to message on `source.envelope` (`sentAt`, `replyTo`), the shape [dsh-message-context](https://github.com/soffits/dsh-message-context) reads. The bot no longer adds its own `matrix-sender` notice or reply text; install dsh-message-context to show the model who wrote each message.

## 0.1.0

First release: a Matrix bot for DSH with end-to-end encryption (cross-signing, recovery key, key backup), a private Space per allowed person with one room per session, rooms joined from the Space or made with `!new`, streamed answers, typing notices and working reactions, files and voice messages, tool approvals and agent questions answered with reactions, Telegram-style commands published for bot command completion, `Matrix-<person>-<task>` session titles, the `matrixRooms` send service, the `matrix_send` tool and the `dsh-matrix` command.
