# Realtime-Bench browser adapter

The [Playwright adapter](launcher.mjs) runs the source visual agent in a
disposable Chrome profile. All 15 public tasks use the same Pixels-only path.
The model reads the unchanged goal, including any game key guide, and sees
only tab screenshots and general turn history. The launcher neither extracts
key constraints nor collects CDP accessibility data or DOM text. Only
explicit `ax: true` calls to the runner enable browser control observations.

The launcher uses GPT-6.1 Terra with `reasoning.effort=none` through the official Responses API usage proxy. The [planner and verifier](plan.mjs) and [input loop](runner.mjs)
use the same code as the local simulator. The browser run uses Playwright
for tab capture and input and runs independently of the Electron desktop app.

## Run from a checkout

Install Chrome, Node.js 22.12 or newer, and Python 3.11 or newer or uv.
Check out the revision you want to evaluate. From the repository root run

```sh
npm ci
git rev-parse HEAD
node tools/visual/launcher.mjs open
```

1. In the isolated [browser test window](https://realtimeagents.org/test/web/),
   select **Try** for a single task or use the 15-task form for a full run.
   You can also append a task ID to the `open` command for a single task.
   Enter the agent name, model, commit hash printed above and contact email.
   Identify the run as a Playwright browser run with the official launcher.
2. Keep only the test tab open and share that tab. The site records video
   and inputs. The agent acts without asking for confirmation. Keep personal
   accounts and unrelated content out of the profile.
3. In a second terminal, set `OPENAI_API_KEY` in the launcher's environment.
   This uses standard API billing. The agent requires the loopback proxy.
   Keep the key out of the TOML file.
4. Copy the site's [official launcher command](https://github.com/RealtimeAgents/Realtime-Bench/tree/main/examples/desktop_agents).
   Replace the value of `--agent` with the quoted TOML path printed in the
   first terminal. Go to the first task and run the command. Leave **Start
   task** to the agent. Ctrl-C in the launcher terminal stops the run.

## Check the trajectory

The generated TOML enables `trajectory = true`. The launcher's `usage_proxy`
forwards both planning and verification to `https://api.openai.com/v1/responses`. **After each task
the launcher sends prompts, screenshots and model responses to the
Realtime-Bench team, even for runs you never submit for review.** Keep
the command, run links and output directory private.

Leave the launcher running through its final upload. Look for
`sent the trajectory of` for each task and check for upload errors.
The default `desktop-agent-runs/` folder contains each task's `prompt.txt`,
`trajectory.jsonl`, `timeline.jsonl`, screenshots under `files/` and a local
`output.log`. The site grades the run. Save the results before closing
Chrome, which removes the temporary profile and TOML.

Verify API access and trajectory upload with one official task before a
leaderboard run. A local benchmark result does not confirm API access or
upload on the test site.

For leaderboard review, complete three full runs with the same agent, model
and commit, starting each next run from the results page. Include the commit
hash and a link to this adapter when submitting for review.


## Local preview regression

`evaluateLocal` in [local-eval.mjs](local-eval.mjs) accepts an existing
loopback preview server, a directory of upstream task instructions, an
explicit list of task IDs, and a model transport supplied by the caller.
It uses the same Pixels-only settings, browser viewport, prompt and runner as the launcher.
The browser can access only its preview UI resources. The controller reads
the grade after the fixed time limit and after closing the agent page.
The output contains local events, frames, per-task request counts and
independent grades. It is separate from official site trajectories.
