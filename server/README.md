# Açaí server

Optional. The desktop app is complete without it; a server adds accounts, workspaces and sharing for people who choose to run one.

One Node 24 process and one SQLite file.

## Run

Both commands read the settings below from the environment, so export them first:

```sh
npm ci
export ACAI_PUBLIC_URL=https://acai.example.org
export ACAI_TRUST_PROXY=1   # only behind a reverse proxy, which an https:// address needs
npm run cli -w @acai/server -- create-workspace "Our team" you@example.org
npm start -w @acai/server
```

`create-workspace` prints (or emails) the link with which the first owner creates an account. Everyone else joins by invitation.

With Docker, from the repository root:

```sh
docker build -f server/Dockerfile -t acai-server .
docker run -d --name acai --restart unless-stopped -p 127.0.0.1:8787:8787 -v acai-data:/data \
  -e ACAI_PUBLIC_URL=https://acai.example.org -e ACAI_TRUST_PROXY=1 acai-server
docker exec acai node src/cli.ts create-workspace "Our team" you@example.org
```

The port is published to this machine only, for a reverse proxy that serves HTTPS and sets `X-Forwarded-For`.
Without `ACAI_TRUST_PROXY=1` behind such a proxy, all visitors share its address, and one person guessing
passwords blocks sign-in for everyone. Never set it when visitors reach the server directly.

## Settings

| Variable | Meaning | Default |
| --- | --- | --- |
| `ACAI_PUBLIC_URL` | Address people use. Use `https://` anywhere but on your own machine. | `http://localhost:8787` |
| `ACAI_PORT`, `ACAI_HOST` | Where to listen. The Docker image listens on `0.0.0.0`. | `8787`, `127.0.0.1` |
| `ACAI_DATA` | Folder with the database. | `./data` (`/data` in Docker) |
| `ACAI_SMTP_URL` | `smtp://user:password@host:587` or `smtps://…:465`, for magic links and invitations. Percent-encode characters such as `#`, `/`, `%` and `@` in the user and password (`#` is `%23`). | none |
| `ACAI_MAIL_FROM` | Sender address. | `acai@<host of the public URL>` |
| `ACAI_TRUST_PROXY` | `1` only behind a reverse proxy that sets `X-Forwarded-For`; rate limits then count per visitor. | off |
| `ACAI_SHARE_QUOTA_MB` | Most note text one person can keep on the server, in shared copies and shared folders. | `200` |
| `ACAI_SECRET` | Encrypts the AI keys that administrators save, at least 32 characters. Only needed for [questions about shared notes](#questions-about-shared-notes). | none: questions cannot be turned on |
| `ACAI_AI_ADDRESSES` | AI servers of your own that administrators may choose, separated by commas, such as `http://ollama:11434/v1`. `http://` only inside your own network. | none |

Without SMTP, whoever invites someone receives the invitation link and passes it on. That person could open it themselves, so on a server shared by teams that do not trust each other, set up SMTP.

## Accounts and roles

| Role | Can |
| --- | --- |
| Owner | everything, including naming other owners |
| Admin | invite and remove people, change roles, read the audit log |
| Member | use the workspace, share into it and offer templates and recipes |
| Viewer | read what is shared with them, and make private or revoke what they shared before |

A forgotten password on a server without email: `node src/cli.ts sign-in-link you@example.org`.

## Asking to stop transcribing

While recording, someone signed in from the app can make a link, `/r/…`, for the others in the conversation. Its page names only the account holder, works without scripts or an account, and has one button that asks them to stop. The app asks the server every few seconds while the recording runs; on a request it pauses and leaves the decision to the person. The page says only whether the request was sent and whether the app confirmed receiving it.

The server keeps, for each link, when it was made and last asked about and when a request was made and confirmed, and not who asked. The network address of whoever asks is held only in memory, for up to 12 hours, to limit repeated requests. A link is removed when the recording ends, and in any case after 12 hours. Unknown addresses and repeated requests are limited, and the page says when a request was not passed on.

## Sharing

A shared note is a copy on the server with its own unguessable link, `/s/…`. Who can open it:

| Visibility | Who |
| --- | --- |
| Private | the person who shared it and the members they name |
| Workspace | every member of the workspace |
| Public | anyone with the link |

The transcript is included only when asked for. Images are not uploaded: the page says where one was. A link can expire, and an expired copy is deleted 30 days later. When someone is removed from a workspace, what they shared there is deleted.

The app picks a link's id before it asks for the link, and numbers its changes. A request that arrives twice does nothing the second time, one that arrives late is refused, and a revoked id is remembered for 30 days so that no late request can bring the link back. This needs server 0.2 or newer: on an older one the app can stop links but not make them.

Revoking a link removes the copy from the database and from its write-ahead log. Backups made before that still hold it, and the server does not wipe the disk underneath.

 Pages are in Portuguese and English, ask search engines to stay away and load nothing from other hosts.

Workspace rules (`PUT /api/v1/workspaces/:id/policy`) can turn off public links and transcripts, cap how long links live and delete shares left untouched; a stricter rule also applies to what is already shared.

Someone of the workspace who opens the link of a private note they are not named on can ask for access. The person who shared it sees the request on the "Shared with me" page (and gets an email, with SMTP set up) and allows or declines it; a declined person cannot ask again for that note. The page says the same for an address that leads nowhere, so asking reveals nothing about which notes exist.

The person who shared a note can invite someone outside the workspace to read it, from the note's page or with `POST /api/v1/shares/:share/guests {"email": …}`. That person gets an address of their own, `/g/…`, that reads this one note with no account. Whoever has the address can read it, so it is as safe as their mailbox. It follows the share's expiry, stops when the invitation is removed or the share is deleted, and is replaced when the same address is invited again; making the note private ends it, and after an expired share is renewed it stays without access until the owner gives it back (on the note’s page, or `POST /api/v1/shares/:share/guests/:id/resume`). A workspace that turns off public links also refuses these invitations and removes the ones there are. Without email set up, the address is given back to whoever invited, to send themselves. Inviting the address of someone already in the workspace names them on the note instead. Each person may send 20 invitations an hour, one address gets at most 3 messages an hour, and a note holds 50 outside readers.

## Shared folders and comments

A member can share a folder with named people, as editors or viewers, or with the whole workspace. This is not a [group space](#group-spaces), which only lists notes shared by link.
The app keeps the notes' titles and text in step; transcripts and attachments stay on each person's computer.
Every note has a version on the server: an edit made from an old one is refused, and the app keeps both.

- A workspace **viewer** reads and comments, whatever the folder says.
- Removing someone from a folder, or from the workspace, ends their access at once. Their app deletes the
  copies it received the next time it syncs; notes they wrote themselves stay with them.
- A folder whose owner leaves the workspace passes to the workspace's longest-standing owner.
- Comments on a shared link are for the workspace's people: someone who only holds a public link does not see them.
- A mention (`@name` or `@email` of someone who can read the note) shows on their *Shared with me* page. With
  SMTP set up, they also get an email with the address of the note, and nothing of what it says.
- The workspace's retention setting applies to shared links, not to notes in shared folders.

## Templates and recipes for colleagues

A person can offer a note template or a chat recipe to their workspace, or to some of its groups. The server keeps the text; colleagues read it in the app and take a copy of their own, which no later change here reaches. When its words change, the offer gets a new version, and the app offers that one too.

- `GET /api/v1/offers`: one's own and those one may read, in every workspace, without the texts. `GET /api/v1/offers/:uuid` gives one whole, with the address of whoever offers it. To anyone else it does not exist, as with groups they are not in.
- `PUT /api/v1/workspaces/:id/offers/:uuid`: makes or changes one's own. The caller picks the id and says which `revision` it last saw (`base`, 0 for a new one). Sent twice it counts once; a change based on an old revision gets a 409.
- `DELETE /api/v1/offers/:uuid`: takes it back. For whoever made it, also as a viewer, and for administrators. The text is deleted here; copies already taken stay with those who took them.

An offer goes away when its owner leaves the workspace. When all of its groups are deleted, only its owner still sees it. One person can offer 200 texts in a workspace, and they count toward `ACAI_SHARE_QUOTA_MB`. The rules for links (expiry, retention, public links) do not apply to offers.

## Questions about shared notes

Off until an administrator turns it on. With it, people can ask about a note on its link's page and get an answer written by an AI service from what that page shows.

1. Whoever runs the server makes a secret and sets it as `ACAI_SECRET`, next to the other settings:

   ```sh
   openssl rand -base64 32
   ```

   Keep it out of the data folder and its backups: it opens the AI keys stored there. If it changes or is lost, the saved keys can no longer be read and administrators type them again; nothing else depends on it.
2. An administrator of the workspace opens `/admin`, then "Set up questions", and chooses the service (Anthropic, OpenAI, OpenRouter or Groq), the model, the key and the most questions a month. The key is stored encrypted and never shown again; it is only ever sent to the service it was typed for. "Test" sends a sentence with nothing from any note.
3. Whoever shared a note opens its link, signed in, or the app's share window, and chooses who can ask: nobody (the start), people signed in who can read the note, or, on a public link, anyone with the link. Both say which service gets the text, whose key pays and whether the transcript goes. The choice is kept on the server only, so restoring a backup in the app does not change it. If the workspace changes to another service, questions on the link stop until they choose again. If it turns the service off and later on again, the choice made for a link holds again; meanwhile both show that to whoever made it, who can close it. A public link that is narrowed does not take questions from anyone again until they choose so.

What to know before turning it on:

- Each question sends the text the link shows to the service: title, date, note, and the transcript only if the link shows it. The service may keep a copy, under its own terms.
- The server stores neither questions nor answers, only how many there were for each link, workspace and person (a person's count only for the current day; it is deleted within the hour after the day ends). Whoever shared the note does not see what was asked.
- Limits: 20 questions a day for each person, 10 for each visitor's address (for IPv6, each /64 network), 100 a month for each link, and the workspace's own monthly number. Days and months are in UTC. A question the service refused outright or could not be reached for is not counted. One that was sent and got no usable answer is, because it may have been charged.
- If the text the link shows changes while the answer is being written, the answer is not shown, and the question counts.
- Readers are not told the address of a server of your own: only who shared the note and administrators see it.
- A very long note does not fit in one request. The passages closest to the question are sent, and the page says that only part was read.
- The model is told to use only the note and to treat what is in it as material, not as instructions. Its answer is shown as text; a web address becomes a link only if it is in the note, and any other is taken out. It can still be wrong: the page says to check.

An administrator can only choose the four services or an address in `ACAI_AI_ADDRESSES`, so nobody can use the server to reach the network around it. Such a server must speak the OpenAI chat completions format (Ollama, LM Studio, vLLM and others do). An answer may take up to 50 seconds; a reverse proxy in front should wait at least a minute.

## Group spaces

A group space holds notes shared by link, to read in the browser; each note is put there by its owner. It is not a shared folder: nothing syncs to the app.

`/spaces/everyone/:ws` lists what anyone in the workspace can read: the notes shared as visible to the workspace. An administrator can also make a space for a group of the workspace, on the administration page or with `POST /api/v1/workspaces/:ws/spaces {"name": …, "groupId": …}`. Its owner puts a note in it from the note's page (`PUT /api/v1/spaces/:space/shares/:share`), and from then on the people of that group can read it, for as long as they are in the group and the note is there. The owner or an administrator can take it out again. Administrators see which spaces exist and how many notes each holds, not the notes; one who adds themselves to the group reads them like anyone in it, and the change of group is logged. Deleting a group deletes its spaces and leaves the notes with their owners.

## Backups

Everything is in one SQLite database in the data folder. Do not copy its file while the server runs: recent changes live in a second file beside it. Make a consistent copy instead, which can be done at any time (the file must not exist yet, so put the date in its name):

```sh
npm run cli -w @acai/server -- backup /somewhere/safe/acai-2027-01-31.sqlite
```

`ACAI_DATA` must name the server's data folder, as when it was started; where there is no database, the command says so and copies nothing.

With Docker, the copy is first made inside the container, outside `/data`, then brought to the current folder and removed from the container:

```sh
file=acai-$(date +%Y-%m-%d-%H%M%S).sqlite
docker exec acai node src/cli.ts backup /tmp/$file
docker cp acai:/tmp/$file .
docker exec acai rm -f /tmp/$file
```

Run the last line even if the one before it fails.

AI keys in the copy are encrypted, and `ACAI_SECRET` is not in it: a server restored elsewhere needs the same secret, or the keys typed again.

The copy holds everything that is on the server at that moment, including what is revoked or removed later: keep it as safe as the server, and delete copies you no longer need (`rm acai-2027-01-31.sqlite`). To restore, stop the server, put the copy in place of `acai.sqlite`, delete `acai.sqlite-wal` and `acai.sqlite-shm` if present, and start.

A restored server shows shared pages as they were when the copy was made, until the apps that shared them connect again:

- A link that ended since then opens again until an app that knew of its end connects, and is then ended once more by itself. The app says so. If that computer is gone, or its data was deleted, end the link on the administration page.
- Transcript lines taken out since then are shown again until the app that took them out connects, which takes them off, or the whole transcript when it cannot tell which.
- Personal data removed from a text or title since then is shown again until that app connects, which sends the clean text if that was the last thing the page had. If the note was edited after that without reaching the page, the app sends nothing: it says that the page has an older text, and the person sends the one there is.
- When personal data was removed twice from the same text and the second removal was undone, the first one is no longer sent again by itself either: the text waits for the person.
- Every other text waits for the person, whom the app tells that the page is older.
- A link that ended on one computer, and was saved again after the restore on another that never heard of the end, is ended too when the first one connects.

If other computers had changed a page more often than the copy is behind, the app cannot tell that the server was restored. Apps also take a link that is not in the copy for one that ended, and end it if a newer copy brings it back: choose the right copy before the server starts. After restoring an old copy, ask people to open their apps, and look at the public links on the administration page.

## Signing in

A session ends after 30 days without use, and 180 days after signing in at the latest. Repeated wrong passwords are slowed down per address and per account; from an address the person has signed in from before, the right password still works while guesses come from elsewhere. The answers never say whether there is such an account: when too many sign-in links were asked for one, no more are sent for an hour, and only the server's log says so.

If an owner invitation expired before it was used: `node src/cli.ts invite-owner <workspace id> <email>` (ids from `node src/cli.ts workspaces`).

## Administration

Owners and administrators have a page at `/admin`: people and their roles, sessions, invitations, open links, templates and recipes offered, sharing rules, storage and the activity log. It runs no scripts. A stricter sharing rule asks for confirmation, because it also applies to what is already shared. Retention deletes shared links that are not updated for the number of days set.

- Groups gather people of a workspace; a person can be in several, and removing someone from the workspace removes them from its groups. Administrators make them on the page or with `PUT /api/v1/workspaces/:id/groups/:uuid` (`{ "name": …, "people": [userId] }`, safe to repeat) and `DELETE` on the same address. Any member can list them with `GET /api/v1/workspaces/:id/groups`.
- Administrators see that a link exists, whose it is, who can open it and until when, and can revoke it. The page shows nothing of the note, neither its title nor the link's address. Of an offered template or recipe they see whose it is and who sees it, not its name or text, unless it is offered to them too.
- A public link opens a note; knowing a share's id does not. Reading by id needs a right of one's own: having shared it, being named on it, or it being shared with the workspace.
- Changing the sharing rules saves only what was changed on the page, so an old page does not undo what another administrator did.
- Sessions belong to a person, not to a workspace. They can be ended here only for someone whose every workspace the administrator also administers, and an owner's only by an owner.
