# Adding a connection

Add one file to `app/src/main/modules/connectors/providers/`. It is picked up automatically; nothing else changes.
The types are in `app/src/main/modules/connectors/provider.ts`.

```ts
export default {
  fake,        // stands in for the service's API in tests and demo runs
  provider: {
    id, name, category,
    description: { pt, en },
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt, en }, type: 'secret' }] },
    async connect(connection, api) { /* check access, return { account, identity } */ },
    actions: [action({
      id, label: { pt, en }, options,
      compose: (note) => payload,           // everything about the note that will leave the app
      show: (payload) => 'as the person reads it',
      async run({ connection, api, payload, options, step }) { return { url } },
    })],
  },
} satisfies ProviderModule
```

Rules:

- Use `api` for every request. It turns failures into errors that say whether trying again is safe, and it does not
  follow redirects, so a token is never sent somewhere else.
- A delivery that writes more than once wraps each write in `step(key, …)`, so a retry does not repeat what worked.
- Set `idempotent` only when sending again cannot create a duplicate.
- `run` sends nothing about the note but `payload`; `show` displays all of it. `compose` gives the same answer for the
  same note (no clock, no random values): a delivery is only sent while it still matches what was previewed.
- `note` already leaves out what the person unchecked.
- An action says what it gets beyond the chosen parts: `also` (event, folder and tag names, tasks) and `people`, how it uses
  the participants' addresses (`lookup`, `to` or `sent`). The automations screen tells the person from these, and a test
  compares them with what `compose` returns. An option that belongs to one note, such as a recipient, is `perNote`.
- When the place has to be looked up and seen before sending, or is one of too many to list, give the option
  `search: 'people'` (its `choices` gets the attendees' addresses) or `search: 'typed'` (it gets what the person typed, and
  nothing of the note). The search runs only when the person asks for it, the preview names what was chosen, and a value
  that no search showed is refused.
- An action that only makes a draft of a message sets `takesText`: it can then carry the person's follow-up message in place
  of the note. One that makes tasks has an option of type `items` and `tasks`, which reads what is there before anything is sent.
- `identity` is the real destination (address, workspace id), never a display name.
- Never put tokens, addresses or note text in logs or error messages.
- The stand-in returns `null` for requests that are not its own, and refuses bad credentials and bad bodies the way
  the real service does, according to its documentation.
- Add a test under `app/test/connectors/` with `contract: <id>` in its `describe`; a check fails without one.

## When an answer is lost

If the service can be searched, give the action a `find`: put `deliveryId` in what `run` creates, and have `find` look it up by that mark. The service calls it before making another, on a retry and when the person sends the same note there again. If not seeing it does not mean it is not there (it may have been moved or archived), answer `'unsure'`: the person is told, and trying again makes another. When an option holds names that can change, give the action a `place` that answers with the id alone. Without `find`, the person is told that something may be there already.

