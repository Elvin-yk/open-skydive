import test from 'node:test'
import assert from 'node:assert/strict'
import { createNativeApproval } from '../desktop/native-approval.mjs'

const request = {
  operation: 'fileDrop',
  app: 'Notes',
  files: ['/tmp/report.txt'],
}

function setup() {
  const owner = {
    closed: false,
    abortController: new AbortController(),
    assertDisplay() {},
    assertUnlocked() {},
    focusToken: () => 42,
    driver: { foreground: () => 42 },
  }
  const config = { desktop: true, guide: false, dryRun: false }
  let blocked = false
  const dialog = Promise.withResolvers()
  let prompt
  const approval = createNativeApproval({
    getControl: () => owner,
    getConfig: () => config,
    getWindow: () => ({ isFocused: () => false }),
    captureBlocked: () => blocked,
    dialog: {
      showMessageBox(_, options) {
        prompt = options
        return dialog.promise
      },
    },
  })
  return {
    owner,
    config,
    dialog,
    approval,
    setBlocked(v) {
      blocked = v
    },
    get prompt() {
      return prompt
    },
  }
}

test('caller cancellation and revoked control invalidate even a late Allow response', async () => {
  for (const kind of ['caller-signal', 'revoke-owner']) {
    const f = setup()
    const caller = new AbortController()
    const result = f.approval.confirm(request, caller.signal)
    assert.equal(f.prompt.signal.aborted, false)
    if (kind === 'caller-signal') caller.abort()
    else f.owner.abortController.abort()
    assert.equal(f.prompt.signal.aborted, true)
    f.dialog.resolve({ response: 1 })
    await assert.rejects(result, /已取消|授权/)
  }
})

test('approval detaches the dialog signal after Allow and rejects oversized unpreviewable payloads', async () => {
  const f = setup()
  const result = f.approval.confirm(request)
  f.dialog.resolve({ response: 1 })
  assert.equal(await result, f.owner)
  f.owner.abortController.abort()
  assert.equal(f.prompt.signal.aborted, false)

  const f2 = setup()
  await assert.rejects(f2.approval.confirm({ big: 'x'.repeat(5000) }), /无法完整预览/)
})

test('guide, dry-run, and tray-hidden modes cannot open the prompt or reuse pending approval', async () => {
  for (const flag of ['guide', 'dryRun', 'blocked']) {
    const f = setup()
    if (flag === 'blocked') f.setBlocked(true)
    else f.config[flag] = true
    await assert.rejects(f.approval.confirm(request), /真实桌面控制授权/)
    assert.equal(f.prompt, undefined)

    if (flag === 'blocked') f.setBlocked(false)
    else f.config[flag] = false
    const result = f.approval.confirm(request)
    if (flag === 'blocked') f.setBlocked(true)
    else f.config[flag] = true
    f.dialog.resolve({ response: 1 })
    await assert.rejects(result, /真实桌面控制授权/)
  }
})
