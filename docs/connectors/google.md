# Google

## For people using the app

In the first steps, or in **Settings → Calendar**, click **Sign in with Google**. Your browser opens Google's own page; choose
your account, tick every box and allow Açaí to see your calendar. Açaí never sees your password, and talks to Google straight from your computer.

- **Google says it has not verified this app.** That page appears until Google has reviewed Açaí. To go on, choose *Advanced* and then *Go to Açaí*.
- **I closed the page.** Click *Open the page again* in Açaí. It waits for 10 minutes.
- **Access ended.** Google ends an access that was not used for six months, or when you take it away in your Google account. Açaí says so on the home screen; click **Sign in with Google**.
- **Creating events.** Açaí starts by only reading. The first time you create an event, it asks you to allow that too.
- **There is no button in my copy.** Copies built without the publisher's registration do not have it. Connect by the calendar's address instead: in
  Google Calendar on a computer, open **Settings**, click your calendar under *Settings for my calendars*, then *Integrate calendar*, copy the
  *Secret address in iCal format* and paste it in **Settings → Calendar**. That address is read-only and works like a password. An administrator can hide it.

An event that Açaí created can be changed or deleted from Açaí: it shows what will change first, and asks Google to
e-mail the guests only if you turn that on. Events made elsewhere are never offered. Removing the account and
connecting it again makes Açaí forget which events it had created.

## For the publisher

Whoever builds and hands out Açaí registers it with Google **once**. The registration goes into the build from the environment
and is never written in this repository: [Google's policies](https://developers.google.com/identity/protocols/oauth2/policies) do not allow
client credentials in public repositories. A fork registers its own.

1. Open <https://console.cloud.google.com/>, signed in with an account that will stay with the project, and create a project.
2. In **APIs & Services → Library**, enable **Google Calendar API**.
3. In **Google Auth Platform → Branding**, fill in the app name, the support address, the home page and the privacy policy.
4. In **Audience**, choose *External* and then **Publish app**. Left in *Testing*, it only takes the people you list and Google ends each sign-in after 7 days.
5. In **Data access**, add these scopes:

   | Scope | Why |
   | --- | --- |
   | `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | list the person's calendars |
   | `https://www.googleapis.com/auth/calendar.events.readonly` | read events; asked of everyone |
   | `https://www.googleapis.com/auth/calendar.events` | asked the first time a person creates an event |

   Do not add Gmail scopes: Açaí does not use them with this client.
6. In **Clients**, create an OAuth client of type **Desktop app**. There is no redirect address to fill in. Copy the ID and the secret then, since the console may not show the secret again.
7. In the GitHub repository, open **Settings → Secrets and variables → Actions** and add, under **Secrets**:

   | Secret | Value |
   | --- | --- |
   | `ACAI_GOOGLE_CLIENT_ID` | the client ID, ending in `.apps.googleusercontent.com` |
   | `ACAI_GOOGLE_CLIENT_SECRET` | the client secret |

8. Run the **Windows installer** workflow on `main`. Other branches, pull requests and forks build an app without the button.
   To build on your own computer, set the same variables in the terminal before `npm run package:win -w app`.
9. In the **Verification Center**, ask Google to verify the app. It wants a home page on a domain of yours (checked in Search Console), a privacy policy on that
   same domain, the reason for each scope, and an unlisted YouTube video of the sign-in and of what each scope is for. Google says it takes up to 10 days.
   Until then people see the "unverified app" page, and only **100 new people** can sign in.
10. Once verified, add the **variable** (not a secret) `ACAI_GOOGLE_VERIFIED` with the value `true` in the same GitHub page, and build again: the app stops explaining Google's warning.

An installed app cannot hide its client's secret: whoever has the installer can take it out, and Google does not treat it as
confidential for this type of client. It gives no access to anyone's data by itself. Changing the client later makes everyone sign in once more.

## Advanced: a client of your own

For Google Docs and Gmail drafts, for a build that came without the button, or if you prefer your own registration.
It is used instead of the publisher's from the next sign-in on.

### Register it

1. Open <https://console.cloud.google.com/> and create a project.
2. In **APIs & Services → Library**, enable **Google Calendar API**.
3. In **Google Auth Platform → Branding**, fill in the app name and your contact address.
4. In **Audience**, choose *Internal* (Google Workspace, only your organisation) or *External*.
5. In **Data access**, add these scopes:

   | Scope | Why |
   | --- | --- |
   | `https://www.googleapis.com/auth/calendar.calendarlist.readonly` | list your calendars |
   | `https://www.googleapis.com/auth/calendar.events.readonly` | read events |
   | `https://www.googleapis.com/auth/calendar.events` | asked the first time you create an event in Açaí |

6. In **Clients**, create an OAuth client of type **Desktop app**.
7. Copy the client ID and the client secret into **Settings → Calendar → Advanced**, save, and click **Sign in with Google**.

### Google Docs and Gmail drafts

These two always use your own client, never the publisher's. The same one serves both. In the same project also enable the **Google Drive API** and the **Gmail API**, add the
scopes below, then connect **Google Docs** or **Gmail** on the **Connect** page.

| Scope | Why | Google's class |
| --- | --- | --- |
| `https://www.googleapis.com/auth/drive.file` | create documents; Açaí sees only the files and folders it made | non-sensitive |
| `https://www.googleapis.com/auth/gmail.compose` | create drafts | **restricted** |

Gmail's scope allows sending too; Açaí only ever creates drafts. Because Google classes it as restricted, a published
*External* app using it needs Google's verification; *Internal* apps and test users do not.

Google does not treat the secret of a desktop client as confidential; Açaí still stores it encrypted by the operating system, and uses PKCE as well.

## Things to know

- An *External* app left in **Testing** only accepts the test users you list, and Google expires its sign-in after **7 days**. Publish the app (or use *Internal*) to stay connected.
- A published *External* app that asks for these scopes shows an "unverified app" warning until Google verifies it.
- Sign-in opens your browser and returns to `http://127.0.0.1:<random port>/callback` on your own machine. Nothing needs to be typed as a redirect address for a desktop client.

References: [desktop apps](https://developers.google.com/identity/protocols/oauth2/native-app), [refresh token expiry](https://developers.google.com/identity/protocols/oauth2), [calendar scopes](https://developers.google.com/workspace/calendar/api/auth).
