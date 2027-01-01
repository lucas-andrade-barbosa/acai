**English** · [Português (Brasil)](PRIVACY.pt-BR.md)

# Açaí privacy policy

Last updated: December 30, 2026

Açaí is a free, open source program that records, transcribes and writes the notes of your meetings, on your computer and on your phone. It has no account of its own, and we run no server that receives your data. Nobody in the project can see your notes, your recordings or your calendar.

This page says what Açaí does with your data, and with the data it gets from Google when you connect your calendar. The app for iPhone and Android has a part of its own, "On your phone (iPhone and Android)", and the rest is about the computer.

## What Açaí keeps on your computer

- Notes, transcripts, people, chats, attached files and settings, in `%APPDATA%\Acai` on Windows, `~/Library/Application Support/Acai` on a Mac and `~/.config/Acai` on Linux. These files are not encrypted.
- The events of the calendars you connect, in the same place.
- The keys and sign-ins of the services you connect, encrypted by Windows, by the Keychain on a Mac, and by GNOME Keyring or KWallet on Linux. Without either of those two, Linux keeps them with weak protection, and the app says so.
- The sound of a meeting only until it becomes text, unless you choose to keep it. If a part cannot be transcribed, its sound stays in the note until you delete it.

Açaí sends no usage data and no error reports, and shows no ads.

## Google Calendar

Connecting Google Calendar is optional. You sign in on Google's own page, in your browser. Açaí never sees your password.

Açaí talks to Google and to the services you connect over HTTPS (TLS). The exception is an http address that you type yourself, such as that of a calendar by link or of a program on your network. We run no server, so there is no copy of your calendar data on our side to protect or to leak.

### How sensitive data is protected

Sensitive data here means the data Açaí receives from Google (your calendars and events) and the sign-in tokens that give access to it. It is protected like this:

- **In transit:** every request to Google goes over HTTPS (TLS), straight from your computer or phone to Google. There is no server of ours in between, so nobody in the project can intercept or read it.
- **Sign-in tokens at rest:** the tokens are kept only in the operating system's credential store, encrypted by Windows, by the Keychain on a Mac, by GNOME Keyring or KWallet on Linux, and by the system's safe on iPhone and Android. They are never written to Açaí's own files, never sent to us, and never shown in the app.
- **Calendar data at rest:** events are cached only on your own device, in your user folder, so the app can show your meetings. We receive no copy. The cache is deleted when you remove the account in Settings → Calendar, or when you delete all data.
- **Access control:** because there is no server and no account of ours, no employee, contractor or other user can access your data. Only programs running under your own user account on your device can read the local cache, the same as any of your files.
- **Least access:** Açaí asks only for the three calendar permissions listed above, uses them only for the features shown in the table, and follows the Google API Services User Data Policy, including the Limited Use requirements. Data from Google is not used for ads, is not sold, and is not used to train AI models.
- **Revocation:** removing the account in Açaí deletes the local events and tokens and asks Google to revoke the access. You can also revoke it at any time in your Google account's connections page.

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

- **The AI service you connected (for example ChatGPT, Claude, Gemini or another provider you chose, or Ollama running on your own computer).** To write the notes of a meeting, Açaí sends its title, its date and time and the names of the participants, along with the transcript and what you typed. If a guest has no name, the part of the address before the @ is used in its place. This happens by itself after each recording if you connected an AI service. You can turn it off in **Settings → AI notes**. The same data can go when you chat with the AI about your notes, or ask for a meeting brief or a follow-up message. Açaí does not send the event's description, place or meeting link to the AI.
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

## On your phone (iPhone and Android)

This part is about the Açaí app for iPhone and Android. What the other parts of this page say about the computer does not apply to it.

### What stays on the phone

Notes, transcripts, tasks, people, chats, calendars and settings. We have no account, server or usage statistics that receive this data, and nobody in the project has access to it.

Speech is transcribed on the device itself. Transcription needs Android 13 or newer, or an iPhone with iOS 17 or newer, and a language the device can transcribe. On Android 10, 11 and 12, Açaí records the sound and keeps it in the note, without text. The sound is deleted once it becomes text, unless you choose to keep it, or while its text is still to be written.

The keys of AI services, the access to calendars and the addresses of calendars are encrypted in the system's safe.

The iPhone backup, when it is on, includes the notes, without the sound and without the keys. On Android, the notes do not go into the cloud backup. When you move your data straight to a new phone, the notes and the sound you kept go along, without the keys.

### Permissions

Microphone, to record when you ask. Speech recognition, on the iPhone, to transcribe on the device. Calendar, optional and only read. Notifications and microphone in the background, on Android, so that a recording goes on with the screen off and shows that it is going on.

### What leaves the phone, and when

**An AI service you connect.** With no service connected, no text goes to an AI service. With one connected, the text goes straight from the phone to it, under that service's privacy rules:

- To write the notes: the transcript, what you typed, the title, the date and time of the meeting, the names of people, the instructions you gave (there and then, in the folder and in the note template), the tasks the note already has, with who has each, and the name and the text about yourself that you filled in your profile.
- To name a note that has no title: the beginning of the written notes.
- When you chat: the question, the earlier questions and answers of the chat, the text of the notes the question is about (what you typed, the written notes and the transcript), the titles, dates and names of people of other notes, your profile and today's date.
- When you connect or change the model: the key, to list the models, and a test question with nothing of yours.

A guest with no name goes only by the part of the address before the @. The sound is never sent. The place, description and link of calendar events are not sent. While a service is connected, notes are written on their own at the end of each recording: you can turn this off in Settings, Artificial intelligence, "Write when a recording ends".

**Signing in with ChatGPT.** OpenAI receives the name of the app and a random number that identifies this installation.

**Gemini Nano, on some Android phones, only after you agree.** The text stays on the device, and Google receives technical data about the use, such as the phone model, the app version, an identifier of the installation, the size of the text, the time taken and errors.

**Language and on-device model.** If they are missing, the phone's system downloads them.

**What you share** goes to the app you choose. Links you tap open in the browser or in the e-mail app.

### Calendars

The calendar is optional, and Açaí only reads it: it creates, changes and deletes no events.

- **The phone's own calendar:** read as it is shown, on the device.
- **Google Calendar:** Açaí asks to see the list of your calendars (`calendar.calendarlist.readonly`) and your events (`calendar.events.readonly`).
- **Outlook:** it asks for `User.Read`, `Calendars.Read` and `offline_access`.
- **The address of a calendar:** the phone downloads the file at that address.

The requests go straight from the phone to Google, Microsoft or the address you pasted, when you open the app and the last reading is more than five minutes old. From connected calendars, the phone keeps the account's address, the name and colour of the calendars and, for the events from yesterday to two weeks ahead, the title, start and end, place, and the name, address and reply of each guest. The description of an event comes in the service's answer, but is not kept.

When you start a note from an event, its title goes to the note and its guests go to your list of people. From there they can go to the AI service, as described above.

### Data received from Google

Açaí's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. We do not use this data for ads, do not sell it and do not use it to train AI models.

### How to disconnect and delete

- **A calendar:** Settings, Calendars, tap the calendar and then "Remove from Açaí". Its events and its sign-in leave the phone. For Google, Açaí also asks to end the access: check [your account's connections](https://myaccount.google.com/connections) and remove Açaí there if it is still listed. Google treats the phone and the computer as one grant: if Açaí on your computer uses the same account, it loses access to the calendar too, and you will need to connect again there. The same goes for “Delete everything”. For Microsoft, remove the access in [your account's permissions](https://account.live.com/consent/Manage) (work or school accounts: [myapps.microsoft.com](https://myapps.microsoft.com)). The notes you made stay.
- **An AI service:** Settings, Artificial intelligence, "Disconnect". The key or the sign-in leaves the phone. To delete what was already sent, ask the service.
- **Everything:** in Settings, "Delete everything" removes the data from the device. So does uninstalling the app. Copies in an iPhone backup stay in the backup.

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
