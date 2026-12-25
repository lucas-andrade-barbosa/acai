# Salesforce

Salesforce needs an app registered in **your** org. An administrator does this once.

The menu and setting names below have **not been checked** against a real org; names in Salesforce Setup may differ.

1. In **Setup**, create an **External Client App** and enable its OAuth settings.
2. Callback URL, exactly: `http://localhost:1717/callback`
3. OAuth scopes: access to APIs (`api`) and access at any time (`refresh_token`).
4. Require PKCE. Açaí can work without a client secret; if your org requires one, paste it too.
5. In Açaí, **Connect → Salesforce**: paste the Consumer Key and, if you have a custom domain, your org's address
   (`https://yourcompany.my.salesforce.com`), then sign in in the browser.

Port 1717 on your computer must be free while signing in. Notes are created as Salesforce *Notes* (`ContentNote`) and
linked to the contacts whose e-mail matches an attendee.
