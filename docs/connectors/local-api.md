# Local API

Programs and scripts on the same computer can read the notes, and create or edit them if the person allows it.

Turn it on in **Settings → Data and privacy → Local API**. It is off until you do.

- Address: `http://127.0.0.1:4817` (the port can be changed). It listens on the loopback address only, so nothing on the network reaches it.
- Every request needs `Authorization: Bearer <token>`. The token is on the settings page; making a new one stops the old one at once.
- Requests with an `Origin` header, or with a `Host` other than `127.0.0.1:<port>` or `localhost:<port>`, are refused. Web pages cannot use the API.
- **Allow changes** is a separate switch, also off. Without it `POST` and `PATCH` answer `403 writes_disabled`.
- Treat the token like a password: whoever has it can read every note.

In Windows PowerShell use `curl.exe` (plain `curl` is something else there).

```sh
curl -H "Authorization: Bearer $ACAI_TOKEN" "http://127.0.0.1:4817/v1/notes?limit=10"
```

Answers are JSON. Times are ISO 8601 in UTC. Transcript times are milliseconds from the start of the recording. An error looks like `{"error":{"code":"not_found","message":"…"}}`.

## Reading

| Request | Answer |
| --- | --- |
| `GET /v1/notes` | `{ notes, nextCursor }`, newest first, without the trash and the sample note. |
| `GET /v1/notes/{id}` | One note, with `markdown` (the person's notes) and `aiMarkdown`. Mentions of people and links to other notes come as plain words. |
| `GET /v1/notes/{id}/transcript` | `{ segments: [{ id, source, speaker, startMs, endMs, text, final, redacted }] }`. Redacted lines have empty text. Lines hidden because the microphone only repeated the other side are left out. |
| `GET /v1/folders` | `{ folders: [{ id, parentId, name, description }] }` |
| `GET /v1/tasks` | `{ tasks: [{ id, title, done, dueAt, noteId, owner }] }`, the action items of the notes, nearest date first. `status=done` for the finished ones, `note={id}` for one note, `limit` up to 1000. |
| `GET /v1/tags` | `{ tags: [{ id, name, color }] }` |
| `GET /v1/people` | `{ people: [{ id, name, email, isMe, company, jobTitle }] }` |
| `GET /v1/profile` | `{ profile: { name, role, company, work, people: [{ name, about }], words: [{ word, meaning }] } }`, what the person wrote about themselves. `403` with `profile_disabled` until they turn on **Let your profile be read**. |
| `GET /v1/events?from=&to=` | `{ events }` from the connected calendars, by default the next seven days and at most a year. Açaí keeps the events of the last 30 days and the next 60. `404` when the app has no calendar feature. |

Parameters of `GET /v1/notes`:

- `limit`: 1 to 200, 50 by default.
- `cursor`: the `nextCursor` of the previous page. It is `null` on the last one.
- `q`: words to find in titles and notes (not transcripts). Accents are ignored; each word matches from its beginning.
- `folder`: a folder id. Its subfolders are included.

## Writing

`POST /v1/notes`, `Content-Type: application/json`, at most 2 MB:

```json
{
  "title": "Call with Acme",
  "markdown": "## Next steps\n\n- send the proposal",
  "externalId": "crm-4821",
  "createdAt": "2026-01-05T14:00:00-03:00",
  "folderId": "…",
  "transcript": [{ "speaker": "Ana", "text": "Good morning", "startMs": 0, "endMs": 1500 }]
}
```

Every field is optional. `markdown` is limited to 200,000 characters. With an `externalId`, sending the same request again creates nothing: the answer is `200 { "id": "…", "created": false }` with the first note's id, even if that note is in the trash. A new note answers `201 { "id": "…", "created": true }`. Notes created here have source `import`.

`PATCH /v1/notes/{id}` takes `updatedAt` plus `title`, `markdown` or both, and answers with the note. `updatedAt` is the value you got when you read the note; if the note changed since, the answer is `409 conflict` and nothing is written, so read it again. `markdown` **replaces** the person's notes, so send the whole text: what comes back as it was read stays as it is in the note, with its mentions, links to other notes and formatting, and what you change has only what Markdown can say. AI notes and transcripts cannot be changed. If the note has a shared link, the change only goes to the page once you update it in the share window or edit what is shared.

## Status codes

`400` bad input · `401` missing or wrong token · `403` refused host or web page, or changes turned off · `404` nothing there · `405` method not allowed · `409` the note changed since it was read · `413` body too large · `415` not JSON · `423` the app is locked
