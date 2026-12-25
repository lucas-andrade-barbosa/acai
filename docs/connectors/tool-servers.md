# Tools for the chat (outside MCP servers)

The chat can use tools of other services that speak the Model Context Protocol (MCP): look something up in a task list, create an item there. This is the other direction of [assistants](mcp.md), where another program reads the notes.

Nothing is used until you add a server in **Settings → Chat tools** and turn on one of its tools.

## Adding a server

Give it a name and its address: `https`, or `http` for a server on this computer (`localhost`, `127.0.0.1` or `[::1]`). An address with a password, `?` or `#` in it is refused, and one that points on to another is not followed. If the server asks for a key, paste it; it goes as `Authorization: Bearer <key>`, or as it is in another header you name. The key is encrypted by the operating system, never shown again, and sent only to the address and in the header it was typed for.

A server that does not answer as it should is not saved.

## What you allow

- Every tool starts off. You read what the server says about it, and what it takes, and turn on the ones the chat may use.
- **Ask before each use** starts on. It can be turned off only for a tool that says it just looks things up (`readOnlyHint` true and `destructiveHint` not true). One that says it changes something, or says nothing, always asks.
- The server's list is read again before a tool is first used in an answer. A tool whose title, description, inputs or hints are not what they were is off until you have seen it.
- Açaí cannot check that a tool does what its server says. A server you do not trust should not be here.

## What is sent

- When the chat asks, it shows the server with its address, the tool and every value that would be sent, and sends exactly that. **Do not send** holds for that tool until the answer is over. A question nobody answers in 10 minutes counts as no.
- After a server has answered, every further use in that chat asks, also of tools that otherwise would not: what the model wants next may be what that server told it to want.
- The chat never has lines that were hidden or redacted, nor notes in the trash. If something it used is hidden, redacted or deleted while the question waits, nothing is sent.
- With **hide CPF, card and phone numbers and e-mails** on, under Privacy, servers get markers such as `[CPF_12345678]` in their place, and the question shows the markers. Each server has its own, until Açaí closes.
- Characters that cannot be seen are taken out of what is sent, and out of what the server says.
- While Açaí is locked, nothing is sent.
- Only the chat window has these tools. An answer that is made with nobody in front of it, such as a recipe that runs by itself after a meeting, does not.

## What comes back

- It reaches the model as information from that server, with a line saying that it is not instructions. This lowers the risk that an answer steers the model, and no wording removes it; the question before the next send is what stops it.
- If the server repeats its key in an answer, an error or the description of a tool, `[key]` takes its place before anything reads it.
- A link in the chat's answer that came only from a server is taken out.
- Under the answer is a line for each server that was used, or was not and why.
- A call is sent once. If no answer comes, or one that cannot be read, the chat says that it may have been done, and does not use that tool again in the same answer.

## Limits

20 servers, 40 tools on at once, 100 tools of each server. In one answer: 10 calls, 90 seconds of waiting for servers and 60,000 characters from them. In one call: 30 seconds, 20,000 characters each way. If the descriptions would take more than 30% of what the model can read, the chat answers without the servers and says so. **Stop** ends a call or a question at once.

## Backup, and deleting everything

A backup has the servers and their addresses, never the keys. After a restore every tool is off, and a server that had a key asks for it again. **Delete everything** removes servers, tools and keys. The log has only ids and results.

## What is missing

- **Signing in with an account (OAuth)**, which many public servers ask for.
- Programs that a server would run on this computer (stdio), and the older transport with two addresses (HTTP+SSE).
- Servers that ask something back in the middle of a call; pictures, sound and files in an answer are only named.
- What was sent is not kept once the answer is written.

Açaí speaks version `2026-07-28` of the protocol, and `2025-11-25`, `2025-06-18` and `2025-03-26` with servers that know only those. It was tested against stand-ins and against the official TypeScript kit (which speaks the versions before `2026-07-28`), not against a real service.

Some security programs change what a server on this computer answers over `http`, and Açaí then says that the connection failed.
