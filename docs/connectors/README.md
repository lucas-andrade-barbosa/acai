# Connections

**Connect** in the app sends a meeting to another tool, and only when you ask: without your approval of a preview, or an
automation you set up yourself, a send is refused. The chat cannot send. Every send you make shows a preview first, with
what that service will get. If the note changes before it leaves, nothing is sent and you are asked to look again. Text
of a note is not kept in the send history.
What you type to connect is encrypted by the operating system and stays on your computer. Requests go straight from
your computer to the service; there is no server in between.

To send without being asked each time, set up an [automation](automations.md).

This page is about sending. Other ways in and out have pages of their own:

- [Assistants (MCP)](mcp.md): AI assistants on this computer read the notes, and change them if allowed.
- [Local API](local-api.md): programs and scripts on this computer do the same.
- [Tools of outside servers](tool-servers.md): tools that the chat can use, from servers the person adds.
- [Bringing notes from Granola](granola-import.md), with the person's own key.

## What each service needs

| Service | What you paste | Where to get it | What a send does |
| --- | --- | --- | --- |
| Obsidian | your vault's folder | on your computer | writes a `.md` file with properties and links to people |
| Markdown folder | any folder | on your computer | writes a `.md` file |
| Slack | a channel's incoming webhook, **or** an app token (`xoxb-…`) | <https://api.slack.com/apps> | posts the text; with a token you choose the channel (scopes `chat:write`, `channels:read`, `groups:read`; invite the app to the channel). A webhook cannot be tested without posting |
| Microsoft Teams | a Workflows webhook address | in the channel, **Workflows → Post to a channel when a webhook request is received** | posts a card |
| Notion | a personal access token or an internal integration secret | <https://www.notion.so/profile/integrations> | creates a page or a database item (with an integration, share the parent page with it and choose it when sending) |
| Zapier, Make, n8n, Webhook | the webhook address, optionally a signing secret | the other tool | posts JSON |
| HubSpot | a private app access token (read contacts; write notes) | [private apps](https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview) | a note on the meeting's contacts |
| Affinity | your API key | [affinity.md](affinity.md) | a note on the people, company or opportunity you choose among those found |
| Greenhouse | Harvest V3 credentials of your company | [greenhouse.md](greenhouse.md) | a note on the candidate you search for and choose |
| Attio | a workspace access token | <https://app.attio.com/_/settings/developers> | a note on each of the meeting's people |
| Pipedrive | your personal API token | [where to find it](https://pipedrive.readme.io/docs/how-to-find-the-api-token) | a note on each of the meeting's people |
| RD Station CRM | your user token | [where to find it](https://ajuda.rdstation.com/s/article/Gerar-e-visualizar-Token) | a note on the deal you choose |
| Ploomes | the User-Key of an integration user, which an administrator creates | [developers.ploomes.com](https://developers.ploomes.com/), under Autenticação | an interaction record on each of the meeting's customers |
| Agendor | your API token | [Menu > Integrações](https://web.agendor.com.br/sistema/integracoes) | a finished meeting on each of the meeting's people, or on the company when only it has the address |
| Linear | a personal API key | <https://linear.app/settings/account/security> | creates an issue per action item |
| Jira Cloud | the site address, your e-mail and an API token | <https://id.atlassian.com/manage-profile/security/api-tokens> | creates an issue per action item |
| Asana | a personal access token | <https://app.asana.com/0/my-apps> | creates a task per action item |
| Trello | your API key and a token made with it (scopes `read,write`) | <https://trello.com/apps/admin> | creates a card per action item; cards are not assigned |
| ClickUp | a personal token (`pk_…`) | <https://app.clickup.com/settings/apps> | creates a task per action item |
| Todoist | your API token | <https://app.todoist.com/app/settings/integrations> | creates a task per action item |
| Salesforce | an app of your own org, then sign in | [salesforce.md](salesforce.md) | a note linked to the meeting's contacts |
| Featurebase | a workspace API key | **Settings → Developers → API** ([guide](https://help.featurebase.app/api-reference/6403913-getting-started-with-the-featurebase-api)) | a feedback post on the board you choose, hidden from the portal and waiting for approval. Your workspace's Autopilot, when it is on, may sort it into requests |
| Grafana | the address and a [service account](https://grafana.com/docs/grafana/latest/administration/service-accounts/) token (Editor role) | **Administration → Users and access → Service accounts** | an annotation over the time of the meeting, on the dashboard you choose or, with none, for the whole organization with the tag `acai` |
| Google Docs, Gmail | a Google OAuth client of your own, then sign in | [google.md](google.md) | creates a document; leaves a draft, never sends |
| Outlook | a Microsoft app registration of your own, then sign in | [microsoft.md](microsoft.md) | leaves a draft, never sends |

The CRMs find people by the e-mail addresses of the meeting's attendees, other than yours. The preview lists the
addresses, even when **People** is off (that switch is about the names in the text). Affinity is asked only when you press
the button for it, and Greenhouse never gets the addresses: you search for the candidate yourself.

A second send of the same note is a new send: in Slack, Teams, Notion, Featurebase, Grafana and webhooks it creates another message or page.
In a folder, the note keeps its own file and it is rewritten.

Files attached to a note are not sent anywhere. A follow-up message written in the app can go to Gmail or Outlook as a draft,
in place of the note.

## Bringing a CRM note up to date

In HubSpot, Attio, Pipedrive, Ploomes and Agendor, a send whose note has changed since offers **Update there** in the history. It shows
what each record holds now and what it would hold, and writes only when you click. A record that someone edited or
removed there is left as it is. It never happens by itself, also not after an automation's send.

- Only what Açaí created in that send is rewritten; people added to the meeting since get nothing new.
- The new text is the note as it is now, so lines hidden or redacted since the send leave the record too. A record that
  could not be rewritten keeps the older text: the history names it and keeps offering the update.
- The record is compared and written in two requests; these services offer no way to make the two one, so an edit made
  in between would be overwritten.
- When the answer to a write is lost, the record counts as Açaí's only if it holds exactly what was written. If just the
  words match, nobody can tell whether something else changed there: the history says so and it is not written to again.
  A service that rewrites what it receives ends up in this case too.
- Attio needs a token that may read and write notes. Changes there that its Markdown does not show, such as an added
  image, are not noticed, and are lost when the note there is rewritten; the preview says so.
- Pipedrive's published reference does not say how a deleted note reads. A 404 counts as removed, and so does an
  `active_flag: false`, which is not documented.
- Not offered in RD Station, whose API documents no way to change a note, or in Salesforce, not built yet.
- Ploomes and Agendor do not say whether an update keeps the fields it leaves out, so what the record has there (date,
  type, who it is assigned to, when it was finished, an Agendor task's metrics, a Ploomes record's position and e-mail
  fields) is sent back with the new text. Agendor's documentation does not state whether each metric's value stays when
  its id is sent back, a task type other than the six it documents cannot be sent, and Ploomes' says nothing about custom
  fields (`OtherProperties`), which are not sent back. The preview warns when a record has any of these. If Ploomes
  ever refuses to show the custom fields, there is no warning about them and the update is still offered. Ploomes does
  not describe the answer to a new record either: if it names no id, that send is not offered to be updated.
- Sends made before this was added cannot be updated.

## The queue

Sends wait in a queue on your computer and appear under **Connect → History**. When a service asks to slow down or is
unreachable, Açaí tries again after 30 seconds, 2 minutes, 10 minutes, 1 hour and 6 hours. When it cannot tell whether
something arrived, it does not send again by itself: check the destination, then use **Try again**.

Two connections are the same only when they point to the same place (address, folder, workspace), whatever their names.
Plain `http` is accepted only for `localhost` and private network addresses, and addresses with a user name or password
are refused. Moving a note to the trash cancels what was waiting to be sent from it.

## Webhooks

The body is `{"type": "note.shared", "id": "…", "timestamp": "…", "data": {…}}`, where `data` holds the note, event,
people, folders, tags, summary, notes, transcript, action items and the whole text as Markdown. Parts you leave out in
the preview are empty. The event has its title and times, never the meeting link, which can carry its password.

With a signing secret, requests follow [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks):
verify `webhook-signature` against `webhook-id.webhook-timestamp.body`, and use `webhook-id` to ignore repeats.

### Events

An [automation](automations.md) can also tell a webhook what happened to a note, with **Tell what happened**:

| `type` | When |
| --- | --- |
| `note.created` | a note was created |
| `note.summary_ready` | its AI notes were written for the first time |
| `note.edited` | someone changed it on the screen |
| `note.added_to_folder`, `note.tagged` | it was put in the folder, or got the tag, of the rule; `folderId` or `tagId` says which |
| `note.link_created` | a link others can open was made |

```json
{ "type": "note.edited", "id": "…", "timestamp": "2026-01-31T12:00:00.000Z", "data": { "note": { "id": "…", "title": "…" } } }
```

`data` also has `summary`, `notes`, `transcript` and `people` when the rule has them ticked and the note has them.
A try that failed is made again after 30 seconds, 2 minutes, 10 minutes, 1 hour and 6 hours, with the same `id`. If the
note changes while it is not known whether an event arrived, that one is given up and told again with the note as it is
now, under an `id` of its own: the same `id` never carries two texts, but one thing may be told twice. `timestamp` is
when the request was sent, not when the thing happened, and after a failure events may arrive out of order.

`note.link_created` is not sent if the link was stopped, or closed to others, before its turn. It goes by who the app
opened the link to: it does not know of guests invited on the server's page, nor of a group space the note was put in
there, so a private link that only they can open is not told.

## Not tested against the real services

Each service is tested against a local stand-in that follows its published documentation. None has been run against
the real service yet.

## Action items as tasks

On a note, **Send to…**, choose a task service, then the team, project or list, and tick the items. The preview shows each task as it will be created: title, date, assignee and text. Nothing is assigned unless you switch on the assignment by e-mail, and then only someone with the owner's address.

Each task ends with a line such as `Ref. Açaí: 1a2b3c4d5e6f`. It is looked for in the list or project you chose before anything is created. Keep that line if you want this to go on working. After a send, **Connect → History** says what became of each item:

- **created**, or **it already existed**: an existing task is left as it is. If the title, text, date or owner differ from the note, it says so and offers to update that one task. The update shows each of those as it is there now and as it would be, and replaces only what you tick; the text starts unticked, since it may hold what others wrote. A Jira text with mentions, links, pictures or formatting is not replaced, since they would be lost. If the task changes there after you looked, nothing is changed and it says so.
- **it already exists in another list or project**: nothing is created unless you ask. Trello looks across the board, Linear the workspace and Jira every project; for the others this is what Açaí itself remembers having made.
- **there is no telling**: the task was made before and is not listed now, or Trello gave only its first 1,000 cards, or an answer was lost and the task is not listed. However soon that is, it may be finished or moved already, or still be on its way. Only Linear, which refuses a second issue for the same request, is simply asked again, within ten minutes and without a restart in between. Todoist does not list completed tasks, Trello archived cards or ClickUp archived tasks, and Jira's search can lag. Check the service, then use **Create anyway** if you want it.
- **not created**: one item failing does not stop the others.

Editing an item's words makes it a different item, so before creating it the send screen shows the tasks in that place whose items were reworded or left the note, and offers to update one of them instead. After restoring a backup, Açaí no longer remembers what it sent since then: it still finds what the service lists, but not what was completed or archived there. Text is sent so that the service shows it as written: in Linear, Todoist and Trello it does not turn into links, headings, lists or mentions (a bare web address stays a link).

Jira needs the project to allow labels, and a date needs the due date field on the project's create screen. Automations do not create tasks: the items are picked each time.

## Notion database items

**Create a database item** puts a meeting in a database the connection can see (share it in Notion first: **••• → Connections**). Only properties that already exist are filled: the title, a date property called `Data`, `Date`, `Quando`, `When`, `Data da reunião` or `Meeting date`, and a text property called `Participantes`, `Participants`, `Attendees`, `Presentes`, `Pessoas` or `People`. The preview lists what goes into each, and the default Notion gives to a status. Databases of the same name are listed with the page they are in, or the end of their id. The page ends with a `Ref. Açaí:` line, which is how an item is recognised after a lost answer, among the 20 newest. One that is not found there may have been moved or archived, so the person is asked, and trying again makes another. The token needs to read and insert content; Notion offers no way to check that before the first send.

## Sending a summary from your own e-mail

**Send by e-mail** in a note's menu shows the message (the addresses of the others in the meeting, the title and the summary, or
your notes while there is none) and then opens it in Gmail, in Outlook on the web or in the computer's mail program. You check it
and send it there, from your own address. Nothing is connected and Açaí sends nothing.

The message is part of the address that is opened. In Gmail and Outlook the service receives it when the page opens, and the
browser keeps it in its history. Windows opens no address over about 2,000 characters: a longer text is copied, and you paste it in
the message. Google and Microsoft do not document these addresses, so one day they may stop filling the message in; the
computer's mail program uses `mailto:`, which is a standard.

The Gmail and Outlook connections, which create a draft and take longer texts and formatting, are separate and stay as they are.

## Sending a summary by WhatsApp

**Send by WhatsApp** in a note's menu shows the summary (or your notes, while there is none) and then opens
`https://wa.me/?text=…`. No number is named: you choose whom to send it to, in WhatsApp, and send it. Nothing is connected
and Açaí sends nothing. The text is part of the address, so WhatsApp receives it when the page opens and the browser keeps
it in its history. A text too long for an address goes to the clipboard, and only the title is in the link; when not even
the title fits, the link carries nothing and the whole text is copied.

The text is plain: pictures on this computer and links to its files are left out, here and in what goes to the other
services, and what is struck through stays between tildes, which WhatsApp shows as struck.

