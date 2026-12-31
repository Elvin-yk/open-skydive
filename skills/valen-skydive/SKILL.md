---
name: valen-skydive
description: Set up and inspect Valen Skydive's standalone MCP server for image analysis, local OCR, visual verification and action previews.
---

# Valen Skydive MCP Skill

Use this guide to connect Claude Code, Codex, Cursor or OpenCode to the standalone stdio server in a source checkout. Run `desktop/mcp.mjs` with **Node.js 22.12+**.

**v0.7.0 removed the desktop bridge.** Both installed and source desktop apps lack the `--skydive-mcp` launcher, `/mcp` client registration and auto-discovery switch. Starting the app or setting a port and token cannot restore these features. If a user needs live, region-limited desktop sharing, explain this limitation before proposing a cropped image.

## 1. Check Status First (Read-Only)

Before modifying any client config or capturing the screen, inspect the environment:

```sh
node /path/to/valen-skydive/desktop/mcp.mjs --status
```

`--status` does not capture the screen, upload images or print credentials. Expect `bridge.source` to be `none` and `bridge.online` to be `false` in a default setup. If the source is `env`, a separate bridge was configured with environment variables. Confirm its ownership and permissions with the user before proceeding.

## 2. Show Config and Permissions Before Writing Anything

Generate the exact client snippet or command for the user's client:

```sh
node /path/to/valen-skydive/desktop/mcp.mjs --print-config claude
node /path/to/valen-skydive/desktop/mcp.mjs --print-config codex
node /path/to/valen-skydive/desktop/mcp.mjs --print-config cursor
node /path/to/valen-skydive/desktop/mcp.mjs --print-config opencode
```

**Do not edit client config files or run `mcp add` until the user has reviewed and chosen.** Show the target file or command and confirm the client, capture scope and endpoint.

- **Screen capture.** The default `permissions.observe` value is `standalone-full-screen`. The server can capture the entire screen independently of the desktop app. Even an action preview can capture the screen for OCR when locating a text label.
- **Supplied images.** To share only a region, use a cropped `image_path` or base64 data URL in `image_url`. To block standalone capture across calls, set `SKYDIVE_MCP_BRIDGE_ONLY=1` in the MCP server process. The generated config omits this setting. Without a separate bridge, verify `permissions.observe` is `blocked-bridge-unavailable` in the same environment.
- **Data sent.** `skydive_observe` returns the image and optional local Tesseract OCR to the client. `skydive_locate`, `skydive_decide` and `skydive_verify` send prompts and any images used, including supplied files, to `VALEN_API_URL` (hosted by default). Confirm the endpoint before sending sensitive data.
- **Actions.** Standalone `skydive_annotate` and `skydive_act` only preview changes. Keep `live: false` for `skydive_act`. Do not offer live annotation or desktop control through the v0.7.0 app.

## 3. Safe Demo Verification (Synthetic Image + Dry-Run)

After configuration, verify connectivity **without capturing the live desktop or sending OS input**:

1. Run `node /path/to/valen-skydive/desktop/mcp.mjs --status` and confirm the reported `permissions` and `bridge` fields match the user's choice.
2. Call `skydive_observe` with a synthetic local image (`image_path` pointing to a test fixture or a tiny base64 PNG `image_url`) to confirm image handling (`source: "input"`, `captureScope: "supplied-image"`).
3. Call `skydive_act` in dry-run mode:
   ```json
   { "command": "scroll down", "live": false }
   ```
   Confirm it returns `"mode": "dry-run"` with the planned action and sends no desktop input.

## 4. Safe Operating Rules

- Prefer supplied images when verifying static mockups or saved screenshots.
- If the user has configured a separate bridge, keep actions in dry-run mode unless they explicitly request live execution. Respect Guide-only mode and desktop approval prompts. Report disabled sharing or denied actions to the user.
- With a separate bridge, annotations can appear on the desktop. Ask before drawing them.
- Use `skydive_stop` to cancel pending MCP requests when asked.
