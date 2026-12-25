# Contributing to Açaí

Thank you for helping. You can write in English or Portuguese. Pode escrever em português.

## Ways to help

- **Report a bug or share an idea.** Open an [issue](https://github.com/lucas-andrade-barbosa/acai/issues/new/choose). You do not need to know how to code.
- **Try a connection with the real service.** Most connections were tested only with stand-ins built from the documentation. Tell us what worked and what did not.
- **Improve a text.** The app speaks English and Brazilian Portuguese. Clear corrections are welcome in both.
- **Send code.** For a large change, open an issue first, so nobody works on something that will not fit.

Do not put real meetings in an issue, a test or a screenshot. That means no transcripts, names, e-mail addresses or keys.

Found a security problem? Follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Run the app

You need Node.js 24. Prefer the version in `.nvmrc`. On Windows, use 24.16 or newer: before it, the test process that opens connections sometimes ends without a message (code 3221226505).

```
npm ci
npm run dev
```

| Variable | Effect |
| --- | --- |
| `ACAI_FAKE=1` | Demo mode. Invents the microphone, the network and the models |
| `ACAI_USER_DATA=<folder>` | Uses a separate profile |

In PowerShell: `$env:ACAI_FAKE='1'; npm run dev`. The other variables are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#variables-for-development-and-tests).

Without `ACAI_FAKE`, `npm run dev` keeps its data in `%APPDATA%\Acai Dev`, away from the installed app. Transcribing on the computer needs the program in `app/resources/bin`, which is not in the repository. The next section says how to get it.

## Build the installer

There is one for 64 bit Windows (x64), one for a Mac with Apple silicon and two packages for 64 bit Linux (x64). There are two ways to make them.

**On GitHub.** In a fork, open **Actions**, choose **Windows installer**, **Mac installer** or **Linux packages**, and then **Run workflow**. The file stays available for 14 days. This is the easier way, because it includes the program that transcribes on the computer.

**On your computer.** After `npm ci`, run `npm run package:win -w app`. The installer comes out in `app/dist`. The transcription program goes in only if it is already in `app/resources/bin`. The script `app/scripts/speech-build.mjs` builds it, and needs Windows, git, cmake, Visual Studio and the Vulkan SDK. Without that program, the app can transcribe only with an online service.

- **Mac:** `npm run package:mac -w app`, after `speech-build-mac.mjs` and `mac-helper-build.mjs`, both in `app/scripts`. They need git, cmake and Apple's command line tools.
- **Linux:** `npm run package:linux -w app`, after `app/scripts/speech-build-linux.mjs`. It needs git, cmake, GCC 12 or newer and the Vulkan SDK.

Builds from a fork are not signed. They also have no Google or Microsoft sign-in button, because those belong to whoever publishes the build. To have them, register your own: [Google](docs/connectors/google.md#for-the-publisher), [Microsoft](docs/connectors/microsoft.md#for-the-publisher).

## Test

```
npm run typecheck
npm test
npm run e2e
```

`npm run e2e` builds the app and drives it with Playwright. The same checks run on every pull request.

## How the code is organized

| Folder | What is there |
| --- | --- |
| `app/src/main` | The main process: database, recording, transcription, AI, connections |
| `app/src/renderer` | The interface, in React |
| `app/src/preload` | The bridge between the two |
| `app/src/shared` | Types and contracts used by both |
| `app/test`, `app/e2e` | Unit tests, and tests that use the app like a person |
| `app/scripts`, `app/native` | Building the transcription program and the icons |
| `server` | The optional server for sharing notes. It has [its own README](server/README.md) |
| `docs/connectors` | How each connection works |
| `design/marca` | The logo and the brand manual, in Portuguese |

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the parts, the steps to add a feature and the rules to follow. To add a connection, read [docs/connectors/adding-a-provider.md](docs/connectors/adding-a-provider.md).

## Before you open a pull request

- Keep it to one subject and say what changes for the person using the app.
- Add or change a test when behavior changes.
- Write every text on the screen in English and in Brazilian Portuguese, in short and plain sentences.
- If the app starts talking to a new address, name it on the privacy page and in both READMEs.
- Do not add code, prompts, texts or images from other companies' apps. Code from openly licensed projects goes in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- For a change people will notice, add a line to [CHANGELOG.md](CHANGELOG.md).

What you send is published under the [MIT license](LICENSE) of this project.
