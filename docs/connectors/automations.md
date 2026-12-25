# Automations

**Connect → Automations** sends notes to a connected service by itself. A rule names when, where and which parts of a
note, and is off until you turn it on. Under each rule one sentence says everything it sends and to whom.

| When | What it does |
| --- | --- |
| The notes of a meeting are ready | sends once the AI notes of a note are written for the first time |
| A note goes into a folder | sends the note put there. Subfolders do not count |
| A note gets a tag | same as a folder |
| The recording of a note in a folder begins | posts only the notice for the participants, to Slack or Teams |
| A note is created | tells a webhook, a minute later, with the title the note has by then |
| A note is edited | tells a webhook after a minute without changes, or ten if you do not stop, so edits in a row become one |
| A link to a note is made | tells a webhook once the server has a link that someone else can open |

The last three are only for a webhook's **Tell what happened**: anywhere else each edit would leave one more copy. They
are described in [Connections](README.md#events). A webhook is not told that a recording begins, and none of these posts
the notice.

## Which notes

- Only what happens after you turn the rule on: a note that already had its AI notes, or was already in the folder, is
  left alone, also when its notes are written again. Changing a rule counts as turning it on again.
- Each note goes once per rule, except that each edit and each link is told. Only what you change on the screen is an
  edit: not what the AI writes, nor what comes through the local API. Rewriting the notes, or taking the note out and putting it back, does not send it again;
  a send that failed can be tried again from the list, while the rule still sends to the same place.
- A note taken out of the folder, or whose tag was removed, before it was sent is not sent.
- Imported notes, including those created through the local API, trashed notes and the sample note never go. Neither do
  redacted transcript lines, or the ones hidden as an echo.

## The notice for the participants

A rule about recordings posts the notice you wrote in **Settings → Privacy**, or the standard one for a channel, and nothing of the
note: not its title, date, people or text. It does not say who is recording either: write your own text if the channel needs to know. The rule shows the exact text and the channel before you save it.

- It goes about 10 seconds after the recording begins, so one that was a slip posts nothing, if the note is in the rule's
  folder at the moment it begins and still is. A recording that the calendar ties
  to an event of a series is already in the folder of the series. Pausing and going on is not another beginning, and two
  rules that lead to the same channel post once.
- Each note has it posted once per rule, also when it is recorded again later. One that certainly did not arrive is tried in the next
  recording.
- If the text would be another one, also because you began to keep the sound, nothing is posted until you open the rule and save it.
- A channel that does not answer is tried again for up to five minutes, while the recording goes on. When the answer was
  lost, it is not posted a second time: check the channel.
- When it is not posted, a notification says so each time, also while notifications are paused and, without a sound, in quiet
  hours, unless you turned off the ones about automations. The bar of the recording says it too, with the text to copy.
- A Slack token and a Slack webhook are two connections, and the app cannot tell that they lead to the same channel: with a
  rule for each, the channel gets the notice twice.

"Posted to #channel at 14:02" is all the app knows. Of Teams it knows less: the workflow answers that it took the message, not
that it posted it, so there the app says "sent". It does not mark that people were told, or that they agreed: that is
yours to note.

## What waits

- **The note is being recorded or written:** it goes when that ends, also when a send is being tried again. Telling that a
  note was created, with nothing of its text, does not wait.
- **Your notes or the transcript were chosen and the note is empty:** when it is created, filed or tagged, it waits for
  something to be there. A note sent whole goes when its recording ends, or with **Send now**, since it goes only once.
  **Tell what happened** goes also for a note that is only typed: after a minute without changes, or ten if you do not stop.
- **The summary was chosen and is not there:** the note waits for it. If it never comes (no AI service, or it failed),
  the list says "Waiting for the summary", and **Send now** sends the rest without it.
- **More than five notes filed or tagged together:** nothing goes until you say so, also if fewer are left by then or the app
  was restarted. The answer covers the notes the question showed; one filed after it waits for its own. Closing the question leaves them
  waiting in the Automations tab.

Turning a rule off, changing it or deleting it cancels everything that waits, also what was going to be tried again, and
says how many sends that was. One already on its way may still arrive, but is not tried again, and a CRM that writes to one contact at a time stops
before the next. However a send ends (cancelled, note trashed, service disconnected, backup restored, or refused in the
end), the list says who was already written to, and with a question mark who may have been. When an answer was lost, it
goes on saying there is no telling whether it arrived.

Restoring a backup turns every rule off, and each says so: the restored history does not know what was sent after the
backup was made. Check the destination before turning a rule on again.

## What goes, and to whom

- The title and the date always go, except with the notice for the participants, which has nothing of the note.
  **Tell what happened** sends only the ids of the note and of the folder or tag, and the title; nothing else is ticked
  at first. A webhook's **Send to the webhook** also gets the calendar event's title and time, the names of the folders
  and tags, and the open tasks; Markdown files get the tags.
- With **People** off no participant's address is used: a Gmail draft has no recipient, and the CRMs, which find their
  contacts by address, cannot be chosen.
- A destination that asks for something of one note only, such as a deal or a recipient, is refused in a rule: every note
  would go to the same one. Use **Send to…** in the note.

Nothing is previewed, so only rules you set up can send this way. The chat cannot. Sending goes on while the app is
locked. When a rule cannot send, one notification says so, until the rule works again (none in quiet hours).

Signed webhooks work as described in [Connections](README.md#webhooks).
