# Bringing notes from Granola

Settings → Import and export → "From Granola, with your key". Açaí reads the notes through Granola's
[public API](https://docs.granola.ai/introduction) with a key the person creates, lists them, and imports only the ticked ones.

## What the person needs

- A personal API key: in Granola's app, Connect → Personal API keys → Create new key, choosing which notes it may read.
  Their documentation says keys need a Business or Enterprise plan.

Nothing has to be registered by the owner of Açaí.

## What comes

Title, date, attendees and calendar invitees, folders (nested as there), the summary (as AI notes), the person's own notes
(only with a key of the note's creator), and the transcript with speakers and times.

Not brought: images and attachments, links, and notes without a summary (the API does not give them).

"Me" in a transcript is, by the documentation, the note's owner: those lines are called "Eu" only in a note known to be
the person's (their own notes came with it, or with another of the same owner). Otherwise the name given is used.

When a workspace administrator has turned off transcripts for the API, notes come without them, the result says which, and
a later run completes them. A note the service keeps failing on is skipped and named. One list holds 6,000 notes; older
ones are asked for with "Show older ones".

A note brought once is not brought again, even if it was renamed or is in the trash. Notes that reached Açaí by another way,
such as an exported file, cannot be recognised for certain: one with the same title within a day is marked and left unticked.

## The key

Kept encrypted by the operating system's key store, left out of backups, never logged, and sent only to
`public-api.granola.ai`; redirects are not followed. "Forget the key" deletes it here; revoking it is done in Granola.

## Not tested with the real service

Everything was tested against a stand-in written from the documentation. No real key or account was used.
