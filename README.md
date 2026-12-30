<p align="center"><strong>English</strong> · <a href="README.pt-BR.md">Português (Brasil)</a></p>

<p align="center">
  <img src="docs/images/hero.png" width="880" alt="Açaí, the open source AI meeting notepad. Do you like Açaí with granola? It's delicious. AI meeting notes. No bots invited.">
</p>

<h1 align="center">Açaí: AI meeting notes without a bot in the call</h1>

Açaí is a free, open source AI notetaker for Windows, Mac and Linux, and an alternative to Granola. It listens to your microphone and to your computer's sound, so nobody extra joins the call. It turns the conversation into text on your own computer. Then the AI service you choose writes the notes.

For conversations in person, there is [Açaí for Android on Google Play](https://play.google.com/store/apps/details?id=br.com.acai.app). There is also [Açaí for iPhone on the App Store](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499).

<p align="center">
  <a href="https://acainotes.com.br/download/"><strong>Download Açaí</strong></a> ·
  <a href="#install">How to install</a> ·
  <a href="#what-leaves-your-computer">What leaves your computer</a> ·
  <a href="https://acainotes.com.br">Website</a> ·
  <a href="PRIVACY.md">Privacy policy</a> ·
  <a href="#good-to-know-before-you-start">Current limits</a>
</p>

> **This is an early version.** The Mac and Linux versions are **in testing**: they were not tested in a whole meeting yet. Recording is still being tested and stays off until you turn it on. On one computer, Windows sound stopped for a minute or two during tests.

## What Açaí does

### Writes the meeting notes

<img src="docs/images/note.png" width="880" alt="A meeting note in Açaí with the notes written by AI">

You can type during the meeting or just talk. When the recording ends, the AI writes its notes from the transcript. What you typed stays as you wrote it, in a tab of its own.

Açaí comes with ten templates, such as one-on-one, team meeting, first client call and job interview. You can change them or add yours.

### Transcribes on your computer

<img src="docs/images/transcript.png" width="880" alt="The transcript of a meeting in Açaí, with your lines apart from everyone else's">

The transcript appears while people talk, with your lines apart from everyone else's. It works with calls in Zoom, Google Meet, Microsoft Teams, Discord, WhatsApp and others, because Açaí hears what your computer plays. It can also transcribe audio and video files of up to 6 hours.

When a call starts, a small card asks if you want to record. To know that, Açaí checks which programs are using the microphone. It hears nothing while it checks, and you can turn this off.

### Answers questions about your meetings

<img src="docs/images/chat.png" width="880" alt="A question about past meetings in Açaí, answered with links to the notes it came from">

Ask about one note, a folder or everything. Each answer shows where it came from. If the AI suggests a change to a note, nothing changes until you accept it.

### Stays out of the way while you record

<img src="docs/images/widget.png" width="480" alt="The small Açaí recording window with the live transcript, and the recording icon it shrinks to">

A small icon stays above your other windows. Rest the mouse on it to see the live transcript and the controls. It is left out of screen sharing unless you change that. On Linux it cannot be hidden, so people you share your screen with see it.

### Connects to what you use

<img src="docs/images/connections.png" width="880" alt="The connections page in Açaí, with the AI services you can connect">

Send a note to Notion, Slack, Obsidian, HubSpot, Todoist and [other tools](docs/connectors/README.md). You see a preview before anything is sent. With a calendar connected, Açaí reminds you of meetings and names the notes.

<details>
<summary><strong>Everything else it does</strong></summary>

**Notes**
- Folders, tags and search through notes and transcripts.
- Notes grouped by person and by company.
- One page with the tasks from all notes. Ticking a task there ticks it in the note.
- Older versions, screenshots and attached files of up to 25 MB.
- Export to Word, PDF, Markdown, plain text and subtitles (VTT and SRT).
- Import from Markdown, text, subtitles, CSV or zip files, and [from Granola](docs/connectors/granola-import.md) with your own Granola key.

**Before and after a meeting**
- A brief for the next meeting, made from your earlier notes.
- A follow-up message that you can edit. You copy it or leave it as an e-mail draft. Açaí does not send it.
- Recipes, which are saved requests you can repeat. Up to five can run by themselves after each meeting.

**Calendar**
- Google Calendar, Microsoft 365, an iCal address or an `.ics` file.
- Finds your free times. Creates events in Google and Microsoft 365, if you allow it.

**For people who like to connect things**
- [AI assistants on your computer](docs/connectors/mcp.md), such as Claude or Cursor, can read your notes through MCP. It is off at first.
- [Automations](docs/connectors/automations.md) that send notes without asking each time. They exist only if you create them.
- A [local API](docs/connectors/local-api.md) for programs on your computer. It is off at first.
- [Tools from outside servers](docs/connectors/tool-servers.md) that the chat can use, if you add them.

**Dictation**
- Speak, and the text goes into the program you are using. It is off at first.

**Teams**
- Share notes by link through an [Açaí server](server/README.md) that you host yourself. This is optional.

The app is in English and in Brazilian Portuguese.

</details>

## Install

Open the [download page](https://acainotes.com.br/download/) and choose your system. The same files are in the [latest release](https://github.com/lucas-andrade-barbosa/acai/releases/latest) here on GitHub:

| System | File | What you need |
| --- | --- | --- |
| Windows | `Acai-windows-x64`, ending in `.exe` | Windows 10 or newer, 64 bit (x64) |
| Mac, **in testing** | `Acai-mac-arm64`, ending in `.dmg` | Apple silicon (M1 or newer) and macOS 13 or newer. To hear the computer's sound and notice calls, macOS 14.2 or newer |
| Linux, **in testing** | `Acai-linux-x64`, ending in `.deb` | Ubuntu 22.04 or newer, or Debian 12 or newer, 64 bit (x64) |
| Other Linux, **in testing** | `Acai-linux-x64`, ending in `.AppImage` | glibc 2.35 or newer, 64 bit (x64). On Ubuntu 24.04 or newer, use the `.deb` |
| Android | [Google Play](https://play.google.com/store/apps/details?id=br.com.acai.app) | Android 10 or newer. To turn speech into text, Android 13 or newer |
| iPhone | [App Store](https://apps.apple.com/app/a%C3%A7a%C3%AD-notas-de-reuni%C3%A3o/id6852233499) | iOS 17 or newer |

**On Windows**

1. Open the file. **Windows may show a warning**, because the installer is not signed. If you downloaded it from the page above and want to go on, click **More info** and then **Run anyway**.
2. Follow the first steps in the app: language, sound, calendar and AI. You can skip any of them.

**On a Mac**

1. Open the file and drag Açaí to Applications.
2. Open Açaí. **macOS refuses the first time**, because Apple has not checked the app. If you downloaded it from the page above and want to go on, open **System Settings → Privacy & Security** and choose **Open Anyway**.
3. macOS asks for permission to use the microphone and to hear the computer's sound. It may ask again after an update.

**On Linux**

1. For the `.deb`, open a terminal in the folder of the file and run `sudo apt install ./Acai-linux-x64-*.deb`.
2. For the AppImage, allow the file to run as a program in its properties, and open it.

If something fails on a Mac or on Linux, [tell us what happened](https://github.com/lucas-andrade-barbosa/acai/issues/new/choose). It helps a lot now.

To record your first meeting:

1. In **Settings → Audio**, turn on **Record with this computer** and run the test.
2. Wait for the transcription model. Açaí picks one for your computer and downloads it once (60, 190 or 574 MB). If you record before it arrives, the text appears later.
3. In **Settings → Artificial intelligence**, connect a service if you want the notes written for you. The transcript works without one.

Uninstalling keeps your notes. To erase them, use **Settings → Your data → Delete all data** first.

## Use the AI you already have

Açaí is free and has no account of its own. The AI service you connect may charge you, or count the use against your plan.

| Service | How you connect |
| --- | --- |
| ChatGPT | Sign in with your account. OpenAI names the Plus and Pro plans, so a free account may not work |
| Claude | Your Claude plan (Pro or higher) through Claude Code installed on your computer, or an API key |
| OpenRouter | Sign in with your account |
| Gemini, Grok, DeepSeek, Muse (Meta), OpenAI, Qwen, Kimi, Mistral, Groq | An API key, which you create on the service's site |
| Ollama | No key. The model runs on your own computer |
| Another server that is compatible with OpenAI | Its address, and a key if it asks for one |

For the other connections:

| For | What you need |
| --- | --- |
| Transcribing on your computer | Nothing |
| Transcribing online instead | A Deepgram key, or the address and key of a service compatible with OpenAI |
| Google Calendar | [Sign in with Google](docs/connectors/google.md). Until Google finishes reviewing Açaí, it shows a warning and limits how many people can sign in. If your copy has no Google button, paste the calendar's iCal address |
| Outlook and Microsoft 365 calendar | [Sign in with Microsoft](docs/connectors/microsoft.md). A company account may need its administrator to allow Açaí. The address of your published calendar works too |
| Google Docs, and drafts in Gmail or Outlook | An app you register with [Google](docs/connectors/google.md) or [Microsoft](docs/connectors/microsoft.md) |
| Other tools | See the [list of connections](docs/connectors/README.md) |

## What makes Açaí different

Many AI meeting note apps are paid online services. Açaí is a program on your computer, and you choose who writes your notes.

| | Açaí | Many other AI meeting note apps |
| --- | --- | --- |
| Price | Free. Your AI service may charge | Often a monthly plan for each person |
| Limits | None set by Açaí | Free plans often limit minutes, meetings or how long notes are kept |
| Code | Open, under the MIT license | Usually closed |
| Who transcribes | Your computer, or an online service you choose | Usually an online service they choose |
| Who writes the notes | The AI service you connect | Usually an AI they choose |
| Where notes are kept | On your computer | Usually on their servers |
| Who joins the call | Nobody. Açaí listens on your computer | Some send a bot to the call |

Every app is different and changes with time, so check the one you use.

Açaí is an independent project. It is not affiliated with Granola, and the Granola name belongs to its owner.

## What leaves your computer

**Stays on your computer**
- Notes, transcripts, people, chats and attached files. They are in `%APPDATA%\Acai` on Windows, `~/Library/Application Support/Acai` on a Mac and `~/.config/Acai` on Linux.
- The sound of the meeting, if you transcribe on your computer. It is not kept after it becomes text, unless you turn that on. If a part cannot be transcribed, its sound stays in the note until you delete it.
- The keys and sign-ins of the services you connect, encrypted by Windows, by the Keychain on a Mac, and by GNOME Keyring or KWallet on Linux. Without either of those two, Linux keeps them with weak protection, and the app says so.

**Goes to the AI service you choose**
- The text of the meeting, its title, the names in it and the work profile you filled in.
- Files you attach to a chat.
- With a service connected, the notes are written by themselves after each recording. You can turn this off in **Settings → AI notes**.
- With Ollama on your own computer, this text stays there too.

What Açaí sends goes straight from your computer to the service. We run no server in between. Açaí sends no usage data and no error reports. The [privacy policy](PRIVACY.md) also says what it does with your Google calendar.

<details>
<summary><strong>Everything else that can go out, and when</strong></summary>

- **Online transcription:** the sound, dictation included, and the words you listed. Only if you choose an online service in place of your computer.
- **Dictation:** its text goes to the AI service only if you turn on **Tidy the text with AI**.
- **Calendar:** the events and invitations you create, change or delete.
- **Connections:** what you, or an automation of yours, choose to send.
- **WhatsApp and e-mail:** if you share a summary this way, the text goes in the address that your browser opens, or to your e-mail program. You choose who gets it and send it yourself.
- **Açaí server:** a copy of the notes you share, if you connect a server. The transcript goes only if you include it. If you make a link for people to ask you to stop transcribing, the app checks with the server during the recording, and the link's page shows your name.
- **Tools you add to the chat:** what the chat asks them, if you add an outside server and turn on its tools.
- **Assistants on your computer:** the notes and transcripts they ask for, if you allow them. What they read goes on to the AI service each one uses.
- **Granola:** your Granola key and the requests for your notes, if you import from there. Nothing from your Açaí notes.
- **Downloads:** the transcription model comes from Hugging Face. If the system lacks the Portuguese or English dictionary, it comes from Google. What you write is not sent.
- **Updates:** once a day, Açaí asks GitHub if there is a new version. GitHub sees your internet address, as any website does, and nothing about you or your notes is sent. A new version is only downloaded if you ask. You can turn the check off in **Settings > About**.

</details>

**What Açaí does not protect**
- Notes on your disk are not encrypted, and neither is the backup. The app lock only hides the screen.
- Hiding card numbers, phone numbers, e-mails and Brazilian CPF numbers from the AI is an option. It is off at first and does not catch everything.
- What you already sent to a service follows that service's rules.

Tell people when you record them. Açaí has a ready text for that. The law on recording changes from place to place.

## Good to know before you start

- The Mac and Linux versions are in testing. They were checked by automatic tests, and not yet with real sound in a whole meeting.
- On Linux in a Wayland session, shortcuts work only in some windows, and dictation copies the text instead of typing it.
- Transcripts and AI notes have mistakes. Check names, numbers and dates.
- On your computer, the transcript separates you from everyone else. It does not tell the others apart, but you can name each line. Only Deepgram, which is online, separates several voices.
- With loudspeakers, the microphone may hear the other people too. Headphones avoid that.
- If you speak more than one language in a meeting, short lines may come out in the wrong one.
- Notes do not sync between computers. Use the backup to move them.
- The phone app is a separate program, and its code is not published. It records the conversation around the phone, not the calls in other apps. Its notes do not go to the computer.
- The calendar shows the last 30 days and the next 60.
- The AI reads images, text, PDF and Word files attached to a chat. It does not read files attached to a note, nor scanned PDFs.
- The connections and the Granola import were tested with stand-ins built from each service's documentation. They have not been tested with the real services yet. The same goes for the newer AI services and for signing in with an account.

Did something fail? [Tell us what happened](https://github.com/lucas-andrade-barbosa/acai/issues/new/choose) or write to [help@acainotes.com.br](mailto:help@acainotes.com.br).

## Common questions

**Does a bot join my meeting?**
No. Açaí hears your microphone and the sound of your computer. Other people cannot see that, so tell them.

**Can I use it without sending anything to an AI service?**
Yes. Record and transcribe without connecting one, or connect Ollama and run the model on your computer.

**Does it work offline?**
Transcribing on your computer works offline once the model is there. Notes also work offline if you use Ollama on the same computer.

**Can I bring my notes from Granola?**
Yes, with a personal key from Granola. Its documentation says the key needs a Business or Enterprise plan. See [how it works](docs/connectors/granola-import.md).

## Take part

Ideas, bug reports and code are welcome, in English or Portuguese. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to run and build the app. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) shows how the code is organized. For a security problem, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

What changed in each version is in the [changelog](CHANGELOG.md).

## License

[MIT](LICENSE). Code from other projects is listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
