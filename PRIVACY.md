**English** · [Português (Brasil)](PRIVACY.pt-BR.md)

# Açaí privacy policy

Last updated: December 25, 2026

Açaí is a free, open source program for your computer that records, transcribes and writes the notes of your meetings. It has no account of its own, and we run no server that receives your data. Nobody in the project can see your notes, your recordings or your calendar.

This page says what Açaí does with your data, and with the data it gets from Google when you connect your calendar.

## What Açaí keeps on your computer

- Notes, transcripts, people, chats, attached files and settings, in `%APPDATA%\Acai` on Windows, `~/Library/Application Support/Acai` on a Mac and `~/.config/Acai` on Linux. These files are not encrypted.
- The events of the calendars you connect, in the same place.
- The keys and sign-ins of the services you connect, encrypted by Windows, by the Keychain on a Mac, and by GNOME Keyring or KWallet on Linux. Without either of those two, Linux keeps them with weak protection, and the app says so.
- The sound of a meeting only until it becomes text, unless you choose to keep it. If a part cannot be transcribed, its sound stays in the note until you delete it.

Açaí sends no usage data and no error reports, and shows no ads.

## Google Calendar

Connecting Google Calendar is optional. You sign in on Google's own page, in your browser. Açaí never sees your password.

### What Açaí asks Google for

| Permission | What it is for |
| --- | --- |
| See the list of your calendars (`calendar.calendarlist.readonly`) | To show your calendars, so you can choose which ones appear |
| See your events (`calendar.events.readonly`) | To show your meetings, remind you of them, and name a note and list its participants |
| See and edit events (`calendar.events`) | Asked only when you want to create an event in Açaí |

### What Açaí reads and keeps

Your account's address, and the name and colour of your calendars. For the events from the last 30 days to the next 60: title, times, status, place, meeting link, description, and the name, address and reply of each guest. All of it is kept on your computer. Açaí asks Google again every 5 minutes while it is open.

When you open the note of an event, or record during one, its title goes to the note and its guests go to your list of people.

### What Açaí changes in your calendar

Only what you ask for. It creates an event when you click to create it, and Google then e-mails the guests. It can change or delete only events that were created in Açaí, also by your click.

### Who receives data that came from your calendar

Açaí sells nothing and sends nothing to us. Data from your calendar leaves your computer only in these cases:

- **The AI service you connected.** To write the notes of a meeting, Açaí sends its title, its date and time and the names of the participants, along with the transcript and what you typed. If a guest has no name, the part of the address before the @ is used in its place. This happens by itself after each recording if you connected an AI service. You can turn it off in **Settings → AI notes**. The same data can go when you chat with the AI about your notes, or ask for a meeting brief or a follow-up message. Açaí does not send the event's description, place or meeting link to the AI.
- **Services you send a note to**, such as Slack, Notion or a CRM, when you click to send, or by an automation that you created and turned on. The note's title, date and participants can go with it.
- **An Açaí server that you connected**, if you share a note by link: the title, the time and the text of the note.
- **Assistants and programs you allowed** to read Açaí on your computer. This is off until you turn it on.

Each service handles what it receives by its own rules. With Ollama on your own computer, the AI runs there and this data does not leave it.

### Limits we follow

Açaí's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.

We do not use data from Google for ads, do not sell it, and do not use it to train AI models.

### How to disconnect and delete

1. In **Settings → Calendar**, remove the account. This deletes its events, its calendars and its sign-in from your computer, and Açaí asks Google to end the access.
2. To be sure that the access ended, check [your Google account's connections](https://myaccount.google.com/connections) and remove Açaí there. If you use a Google registration of your own for Google Docs or Gmail as well, Açaí leaves the access on, so that those keep working.
3. The notes you made stay, with their titles, and so do the people in your list. Delete them in Açaí if you do not want them.

## Google Docs and Gmail

These two work only with a Google registration that you create yourself. Açaí creates documents, and reaches only the files it created or that you opened with it. In Gmail it creates drafts, which you send yourself.

## Other things that can leave your computer

The [project page](README.md#what-leaves-your-computer) lists all of them and when each one happens: online transcription, the other calendars, connections, sharing, downloads and updates.

## Deleting everything

**Settings → Your data → Delete all data** deletes your notes, transcripts, recordings, attached files, calendar events, sign-ins and the copies that Açaí made before you restored a backup. It also asks Google to end the access to your calendar. It does not reach:

- backups and exports that you saved somewhere else;
- what was already sent to other services;
- the access in your Google account, if there was no internet at that moment. You can remove it [on Google's page](https://myaccount.google.com/connections).

Uninstalling Açaí keeps your notes on the computer.

## Children

Açaí is not made for children under 13.

## Changes to this policy

A change is published on this page with a new date. The history of this file shows what changed.

## Contact

Write to [help@acainotes.com.br](mailto:help@acainotes.com.br). We use your address and what you write only to answer you. The message passes through Cloudflare and arrives in a Gmail inbox.

You can also [open an issue](https://github.com/lucas-andrade-barbosa/acai/issues). Issues are public, so leave out personal data.
