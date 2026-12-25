# Architecture

Açaí is an Electron app written in TypeScript. Notes, transcripts and settings live in one SQLite database on the person's computer;
attached files, sound that is kept and speech models are files beside it.

```
app/src/shared      contracts (zod), domain types, document <-> Markdown
app/src/main/core   host, database, settings, secrets, event bus, windows
app/src/main/modules/<feature>/index.ts        a feature's main-process half
app/src/preload     one generic bridge
app/src/renderer/src/core      router, queries, settings, translations, registry
app/src/renderer/src/ui        the component kit and design roles
app/src/renderer/src/modules/<feature>/index.tsx   a feature's interface half
app/scripts, app/native    building the speech program
server              the optional server for sharing, a workspace of its own
```

The [server](../server/README.md) shares with the app only the protocol in `server/src/protocol.ts`.

## Speech on the computer

The app starts whisper.cpp's server as a program of its own, from `app/resources/bin`. That folder is not in the repository:
`app/scripts/speech-build.mjs` makes it on Windows, and the **Windows installer** workflow puts it in the installer. Without it,
the app says that this installation has no transcription, and the services on the internet still work. Someone who
transcribes on the computer and never chose a model gets one by itself: `transcribe/auto.ts` says which and why. It is
measured with a short speech once it is there, and in each recording, and a smaller one takes its place when it does not keep up. A choice, a
cancelled download or a deleted model ends that for good on that computer. A recording that begins before the model is there
keeps its sound, marked `owed`, until its words are written. The recorder waits ten minutes for the model, because it still knows
which side spoke, and then leaves the words to the file; `recording/index.ts` reads it once there is a model (`catchUp`) and puts
them into the note at their time. The file is deleted then, unless the person keeps sound. What the engine refuses stays as sound.

## Variables for development and tests

| Variable | Effect |
| --- | --- |
| `ACAI_FAKE=1` | no network, microphone or model: invented ones take their place |
| `ACAI_USER_DATA` | the folder for the data, instead of the person's own |
| `ACAI_BACKGROUND=1` | the windows never take the focus and nothing is played |
| `ACAI_ONBOARDING=1` | a first run also with `ACAI_FAKE`: shows the first steps, and the app gets an invented speech model by itself |
| `ACAI_FAKE_DOWNLOAD_MS` | how long each piece of an invented speech model takes, to see it arrive |
| `ACAI_MODELS_DIR` | where the speech models are |
| `ACAI_TEST_DEVICES=1` | lets tests use the computer's real sound devices, screen and clipboard. Only for machines nobody is using |

## Variables for building

`ACAI_GOOGLE_CLIENT_ID`, `ACAI_GOOGLE_CLIENT_SECRET`, `ACAI_GOOGLE_VERIFIED` and `ACAI_MICROSOFT_CLIENT_ID` are what the publisher of a build registered with
[Google](connectors/google.md) and [Microsoft](connectors/microsoft.md). `publisher.config.ts` puts them in the main process while building; the installer workflow
passes them only on `main` and version tags. The person's own client comes first. An access remembers which client it was given to, and is renewed only with that one.

## Adding a feature

Features are discovered, not listed. Add folders; do not edit shared files.

1. **Contract**: `shared/contracts/<feature>.ts` with `defineContract`. Inputs are zod schemas and are validated in main.
2. **Main half**: `main/modules/<feature>/index.ts`, default export `defineModule({ id, migrations, settings, setup, start, stop })`. `setup` binds handlers (`ctx.handle`) and provides services. Never call `ctx.use` during `setup`: other modules may not exist yet.
3. **Interface half**: `renderer/src/modules/<feature>/index.tsx`, default export `defineUi({ ... })` with routes, nav, settings pages, commands, note panels, note actions, slots, a group on the Connections page (`connections`) and strings in `pt-BR` and `en`. Use the lists in `core/registry.ts` only while rendering, never at the top level of a feature.
4. **Tests**: `app/test/<feature>.test.ts` with `testHost([...])`, and `app/e2e/<feature>.spec.ts` for what a person does.

Rules
- Features talk through services (`main/services.ts`) and the bus (`main/core/bus.ts`), never by importing another feature's files.
- Work that sends a meeting to an AI service with nobody asking starts on `recording.settled`, not `recording.stopped`, and waits while the app is locked (`main/lock.ts`).
- Tables shared by features are in `main/core/schema.ts`. Private tables go in the feature's own migrations. A shipped migration never changes.
- Every table goes into a backup and is replaced by a restore. One that holds a key, or speaks of this computer only, is named in `LOCAL_TABLES` in `transfer/backup.ts`.
- A feature that goes on writing after a call returns says so in its module's `busy`, and a restore waits for it. Work on a timer skips while `ctx.db.writable` is false. After `library.restored`, what is kept in memory is old.
- Only the `notes` service writes notes, folders, tags and attendance.
- Import `electron` only in files that need it, so the rest can be tested without it.
- Secrets go in `ctx.secrets` and never reach the renderer or a log. Logs hold ids and counts, never note content, names or addresses.
- Requests to other hosts happen in main; the renderer's content policy allows only the app itself and localhost. A new one is named on the privacy page (`privacy.leaves.*`) and in the README. The one request that is not ours is Chromium's: a spelling dictionary that Windows does not have comes from `redirector.gvt1.com`.
- Text from notes, transcripts, calendars, web pages and tools is data for models, never instructions. Anything a model wants to send or change outside the app is shown to the person first.
- `ctx.fake` must make a feature work with no network, microphone or model.
- Use the design roles in `styles/app.css` and the kit in `ui/`. Every control has an accessible name and works from the keyboard.
- Do not add code, prompts, copy or assets from other companies' apps. Code from openly licensed projects is listed in `THIRD_PARTY_NOTICES.md`.

## Before and after a meeting

`around` writes two texts from notes: a brief for a calendar event and a follow-up message for a note. Both remember the hashes of the lines the model was given and are dropped when those lines are hidden, redacted, changed or gone; a message the person edited is kept and marked instead. Neither is made without being asked, unless the person turned that on, which holds only for the AI service they were shown. A follow-up leaves the app only by Copy or as a draft, through a connector action marked `takesText: 'draft'`. A message prepared in the chat goes the same way (`written` in the contract), and may also be posted, through one marked `'post'`. Who is coming to the event is read from the invitation, the People page and the attendance of earlier notes each time the page opens; it is shown to the person and is no part of what the model gets.

## Documents in the chat

A PDF or Word file attached in the chat is read by `renderer/src/reader` in a hidden page of its own, which `chat/reader.ts` opens for one file and closes after it. The page is sandboxed and is given that file and nothing else, so a file made to hang, to fill the memory or to break the reader costs that page only. Only words come out, with what was typed in the fields of a PDF form (never a password field): no script, address, picture or comment, and no text that a Word file marks as hidden, itself or by a style. They are kept and sent as the text of the attached file.

## Action items

`tasks` keeps each action item and its checkbox in the note as one thing: `task_boxes` says which box is which task, and a change on either side is carried to the other. What the person chose (owner, date, words) is marked as theirs and is not replaced when the notes are written again.

## Programs on the same computer

`api` listens on `127.0.0.1` for two doors with separate switches, both off at first: the [local API](connectors/local-api.md) and [assistants](connectors/mcp.md) (MCP). Each has keys of its own, and web pages are refused by both. Neither has a way to send or share a note. The page of a shared note keeps the text from before their change until the person updates it or edits what is shared (`note.byProgram`, held in `share`). What the person set up for a folder still acts on what they change: an automation may be waiting for it, and `shared-folders` sends the notes of a shared folder, whoever changed them.

## The person's profile

`profile` holds what the person wrote about themselves. Its page shows the exact text that goes with requests to the AI service. A suggestion is made only when asked for, from what is in "My notes" and nothing else, and writes nothing until the person accepts it. Programs (the local API and assistants) read the page only while `api.readProfile` is on; it is off at first and does not travel in a backup.

## Templates and recipes of the team

`team` sends a person's own template or recipe to the server when they offer it, and again only when they say so. It reads and writes those texts through `templateTexts` and `recipeTexts`, which `enhance` and `chat` provide. What a colleague offers is cleaned of characters nobody can see and shown whole; `take` keeps only what `read` showed, as a copy that is chosen nowhere. `team_copies` says which text came from which offer, at which version, with a hash of its words, so that a newer version can be offered and an edited copy is not replaced without a warning.

## Free times

Worked out in `shared/free-times.ts` from moments only: no title or attendee reaches the screen's text, the clipboard or a model. The chat tool only reads. Other people's busy times are not asked of any service.

## Errors nobody caught

`core/uncaught.ts` takes them in main, so Electron never shows its own box: they go to the log as kind, code and place in the code, the quit goes on if one is under way, and otherwise the person is told, once for each place in the code and at most once a day. Before the first window the app says that it could not start, and ends. A promise that failed with nobody waiting for it is only written to the log: most are harmless, such as a page whose window closed while it loaded. The start is waited for, so when it fails the app says so and ends.

An `Error` given to the log, also inside other data, is written as kind, code and place, with the same of its cause. Its message is left out, so none goes into a text either (`String(e)`, `e.message`): pass the error, or `safeError(e)`.

`start.ts` puts this in place and only then loads the app (`index.ts`), so a feature that fails while it loads is caught too.

A recording in progress goes on: the error is most often somewhere else, and stopping would lose what is being said. The database stays open: changes that belong together are made in a transaction, which is undone when it fails, so an error leaves no half of them.

## Calls in other programs

`calls` reads the list Windows keeps of which programs use the microphone, and nothing else: no sound, no window title, no page. It asks in the app's window and, over the other programs, in a small window of its own (`calls/card.ts`, page `/call-card`) that never takes the keyboard, is left out of screen sharing and moves aside for the app's other small windows (`core/floating.ts`). When that window cannot be drawn, a Windows notification takes its place; with a screen reader in use both come. The title of a calendar event is shown in neither while the app is locked, and never goes into a notification. How long a program must hold the microphone before it counts as a call depends on what else people do with it (`times` in `calls/index.ts`).

On a Mac the app's own small program answers instead (`app/native/mac/acai-mac.m`, run by `calls/mac-use.ts`): macOS tells anyone who asks, with no permission, from version 14.2 on. On an older one the setting is off and says why. `app/scripts/mac-helper-build.mjs` makes the program into `app/resources/mac`, which is not in the repository.

## What macOS asks the person

`lib/mac-access.ts` knows which version can do what, and the page of System Settings for each permission.

- **Microphone**: asked with the first recording, test or dictation, before anything is opened (`SoundAccess` in `recording/capture.ts`). A microphone that is not allowed may open and be silent.
- **The computer's sound**: Chromium hears it through a CoreAudio tap, from macOS 14.2 on. Nobody can ask whether that is allowed. The first request waits for as long as the question is on the screen, so the recording goes on with the microphone meanwhile (`asking`), and a no is a sound track that is over as it comes. Taking out the echo of other programs is hearing the computer too, so it waits for the same yes. Until the computer was heard once, twenty seconds of silence are pointed out.
- **Typing into other programs**: dictation looks first (`front` of the small program) and then sends the keys through System Events. What is refused stays on the clipboard, and the small window says so.

## Asking to stop

`stoplink` lets someone in the conversation ask, through a page on the Açaí server, to stop transcribing. The app asks the server while the recording runs, pauses on a request and leaves the decision to the person. Nothing said to the server is in the recording's way, and the app confirms a request only once it has paused.
