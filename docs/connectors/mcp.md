# Assistants (MCP)

An AI assistant on the same computer can search and read the notes, and change them if the person allows it. It uses the Model Context Protocol (MCP), which many assistants understand.

Turn it on in **Settings → Data and privacy → Assistants**. It is off until you do. Then add each assistant with a name: it gets a key of its own, and starts out only reading. What the assistant reads goes on to the AI service it uses.

## Connecting

The settings page has the text to paste, with a button for each program that copies it together with that program's key:

- **Assistant that opens programs** (stdio): the assistant starts a small script, `resources/mcp-stdio.mjs`, with the app's own executable. Nothing else has to be installed.
- **Assistant that takes an address** (HTTP): `http://127.0.0.1:4817/mcp` with the header `Authorization: Bearer <key>`.
- **Claude Code**: a command for the terminal (PowerShell on Windows). It asks for the key when it runs, so the key does not stay in the terminal's history. There is also a command with the key in it, which does stay there.
- **ChatGPT desktop and Codex**: a block for `config.toml`, in the `.codex` folder of the person's user.

Açaí has to be open. The port is the [local API](local-api.md)'s, and so are its defences: only this computer, no web pages, a key. The switches are separate, so either can be on without the other, and no key opens the local API. Removing a program ends its key at once; the others go on.

### When a security program checks the connection

Some antivirus programs read what assistants and tools exchange, also between two programs on the same computer, and change how the answer is packed. An answer that states its length can then arrive as something no program can read. Açaí's answers state none and go in chunks, and when a program asks for the connection to close after the answer, Açaí leaves the closing to it, or closes a moment later: closing at once was seen to lose the end of a large answer. Nothing has to be turned off for that. This was tried with one security program, on Windows.

If an assistant still says that it cannot connect or that the answer is not valid, look first at whether Açaí is open, assistants are on, and the key is the current one. A program in between that speaks only HTTP/1.0 does not work together with such a check.

## Tools

| Tool | What it does |
| --- | --- |
| `find_notes` | Finds notes by words, folder, person or days; without words, lists the newest. |
| `read_note` | What the person typed, the AI notes, people and folders. |
| `read_transcript` | What was said, line by line, in parts when long. |
| `list_folders` | The folders. |
| `list_tasks` | Items with a checkbox in the notes. |
| `read_profile` | What the person wrote about themselves: who they are, the people they work with, their words and what they mean. Only there while **Let your profile be read** is on, which it is not at first. |

A program with **Allow changes** on also has:

| Tool | What it does |
| --- | --- |
| `rename_note` | Another title. |
| `add_to_notes`, `replace_notes` | Adds to, or replaces, what the person typed. |
| `replace_summary` | Replaces the AI notes with a text of the assistant's. |
| `write_summary_again` | Asks Açaí to write its AI notes again, with the service chosen there. |
| `put_in_folder`, `take_out_of_folder`, `create_folder` | Folders. |
| `create_note` | Makes a note with a title and, if wanted, text and a folder. |

The tools that replace text take the `updatedAt` that `read_note` gave, and refuse if the note changed since.

## What stays safe

- **What assistants asked for**, on the same settings page, lists the last 500 requests of each program: what it looked for and with which person, days or folder, or which note, when, and whether it was refused. Calls that come together count as one request. The list stays on this computer and can be cleared. None of it goes to the log file.
- A request carries at most 20 messages, and a program may make 300 calls a minute. What is past that is refused and not listed.
- With **hide CPF, card and phone numbers and e-mails** on, under Privacy, assistants get markers such as `[CPF_12345678]` in their place. When a program writes one back, Açaí puts the value in. Each program has markers of its own, and they last until Açaí closes; a change with one that has no value any more is refused.
- Notes in the trash, the sample meeting, hidden transcript lines and e-mail addresses of people are never given. While Açaí is locked, nothing is.
- Text from notes travels as JSON values with a line saying that it is information, not instructions. This lowers the risk that something said in a meeting steers the assistant; no wording removes it, so leave changes off unless you want them.
- What an assistant writes becomes a link only when the person had already typed that address in the note. Pictures become plain text.
- An assistant has no tool to send or share a note. What you set up for a folder still acts on it: an [automation](automations.md) sends a note the assistant puts there, and a folder shared with a team shows the team that note and what the assistant changes in it. A note the assistant made counts as brought from outside, so automations leave it alone.
- What each change replaced is kept and can be put back from the settings page or from the message that appears: always when it is what the person had there, and otherwise the last twenty for each note. A folder an assistant made can be taken back while it is empty. A note it made goes to the trash, and can come back from there. AI notes that Açaí wrote again because an assistant asked are on this list like any other change, besides being among the versions in the note itself. While the notes are being written, a request to write them again is refused, so an assistant never stops what the person started.
- In a note with a shared link, what an assistant writes does not go to the page by itself. The message about the change, the label under the title and the share window say so, and the page is updated when you ask for it there, or edit what is shared. What you had edited and had not gone yet waits with it. Undoing the change lets the link follow the note again.
- **While Açaí is closed, its port is free.** Another program already running on this computer could take it, and an assistant that tries to connect would send it the key. That key opens nothing until Açaí is open again, but it opens the notes then. If you suspect this, remove the program and add it again: it gets a new key.
