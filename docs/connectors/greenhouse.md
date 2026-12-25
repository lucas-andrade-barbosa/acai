# Greenhouse

Writes a note on one candidate in Greenhouse Recruiting. The note is about somebody's job, so **you choose the candidate
each time**, by searching for them. Açaí never guesses from the meeting's people, and no automation can write here.

## Before you start

You need Harvest API credentials **of your company's own Greenhouse account**. Somebody allowed to manage API credentials
creates them:

1. In Greenhouse, open **API Credentials → Create new API credentials** and choose **Harvest V3 (OAuth)**.
2. Give them only these two permissions: list candidates (`harvest:candidates:list`) and create notes
   (`harvest:notes:create`).
3. Copy the **Client ID** and the **Client Secret** to **Connect → Greenhouse**.
4. Add **your user number**, the number in the address of your user's page in Greenhouse. Without it, notes are written by
   the service user that Greenhouse makes for the credentials.

Greenhouse answers searches only for a **Site Admin**. With another user, connecting says that the account is not allowed.

These credentials open the data of every candidate to whoever holds them. They are encrypted by the operating system, stay
on your computer, and are sent only to `auth.greenhouse.io`; the one-hour access they give is sent only to
`harvest.greenhouse.io` and is not kept.

## Sending

1. In a note, **Send to… → Greenhouse**.
2. Type a name, or part of one, and **Search**. Candidates on closed jobs are included. Up to 25 are listed, with title,
   company, address and number, to tell two with the same name apart.
3. Choose the candidate, and who can read the note there: Job Admins and Site Admins only, users allowed to see private
   notes, or everyone with access to the candidate. The first time, nothing is chosen for you; later, the last one is offered.
4. The preview names the candidate and the readers. **Send** writes one note, in plain text.

The meeting's people are never looked up. Their names go only as part of the text, if you leave **People** on. The history
on this computer keeps the candidate's number, not the name, and the chat cannot search candidates.

## What it does not do

It writes no scorecard, adds nothing to a specific application, moves nobody between stages, and gives no link to the note.

If the answer to a send is lost, the history says it may have arrived. Look in Greenhouse before you try again: another
try writes another note.

## Companies that would rather not make credentials

Greenhouse has another way in, for products of its partners, which needs a signed partnership agreement. Açaí has none, so
that is not offered. The credentials above are what Greenhouse documents for a company's own use of its own account.
