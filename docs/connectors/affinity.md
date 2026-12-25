# Affinity

Writes one note on the people, the company or the opportunity of a meeting, with your own API key.

## Before you start

- Affinity offers its API **only on some of its paid plans**. Its documentation gives no monthly calls to *Essentials*.
- Your role needs the **Generate an API key** permission, which your Affinity administrator controls.

Make the key in Affinity, under **Settings → Manage Apps**
([its instructions](https://support.affinity.co/s/article/How-to-Create-and-Manage-API-Keys)), and paste it in
**Connect → Affinity**. It is encrypted by the operating system, stays on your computer and is sent only to
`api.affinity.co`.

## Sending

1. In a note, **Send to… → Affinity**. Nothing is asked of Affinity yet; the preview lists the addresses it would look up.
2. **Look the people up there** sends those addresses, and their domains, to Affinity. What it finds is listed: everyone
   together, each person, the company with that domain, and the opportunities linked to them.
3. Choose one. The preview names it, and **Send** writes one note there.

Only an exact address or domain counts. Colleagues who are users of your Affinity are left out. Your own company, by
the address of your Affinity user, and mail providers such as Gmail are not offered as companies. If your team has a
company of its own for the domain, the one in Affinity's shared directory is not offered. Up to 30 people are looked up
and up to 30 opportunities listed; one you may not see in Affinity is not listed. Two opportunities of one name are shown
with their numbers.

## What it uses of your API quota

Affinity counts API calls. One lookup makes one call for each address, one for each company domain and one for each
opportunity found, so at most about 90; sending the note is one more. Its documentation gives 900 calls a minute to each
user, and to each account a month: 100,000 on *Scale* and *Advanced*, no limit on *Enterprise*, none on *Essentials*.

The note is written as you, and who can read it follows your organization's sharing setting. Headings, tables, quotes
and code become plain paragraphs, because a note there takes only paragraphs, lists, bold, italics and links.

Automations cannot use Affinity: what was found has to be seen before a note goes.

## What it does not do

It creates no person, company or opportunity, reads no notes, attaches nothing to a meeting recorded in Affinity, and
gives no link to the note, since the address of its page is not in the API's documentation.

If the answer to a send is lost, the history says it may have arrived. Look in Affinity before you try again: another try
writes another note.

Addresses are looked up with version 1 of the API. Version 2 only finds people by address in an endpoint it calls beta,
which may change without notice. The note itself is written with version 2 (`2026-09-17`).
