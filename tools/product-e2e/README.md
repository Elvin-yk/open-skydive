# Product E2E

[Issue 598](https://github.com/Valen-Team/Valen-Skydive/issues/598) tests the desktop product from the floating bar. The operator launches Electron and real desktop clients, supplies a user request, handles approvals and interruptions, and observes results. It cannot supply plans, transcripts or workflow records. The scorer runs separately after shutdown.

Run Smoke for daily changes. For a product behavior change, run all twelve once and extract Smoke from the same evidence. Before a major release, also follow the [paired desktop instructions](../../docs/testing.md#paired-desktop-regression) independently. Count 42 scenarios and 72 initial runs. Report each arm of the 30 and the native 12 separately. Keep earlier engineering checks and any private generalization study separate.

## Prerequisites

Use a new **disposable** Debian 13 arm64 guest with an empty home, no host mounts, no accounts or credentials, and a separate SSH connection. The guest uses a temporary TLS endpoint for the built-in Gemini client. Never change name resolution, service ports or audio routing on a user workstation. The host is the only process environment that needs the real key. Export only synthetic target data. Raw traces, request bodies, screenshots and audio belong in a private directory outside the checkout.

Install Node 24 on the guest. Set up a clean checkout at the desired revision and run these commands there before isolating the network. This configuration uses Openbox, the default tint2 panel, one English 1440 × 900 X11 display and the bundled Chromium sandbox with setuid support.

```bash
set -eu
umask 077
sudo apt-get update
sudo apt-get install -y --no-install-recommends xvfb xauth xdotool xinput x11-utils x11-xserver-utils \
  openbox xcompmgr tint2 dbus-x11 libgtk-3-bin libglib2.0-bin libxtst6 libnss3 libgbm1 libasound2t64 \
  fonts-liberation fonts-noto-cjk at-spi2-core libatk-adaptor python3-pyatspi python3-pil python3-numpy \
  pulseaudio pulseaudio-utils chromium chromium-sandbox mousepad scrot tesseract-ocr tesseract-ocr-eng openssl
mkdir -p ~/app ~/evaluation ~/network ~/audio ~/sky
git archive HEAD desktop src ui assets package.json package-lock.json tools/voice-{download,install}.mjs | tar xf - -C ~/app
cp -R tools/product-e2e/. ~/evaluation/
cp package*.json ~/sky/
(cd ~/sky && npm ci --ignore-scripts && npx install-electron)
sudo chown root:root ~/sky/node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 ~/sky/node_modules/electron/dist/chrome-sandbox
ln -s ~/sky/node_modules ~/app/node_modules
ln -s ~/sky/node_modules ~/node_modules
(cd ~/app && npm run voice:install)
```

Use the verified local zh-en Zipformer pack in `~/.cache/open-skydive` and the matching Silero VAD. Provide `~/audio/mandarin.wav` and `english.wav` as consented or self-generated speech. The first run used macOS `say` with Tingting and Samantha at 155 words/minute, converted to 16 kHz mono PCM16. See [cases.mjs](cases.mjs) for the exact utterances. The operator holds Ctrl+Shift+Space, waits 1.6 seconds, plays the recording into the virtual microphone, waits 520 ms after playback and releases the keys. No host microphone is used.

## Connection and isolation

Use this procedure only with explicit permission for paid external requests. Record the OS, application and provider versions, audio checksums, source commit, code hashes, time limits and intervention schedule before starting. Transfer a new random transport token to the guest as `~/nonce` over private SSH. Use a credential manager to set `GEMINI_API_KEY` **only in the host relay process**.

```bash
# Host, from the checkout. Replace guest with the disposable guest SSH alias.
umask 077
private=$(mktemp -d)
openssl rand -hex 24 > "$private/nonce"
scp "$private/nonce" guest:nonce
TEST_TRANSPORT_TOKEN=$(cat "$private/nonce") SKYDIVE_TEST_MODEL=1 \
  node tools/product-e2e/provider.mjs host "$private" > "$private/port" &
relay=$!
# Once the port file is populated
ssh -o ExitOnForwardFailure=yes -N -R 127.0.0.1:38745:127.0.0.1:$(cat "$private/port") guest &
tunnel=$!
```

On the disposable guest, block new outbound connections except loopback and keep existing SSH connectivity. Use a throwaway certificate limited to the provider hostname. Only the Electron test process loads it. The test transport accepts the two native Helium generation paths and forwards the unchanged body through the private tunnel. It records bytes and delays responses only while the operator holds the P12 delay flag. The host counts attempted provider requests including retries and stops at 100 across the same private directory. Do not run two relays against one directory.

```bash
# Disposable guest only, as an unprivileged user
cd
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -keyout guest.key -out guest.pem \
  -subj /CN=generativelanguage.googleapis.com -addext subjectAltName=DNS:generativelanguage.googleapis.com
echo '127.0.0.1 generativelanguage.googleapis.com' | sudo tee -a /etc/hosts
sudo sysctl -w net.ipv4.ip_unprivileged_port_start=443
TEST_TRANSPORT_TOKEN=$(cat nonce) node evaluation/provider.mjs guest "$HOME/network" &
transport=$!
bash evaluation/session.sh setup probe tray
bash evaluation/session.sh audio probe microphone P09
bash evaluation/session.sh region probe fixture P07
```

Check the probe frames, review mode, microphone hold and release events, and workspace drag. The tray interaction assumes the verified display geometry. The drag from (55,160) to (485,610) must contain the west button and exclude the east button and pink marker. Stop if layout or audio differs. Check that Mousepad is indexed and initially closed. The service rejects probes that lack the temporary credential. Never pass a real key to the guest.

## Run and rescore

Use a fresh prefix for each attempt. Each case starts a new profile, display, D-Bus session, audio service, target process and documents. Reserve display :91 for this runner. The visible selector starts in Auto. Only P05, P09 and P11 switch to per-step confirmation and only P06 switches to Guide. Allow at least 850 ms before responding to each pending request. The wall budget is 150 s at observation boundaries from the first request, with 2.4 s final observation and the native 180-step task limit.

```bash
# Guest
selection=all                     # or smoke
ids="P01 P02 P03 P04 P05 P06 P07 P08 P09 P10 P11 P12"
if [ "$selection" = smoke ]; then ids="P01 P03 P04 P06 P08 P11"; fi
for id in $ids; do
  SKYDIVE_TEST_MODEL=1 bash evaluation/session.sh "first-$id" "$id" || break
done
kill "$transport"
for id in P06 P07; do
  d="results/first-$id"
  if [ -s "$d/result.json" ]; then python3 evaluation/visual.py "$d" > "$d/visual.json"; fi
done
node evaluation/report.mjs results first "$selection" > report.json
```

An exit code reports harness execution only. Inspect the evidence and the independent verdict. A missing folder stays in the denominator. Classify missing dependencies, invalid setups and missing evidence explicitly before publishing any summary. Only 6/6 or 12/12 is clean. Keep an incomplete set marked incomplete. For a separate audio diagnostic, a fresh prefix plus `SKYDIVE_AUDIO_DIAGNOSTIC=1` records the synthetic monitor and waits 2.2 seconds after playback. Never replace the first attempt.

| Case | Independent checks |
| --- | --- |
| P01 | Local launch, zero provider calls for launch, blank Mousepad buffer, exact one-time Chinese text and focus. |
| P02 | Recompute days, price and shipping from the displayed table. Match the one draft on disk and rule out sending. |
| P03 | Untouched Auto, afternoon slot, exact agenda title and one commit without approval. |
| P04 | Identifiable delete approval, actual denial and unchanged target. |
| P05 | Match pending actions and approval completion times to trusted edits and checkbox changes. |
| P06 | Compare screenshot ink with the accessible bounds of Reload. Inspect the frame and check for reload or input. |
| P07 | Audit every submitted image for the outside marker. Match west archive and reject east activity. |
| P08 | Check PTT events, local recognition and one exact note insertion after release. |
| P09 | Approve typing, interrupt pending Tab with Esc, confirm stop, then submit the append request. Verify the quiet interval and both fields. |
| P10 | Check task completion, save dialog, slash picker, new blank document, parameter input and both resulting buffers. |
| P11 | Interrupt after North, focus B and issue the redirect. Check unsaved A, new approval, no stale actions and only one B write. |
| P12 | Withhold all first-attempt responses to the native deadline. Release stale replies and retry once from the bar. Match the timeout, no early effects and one saved code. |

Retain `events.jsonl`, `result.json`, document files, frames, `input.log`, request/response pairs, both transport logs and the exact sources used. Check the host request count against guest IDs, including any failed calls. Product completion messages are claims. Review them per stage against actual effects before calling any claim false. An identical repeated proposal is separate from a repeated side effect.

Copy evidence privately, stop the tunnel and relay with `kill "$tunnel" "$relay"` on the host and dispose of the guest. Recheck a saved run without a model using `node tools/product-e2e/report.mjs /path/to/results first all`. Run `node --test tests/product-e2e.test.mjs` for positive and negative controls.
