# Building desktop packages

<a id="install-valen-skydive-070"></a>
<a id="macos-first-launch"></a>
<a id="portable-linux"></a>

[Download and install](https://valen-team.github.io/skydive/docs/start/packaging/) · [macOS permissions](https://valen-team.github.io/skydive/docs/start/packaging/#macos-first-launch) · [Portable Linux](https://valen-team.github.io/skydive/docs/start/packaging/#portable-linux) · [Code signing policy](https://valen-team.github.io/skydive/docs/start/packaging/#code-signing-policy) · [中文安装指南](https://valen-team.github.io/zh-Hans/skydive/docs/start/packaging/)

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). Valen Skydive builds Windows release installers from the public repository in [GitHub Actions](../.github/workflows/installers.yml).

- **Committers and reviewers** · [Valen Team maintainers](https://github.com/orgs/Valen-Team/people) ([`Liuziyu77`](https://github.com/Liuziyu77), [`SYuan03`](https://github.com/SYuan03), [`yuhangzang`](https://github.com/yuhangzang))
- **Approvers** · [`yuhangzang`](https://github.com/yuhangzang)
- **[Privacy policy](https://valen-team.github.io/skydive/docs/start/models-and-privacy/#privacy-policy)** · Valen Skydive collects no usage analytics. It will not transfer any information from your screen or tasks to other networked systems unless specifically requested by the user or the person installing or operating it. Installed builds check for updates by default.

The Installers workflow requests Windows release signing on version tag pushes only when the Actions variable `SIGNPATH_RELEASE_READY` is `true`. Otherwise the EXE is unsigned. Manual runs can request test signing with `sign_windows`. Before running the installer, compare its SHA-256 digest with the entry in `SHA256SUMS.txt` from the same release.

<a id="optional-speech-pack"></a>

## Offline speech packs

[Release builds](../.github/workflows/installers.yml) bundle Mandarin and English speech recognition. For manual builds, choose `with_voice` in the workflow or pass `--with-voice <archive-or-dir>` to the builder. Keep the [license notice](licenses/x-asr-notice.txt) with the model.

For offline installation, supply the original archive. Whisper Base (`multilingual`) and Qwen3-ASR (`qwen3`) also need the matching Silero VAD file. For the default pack, use `--pack zh-en` and omit `--vad`.

```sh
node tools/voice-install.mjs --pack multilingual --offline-only \
  --archive ./sherpa-onnx-whisper-base.tar.bz2 --vad ./silero_vad.onnx --target ./voice
```

### Download mirrors and offline launchers

Downloads use GitHub directly by default and verify the pinned SHA-256 before extracting. Linux requires `tar` and `bzip2`. On Windows the installer prefers the system `tar.exe`.

If GitHub is slow, set one of these environment variables before launching the app. Source builds also read them from the project’s `.env` file.

- `SKYDIVE_GITHUB_MIRRORS=auto` probes GitHub and the [built-in third-party mirrors](../tools/voice-download.mjs) in parallel when you start the download. The mirrors receive your IP address and the public model URL. GitHub is preferred at 1 MiB/s or faster. Otherwise the installer tries the fastest responding mirror first. A failed download or checksum mismatch moves to the next available source.
- `SKYDIVE_GITHUB_MIRRORS` also accepts a comma-separated list of trusted HTTPS prefixes instead of the built-in list.
- `SKYDIVE_VOICE_URL` sets a single HTTPS archive URL for the `134 MB` Mandarin & English pack and takes precedence over mirror selection. `SKYDIVE_MULTILINGUAL_VOICE_URL` does the same for the optional `198 MB` multilingual pack, and `SKYDIVE_QWEN3_VOICE_URL` does the same for the optional `838 MB` Qwen3-ASR 0.6B pack.

You can also use a launcher under the same account that runs Valen Skydive. Restart the app after installing from a launcher.

| System | Command or shortcut |
| --- | --- |
| macOS | In Terminal, run `"/Applications/Open Skydive.app/Contents/Resources/install-voice.command"` |
| Windows | **Start → Valen Skydive → Install offline speech** or run `"%LOCALAPPDATA%\Programs\Valen Skydive\install-voice.cmd"` in Command Prompt |
| Debian package | `/opt/open-skydive/install-voice` |
| Portable Linux | `./install-voice` inside the extracted directory |

To transfer a model offline, pass the path of the original `.tar.bz2` archive as the first argument to the launcher. The [model name and checksum](../desktop/speech.mjs) must match the bundled version. The default model directory is inside `.cache/open-skydive` in your home folder. To use an existing extracted model, set `SKYDIVE_ASR_DIR` to its directory before launch. Unset this override to use the in-app downloader.

## Build from source

Use a clean checkout, Node.js 22.12 or newer, npm with optional dependencies enabled, and a temporary filesystem that permits execution. From the project root, run `npm ci` and `npm test`. For each installer, place the matching [official Electron 45.7.0 ZIP](https://github.com/electron/electron/releases/tag/v45.7.0) in the checkout or pass an absolute path. Leave the ZIP compressed.

The [installer script](../tools/build-installers.mjs) checks host tools, application files, native dependency versions and the ZIP digest. Append `--check` to run only those checks. Packages and matching SHA-256 files appear in `out/`.

### Apple silicon Mac

Use macOS with `ditto`, `plutil`, `codesign` and `pkgbuild`. The builder verifies the app's ad hoc signature and writes the PKG first. It then tries to create and verify a DMG with `hdiutil`. If that step fails, the PKG remains available. Set `SKYDIVE_SKIP_DMG=1` to skip the disk image.

```sh
npm run package:installer -- darwin-arm64 electron-v45.7.0-darwin-arm64.zip --check
npm run package:installer -- darwin-arm64 electron-v45.7.0-darwin-arm64.zip
```

#### Developer ID signing and notarization

In a Git checkout with the `package:mac:signed` script, run `npm ci` and install the matching [Developer ID Application and Installer certificates](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/) and private keys in the login keychain. Signing with an individual membership displays the developer's name. The command uses the pinned Electron ZIP and writes signed installers to `out/signed/`. Append `-- --with-voice <archive-or-dir>` to bundle the offline speech pack.

```sh
npm run package:mac:signed
```

To distribute the installers, create a local Keychain profile once. Substitute your Apple Account and Team ID, then enter an [app-specific password](https://support.apple.com/102654) at the hidden prompt.

```sh
xcrun notarytool store-credentials valen-skydive --apple-id 'you@example.com' --team-id 'YOURTEAMID'
npm run notarize:mac
```

The second command submits the signed DMG and PKG to Apple, staples the tickets, checks Gatekeeper and writes the installers with fresh SHA-256 files to `out/notarized/`. These local commands leave GitHub Releases unchanged.

#### GitHub Actions releases

The [Installers workflow](../.github/workflows/installers.yml) uses the `macos-signing` environment only on version tag pushes. Restrict this environment to tags matching `v*` and limit tag creation to trusted maintainers. A workflow on an allowed tag can access the environment secrets. Pull requests and manual test builds use ad hoc signing.

Store these five secrets in the environment. Keep the private keys and passwords out of Git.

| Environment secret | Value |
| --- | --- |
| `MACOS_CERTIFICATE_P12` | Base64 of one encrypted PKCS#12 export containing both Developer ID identities, their private keys and the intermediate certificate |
| `MACOS_CERTIFICATE_PASSWORD` | Password for the export |
| `APPLE_ID` | Apple Account email |
| `APPLE_TEAM_ID` | Team that issued both certificates |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for the notary service |

The runner signs both installers, submits them to Apple and checks the stapled tickets and Gatekeeper before publishing. If either submission fails or times out, the release job stays blocked. Check each submission ID from the job log with `xcrun notarytool info <id> --keychain-profile valen-skydive` on a configured Mac.

### Windows x64 from Linux

Use Linux with `unzip` and NSIS (`makensis`). Keep the host's dependencies intact. Install the Windows packages into a separate directory using an npm version that supports `--os` and `--cpu`. The override points at the directory containing `@koromix/koffi-win32-x64` and `sherpa-onnx-win-x64`.

```sh
win_build=$(mktemp -d)
cp package.json package-lock.json "$win_build/"
npm ci --prefix "$win_build" --ignore-scripts --include=optional --os=win32 --cpu=x64
SKYDIVE_NATIVE_MODULES="$win_build/node_modules" npm run package:installer -- win32-x64 electron-v45.7.0-win32-x64.zip --check
SKYDIVE_NATIVE_MODULES="$win_build/node_modules" npm run package:installer -- win32-x64 electron-v45.7.0-win32-x64.zip
```

The cross-build checks files and produces an NSIS installer. Test installation, launch, input, speech and uninstall on Windows before relying on this build.

### Linux x64

Use a glibc host with `unzip` and `dpkg-deb` for the Debian package. For the portable archive, use GNU tar, gzip and the installed Linux Electron distribution.

```sh
npm run package:installer -- linux-x64 electron-v45.7.0-linux-x64.zip --check
npm run package:installer -- linux-x64 electron-v45.7.0-linux-x64.zip
npx install-electron
npm run package:linux
(cd out && sha256sum -c open-skydive-linux-x64.tar.gz.sha256)
```

The portable builder checks the installed Electron version against the manifest and lockfile. It normalizes archive ordering, timestamps and ownership. It also exercises the speech launcher against a temporary model directory without downloading a model.

### What goes into a package

All four builds use the [same file list](../tools/stage-app.mjs). Update it when adding runtime files. Dependencies include Koffi, Sherpa ONNX and the target's native bindings. Third-party license texts include the [Apache license](../tools/licenses/Apache-2.0.txt) and [ONNX Runtime notice](licenses/onnxruntime.txt). Build from trusted, clean dependencies. Version checks alone cannot detect modified installed binaries.

The list excludes project environment files, profiles, recordings, tests and speech models. Keep credentials outside the checkout and distribute only the intended artifacts and checksum files. Mac and Linux builders load the native dependencies using the staged Electron executable. Test the extracted or installed app away from the checkout. Follow the [isolated display checks](testing.md) for tests that move the pointer or send keystrokes.
