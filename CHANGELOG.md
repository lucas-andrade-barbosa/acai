# Changelog

What changed in each version of Açaí, newest first. Installers are on the [releases page](https://github.com/lucas-andrade-barbosa/acai/releases).

## 0.2.6

**Updates**
- Açaí now tells you when there is a new version, with a small notice in the sidebar. No window opens, and it stays away during a recording. "Not now" hides it for a week.
- On Windows the new version downloads while you work, and is installed when you choose to restart: Açaí closes, updates and opens again by itself. On a Mac and on Linux the notice opens the download page.
- The check for a new version, once a day, now comes turned on. It only asks GitHub which version is the latest, and you can turn it off in Settings, About.

## 0.2.5

**Calendar**
- When a company hides the calendar's address, the guide says so and offers to sign in with Google or Microsoft instead.

**About**
- The About page opens the website, the privacy policy and the terms of use.

**Fixes**
- Letters typed fast into a setting are no longer lost on a slow computer.

## 0.2.4

**Calendar**
- Sign in with Microsoft, for Outlook and Microsoft 365 calendars. A company account may need its administrator to allow Açaí first.
- The buttons that open the page of Google or Microsoft now look the way each service asks, with its own mark.

## 0.2.3

**Mac and Linux**
- The first version for a Mac with Apple silicon, macOS 13 or newer. It hears the computer's sound and notices calls from macOS 14.2 on. Still being tested.
- The first version for 64 bit Linux, as a `.deb` and an AppImage. Still being tested.

**Fixes**
- A template picked right after typing offers to write the notes.
- A list that was empty when first shown remembers where it was scrolled to.
- The panel beside the recording icon no longer blinks the first time it opens on a slow computer.
- In Portuguese, the sources of a chat answer say "Eu" and "Outros" for who spoke, as the transcript does. They said "Me" and "Other".

## 0.2.2

**Installer**
- An update takes the earlier version away by itself. It no longer starts a second program, which some antivirus programs stopped or took long to check.
- It no longer keeps a copy of the installer on the computer, and removes the one that earlier versions left. That frees more than 100 MB.
- If a file is in use, the update gives up and leaves the version that was there whole.

## 0.2.1

The first public version, for 64 bit Windows.

**Recording and transcribing**
- Hears the microphone and the computer's sound, with no bot in the call. It is off until you turn it on, and still being tested.
- Transcribes on the computer with a model that Açaí picks and downloads. Deepgram or a service compatible with OpenAI can do it instead.
- Asks if you want to record when a call starts.
- Shows a small recording icon or bar over other windows.
- Transcribes audio and video files of up to 6 hours.
- Dictation into any program, off until you turn it on.

**Notes**
- AI notes and your own notes in separate tabs, with ten templates.
- Folders, tags, search, people, companies and a page of tasks.
- Import from files and from Granola. Export to Word, PDF, Markdown, text and subtitles.

**AI**
- Works with ChatGPT, Claude, OpenRouter, Gemini, Grok, DeepSeek, Muse, OpenAI, Qwen, Kimi, Mistral, Groq, Ollama and other servers compatible with OpenAI.
- Chat about one note, a folder or everything, with links to where each answer came from.
- Briefs before a meeting, follow-up messages after it, and recipes.

**Connections**
- Google Calendar, Microsoft 365, iCal addresses and `.ics` files.
- Sends notes to other tools after a preview, and automations that you create.
- An MCP server for assistants and a local API, both off until you turn them on.
- An optional server, hosted by you, to share notes by link.

**Known limits**
- The installer is not signed, so Windows may show a warning.
- Connections, newer AI services and signing in with an account were tested only with stand-ins, not yet with the real services.
- The rest is in the [README](README.md#good-to-know-before-you-start).
