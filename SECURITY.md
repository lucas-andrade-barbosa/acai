# Security

## Report a problem in private

Use GitHub's private report: open the **Security** tab of this repository and click **Report a vulnerability**, or go straight to [this form](https://github.com/lucas-andrade-barbosa/acai/security/advisories/new). Only the maintainers can read it. Please do not open a public issue.

Pode escrever em português.

It helps to say:

- the version, which is in **Settings → About**;
- what someone could do with the problem;
- the steps to see it, using an invented meeting.

Do not send real transcripts, names or keys.

## Versions

Fixes go into a new release. Older versions are not updated, so please check the problem in the [latest release](https://github.com/lucas-andrade-barbosa/acai/releases/latest) first.

## What counts

Reports about the desktop app in `app/`, the optional server in `server/` and the installer are welcome. Some examples:

- text from a meeting, a calendar or a file that makes the app send something or change something without the person;
- a web page or another program that reads notes without the key it needs;
- a key that ends up in a log, a backup or the interface;
- a shared note that opens for someone who should not see it.

## Known limits

These are how the app works today and are written in the [README](README.md#what-leaves-your-computer):

- Notes and backups are not encrypted on the disk. Whoever can open your account on the computer can read them.
- On Linux without GNOME Keyring or KWallet, the keys of the services you connect have weak protection. The app says so where you type them.
- The app lock hides the screen and does not encrypt anything.
- The installers are not signed, so Windows may show a warning and a Mac refuses to open Açaí the first time. Download it only from this repository's releases page. GitHub shows the SHA-256 of each file there, which you can compare with `Get-FileHash` in PowerShell, `shasum -a 256` on a Mac or `sha256sum` on Linux.
