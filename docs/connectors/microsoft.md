# Microsoft 365 and Outlook

## For people using the app

In the first steps, or in **Settings → Calendar**, click **Sign in with Microsoft**. Your browser opens Microsoft's own page; choose
your account and allow Açaí to read your calendar. Açaí never sees your password, and talks to Microsoft straight from your computer.

- **Microsoft asks for an administrator.** Some organisations only let an administrator allow apps. Ask yours, or connect by the calendar's address.
- **I closed the page.** Click *Open the page again* in Açaí. It waits for 10 minutes.
- **Access ended.** Açaí says so on the home screen; click **Sign in with Microsoft**.
- **Creating events.** Açaí starts by only reading. The first time you create an event, it asks you to allow that too.
- **There is no button in my copy.** Copies built without the publisher's registration do not have it. In Outlook on the web open **Settings → Calendar → Shared
  calendars → Publish a calendar**, copy the ICS link and paste it in **Settings → Calendar**. Whoever has that link sees the calendar.

An event that Açaí created can be changed or deleted from Açaí: it shows what will change first. Events made elsewhere
are never offered. Outlook sends guests an update or a cancellation and offers no way to stop it, so for an event with
guests Açaí does nothing until you agree that they are told. The description of an online meeting is left for Outlook.
Removing the account and connecting it again makes Açaí forget which events it had created.

## For the publisher

Whoever builds and hands out Açaí registers it with Microsoft **once**. The registration goes into the build from the environment
and is not written in this repository. A fork registers its own.

1. Open <https://entra.microsoft.com/> with a **work or school** account (an app registered with a personal account can never have a verified publisher) → **App registrations → New registration**.
2. Under supported account types, choose **any organisation and personal accounts**.
3. Under **Authentication → Add a platform**, pick **Mobile and desktop applications** and add the redirect URI `http://localhost/callback`. Microsoft ignores the port of a `localhost` address.
4. Under **API permissions**, add these **delegated** Microsoft Graph permissions: `offline_access`, `User.Read`, `Calendars.Read` and `Calendars.ReadWrite`.
   The last one is asked the first time a person creates an event. Do not add mail permissions: Açaí does not use them with this app.
5. In the GitHub repository, open **Settings → Secrets and variables → Actions** and add the secret `ACAI_MICROSOFT_CLIENT_ID` with the **Application (client) ID**. No client secret is needed.
6. Run the **Windows installer** workflow on `main`. Other branches, pull requests and forks build an app without the button.
7. [Verify the publisher](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview). It is free, and needs a verified Microsoft AI Cloud Partner Program account
   and a domain of yours. Without it, Microsoft may stop people of other organisations from allowing the app by themselves, and tells them the publisher is not verified.

## Advanced: an app of your own

For Outlook drafts, for a build that came without the button, or for an organisation that only allows its own apps.
It is used instead of the publisher's from the next sign-in on.

### Register it

1. Open <https://entra.microsoft.com/> → **App registrations → New registration**.
2. Choose who can sign in. With **any organisation and personal accounts** there is nothing else to set. With **your organisation only**, also copy the **Directory (tenant) ID** and enter it in Açaí in the organisation field; without it Microsoft refuses the sign-in (`AADSTS50194`).
3. Under **Authentication → Add a platform**, pick **Mobile and desktop applications** and add the redirect URI `http://localhost/callback`. Microsoft ignores the port of a `localhost` address, so this covers the one Açaí picks.
4. Under **API permissions**, add these **delegated** Microsoft Graph permissions:

   | Permission | Why |
   | --- | --- |
   | `offline_access` | stay signed in |
   | `User.Read` | know which account is connected |
   | `Calendars.Read` | read calendars and events |
   | `Calendars.ReadWrite` | asked the first time you create an event in Açaí |
   | `Mail.ReadWrite` | only for Outlook drafts, under **Connect** |

5. Copy the **Application (client) ID** (and the tenant ID, if step 2 asks for it) into **Settings → Calendar → Advanced**, save, and click **Sign in with Microsoft**. No client secret is needed.

Some organisations only let an administrator grant permissions, or require a verified publisher.

### Outlook drafts

Under **Connect → Outlook**, connect with the application (client) ID of your own app; the publisher's is never used here. The organisation saved for the calendar is used here too, unless another is typed. Microsoft has no permission for drafts alone: `Mail.ReadWrite` lets an app read and change mail. Açaí only creates the draft and looks for that draft again after a lost answer; it never sends, and never asks for `Mail.Send`. If the permission is not granted, nothing is saved, and the calendar connection stays as it was.

References: [redirect URIs](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url), [calendarView](https://learn.microsoft.com/en-us/graph/api/calendar-list-calendarview).
