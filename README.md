# MusiKey

Sign in by playing a tune only you know.

![Learning a secret tune, and playing it to sign in](docs/screenshot.png)

MusiKey makes up a random 16-note tune, teaches it to you a few notes at a time, and uses it in place of a password. Play it on the on-screen piano, on your computer keyboard or on a MIDI keyboard. Speed and octave don't matter.

> **MusiKey is experimental.** It has not had an independent security review. Don't make it the only way into anything important.

## What it does

- **Tunes instead of passwords.** Each tune is picked at random from 12^16 possibilities (about 57 bits). After 5 wrong tries in a row, the key locks for good.
- **A song for every key.** Your tune unlocks a one-of-a-kind song, which plays when you sign in.
- **Backups that open anywhere.** One file, locked with its own 24-note recovery tune that you keep on paper.
- **Passkeys for websites (prototype).** A Firefox extension lets sites that support passkeys use MusiKey. It has been tested on webauthn.io.
- **Optional extra steps,** such as a 6-digit code from an authenticator app.

Everything stays on your computer. There is no account and no server to sign up to.

## Install on Linux

Download the newest version from the [Releases page](https://github.com/GrahamHartridge/MusiKey/releases). MusiKey needs a 64-bit Intel or AMD computer.

**Fedora:** download the `.rpm` file, then run this in the folder where you saved it:

```sh
sudo dnf install ./musikey-0.1.0-1.x86_64.rpm
```

Open MusiKey from your app menu. To remove it, run `sudo dnf remove musikey`.

**Other Linux systems:** download the `.tar.gz` file, unpack it, and open `musikey` inside the folder. This has been tried on Debian. Ubuntu 24.04 and later may block apps that are run this way.

Your keys are kept in `~/.config/musikey`, and removing MusiKey doesn't delete them. MusiKey isn't set up for Windows or macOS yet.

<details>
<summary>Build it yourself</summary>

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org).

```sh
git clone https://github.com/GrahamHartridge/MusiKey.git
cd MusiKey
npm install
node node_modules/electron/install.js
scripts/install-linux.sh
```

This adds MusiKey to your app menu, without needing administrator rights. To remove it, run `scripts/install-linux.sh --uninstall`.

</details>

### Firefox extension

Firefox only keeps signed extensions, and this one isn't signed yet, so it has to be added again each time Firefox restarts:

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and pick the `musikey-firefox-extension` file from the Releases page.
3. With MusiKey open, click the extension and choose **Connect**.

## How it protects your key

- The tune goes through PBKDF2 (600,000 rounds) and Argon2id (128 MB), mixed with a random secret stored on your computer. The result encrypts your song and private keys with AES-256-GCM.
- The tune itself is never saved.
- Passkeys use ES256 (P-256), and each one only works on the site it was made for.

**What it can't protect against:** someone who sees or films you playing your tune, or harmful software already running on your computer. A forgotten tune can't be reset.

Found a security problem? Please see [SECURITY.md](SECURITY.md).

## Get in touch

Questions, ideas, or interested in using MusiKey or developing it further? [Open an issue](https://github.com/GrahamHartridge/MusiKey/issues/new) and say hello. That includes companies, and anyone who would need different licensing.

Issues are public, so please don't post your tune, recovery tune or anything private. For security problems, follow [SECURITY.md](SECURITY.md) instead.

## What's in this repository

| Folder | Contents |
| --- | --- |
| `src` | The desktop app (Electron and TypeScript) |
| `browser-extension` | The Firefox extension for passkeys |
| `integrations` | Earlier experiments: libraries, a command-line tool and example servers. Not updated for tunes. |
| `packaging`, `scripts` | Files for making releases and installing |
| `dev-tests` | Test scripts used during development |

## License

Copyright (C) 2026 Graham Hartridge

MusiKey is free software under the [GNU General Public License](LICENSE), version 3 or, at your option, any later version. It comes with no warranty.

`integrations/musikey-core` is under the MIT License. `assets/public_suffix_list.dat` comes from [publicsuffix.org](https://publicsuffix.org) and is under the [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/).
