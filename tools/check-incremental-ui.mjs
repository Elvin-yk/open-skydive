import assert from 'node:assert/strict'
import { SPEECH_PACKS } from '../desktop/speech-packs.mjs'

// Exercise the renderer through the same IPC events as Electron without
// touching a real microphone, screen capture, or external model endpoint.
export async function checkIncrementalUI(browser, origin, lang) {
  const page = await browser.newPage({ viewport: { width: 1040, height: 760 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  await page.route('**/ui/media.mjs', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
        export async function openMic(rate, options = {}) {
          if (options.onSamples) {
            options.onSamples([0, -0.25, 0.3])
            return true
          }
          options.onReady?.({ deviceId: 'default', label: 'Built-in Mic', muted: false })
          return true
        }
        export function endMic() {}
      `,
    }),
  )

  const speechPacks = Object.values(SPEECH_PACKS).map(({ id, languages }) => ({ id, languages }))
  await page.addInitScript(({ speechPacks }) => {
    let modelSaved = false
    let desktopActive = false
    let safety = { guide: false, askPolicy: 'smart' }
    let speechPack = 'zh-en'
    const installedPacks = { 'zh-en': true, qwen3: false, multilingual: false }
    let shortcuts = {
      platform: 'darwin',
      globalPttEnabled: true,
      values: { toggle: 'Control+Space', globalPtt: 'CommandOrControl+Shift+Space' },
      defaults: { toggle: 'Control+Space', globalPtt: 'CommandOrControl+Shift+Space' },
      registered: { toggle: 'Control+Space', globalPtt: 'CommandOrControl+Shift+Space' },
      conflicts: { toggle: false, globalPtt: false },
    }
    let workflows = []
    let lastDraft = null
    let openAtLogin = false
    window.calls = []

    const buildCaps = () => ({
      appVersion: '0.6.7',
      platform: 'darwin',
      macOnboarding: true,
      connection: { source: modelSaved ? 'saved' : 'default', hasSaved: modelSaved, canPersist: true },
      defaultVisionSlot: modelSaved ? 'primary' : null,
      model: modelSaved ? 'gpt-6.1-terra' : '',
      endpoint: modelSaved ? 'https://api.openai.com/v1/responses' : '',
      canInstallVoice: true,
      voice: installedPacks[speechPack],
      speechPack,
      speechLanguage: location.search.includes('lang=en') ? 'en' : 'zh',
      speechPacks: speechPacks.map((p) => ({ ...p, installed: installedPacks[p.id] })),
      shortcuts,
      globalPtt: { supported: true, degraded: false, reason: 'ready' },
      hotkey: shortcuts.registered.toggle,
      shortcutConflicts: shortcuts.conflicts,
      tray: { trayEnabled: true, openAtLogin, openAtLoginSupported: true, hidden: false },
      updater: { phase: 'idle', currentVersion: '0.6.7', latestVersion: '' },
      settings: {
        mode: desktopActive ? 'vision' : 'local',
        desktop: desktopActive,
        modelSlot: 'primary',
        ...safety,
      },
    })

    window.sky = {
      audio() {},
      reply() {},
      listen(cb) {
        window.receive = cb
        return () => {}
      },
      async call(op, data) {
        window.calls.push([op, data])
        switch (op) {
          case 'boot':
            return buildCaps()
          case 'permissions':
            return { platform: 'darwin', accessibility: 'granted', screen: 'granted', microphone: 'granted' }
          case 'macSurface':
            return true
          case 'testConnection':
            return 'vision'
          case 'saveConnection':
            modelSaved = true
            return buildCaps()
          case 'configure':
            desktopActive = Boolean(data?.desktop)
            safety = { guide: Boolean(data?.guide), askPolicy: data?.askPolicy || 'smart' }
            const cfg = { mode: desktopActive ? 'vision' : 'local', desktop: desktopActive, modelSlot: 'primary', ...safety }
            window.receive?.('configured', cfg)
            return cfg
          case 'setSpeechPrefs':
            if (data?.speechPack) speechPack = data.speechPack
            return { voice: installedPacks[speechPack], speechPack, speechPacks: buildCaps().speechPacks }
          case 'installVoice':
            window.receive?.('voiceProgress', { received: 50, total: 100 })
            installedPacks[speechPack] = true
            return { voice: true, speechPack, speechPacks: buildCaps().speechPacks }
          case 'testMic':
            return Boolean(data)
          case 'setShortcutRecording':
            return Boolean(data)
          case 'setShortcuts':
            if (data?.shortcuts) {
              shortcuts = {
                ...shortcuts,
                values: { ...shortcuts.values, ...data.shortcuts },
                registered: { ...shortcuts.registered, ...data.shortcuts },
              }
            }
            return { ok: true, status: shortcuts, shortcuts }
          case 'resetShortcuts':
            shortcuts = {
              ...shortcuts,
              values: { ...shortcuts.defaults },
              registered: { ...shortcuts.defaults },
            }
            return { ok: true, status: shortcuts, shortcuts }
          case 'setTrayPreferences':
            if (typeof data?.openAtLogin === 'boolean') openAtLogin = data.openAtLogin
            return buildCaps().tray
          case 'checkUpdate':
            return { phase: 'up-to-date', currentVersion: '0.6.7' }
          case 'capsuleMode':
            window.receive?.('capsuleState', { mode: data === 'capsule' ? 'capsule' : 'panel', popoverDirection: 'down' })
            return { mode: data }
          case 'layout':
            return true
          case 'mic':
            if (data === true) return 16000
            window.receive?.('endMic')
            return true
          case 'micState':
            return { ready: true, state: 'ready' }
          case 'submit':
            lastDraft = {
              workflow: {
                id: 'wf-1',
                version: 1,
                name: '整理今日纪要',
                scope: 'desktop',
                params: [],
                steps: [{ name: 'key', key: 'primary+s' }],
              },
            }
            window.receive?.('state', { phase: 'done', text: '已完成任务', canSaveWorkflow: true })
            return true
          case 'workflowList':
            return workflows.slice()
          case 'workflowLastDraft':
            return lastDraft
          case 'workflowSave': {
            const saved = { ...data, id: data.id || 'wf-1' }
            workflows = [saved, ...workflows.filter((w) => w.id !== saved.id)]
            window.receive?.('workflowsChanged', workflows.slice())
            return saved
          }
          case 'workflowRun':
            window.receive?.('state', { phase: 'done', text: '工作流执行完毕' })
            return { status: 'started' }
          case 'workflowDelete':
            workflows = workflows.filter((w) => w.id !== data)
            window.receive?.('workflowsChanged', workflows.slice())
            return { removed: true, workflows: workflows.slice() }
          case 'review':
            window.receive?.('state', { phase: 'done', text: data?.accept ? '已确认执行' : '已取消' })
            return true
          default:
            return null
        }
      },
    }
  }, { speechPacks })

  try {
    await page.goto(`${origin}/ui/index.html?lang=${lang}`)
    await page.waitForSelector('body[data-ready=yes]')
    const $ = (s) => page.locator(s)

    // 1. Onboarding: Step 2 unconfigured -> Step 3 disabled "开始使用" -> back to Step 2 -> save model -> Step 3 enabled
    assert(await $('#launch').isVisible())
    await $('#wizStepTab3').click()
    assert(await $('#wizFinishDesktop').isDisabled())
    assert(await $('#wizNeedModelBtn').isVisible())
    await $('#wizNeedModelBtn').click()
    assert(await $('#launchDesktop').isVisible())

    await $('#launchKey').fill('local-openai-key')
    await $('#launchSaveApiKey').click()
    await $('#wizardStep3').waitFor({ state: 'visible' })
    assert(await $('#wizFinishDesktop').isEnabled())

    // Step 3: record 2 shortcuts + switch speech pack + download + enter Spotlight bar
    await $('#wizRecordToggle').click()
    await page.keyboard.press('Alt+Space')
    assert.match(await $('#wizRecordToggle').innerText(), /⌥|Alt/)

    await $('#wizSpeechPack').selectOption('qwen3')
    assert(await $('#wizDownloadVoice').isVisible())
    await $('#wizDownloadVoice').click()
    assert(await $('#wizDownloadVoice').isHidden())

    await $('#wizFinishDesktop').click()
    await page.waitForSelector('body.desktop')
    assert(await $('#launch').isHidden())
    assert(await $('#panel').isVisible())

    // 2. Composer status separation: partial ASR transcript never mutates #prompt.value
    await $('#mic').click()
    await page.evaluate(() => {
      window.receive('voiceReady')
      window.receive('transcript', { text: '打开备忘录', final: false })
    })
    assert.equal(await $('#prompt').inputValue(), '')
    assert.equal(await $('#voiceTranscript').innerText(), '打开备忘录')
    await page.evaluate(() => window.receive('endMic'))

    // 3. Save a completed desktop task, then find, run, and delete it from the slash picker.
    await $('#prompt').fill('整理会议纪要')
    await $('#prompt').press('Enter')
    assert.equal(await $('#prompt').inputValue(), '')
    assert(await $('#feedback').isVisible())
    assert(await $('#saveWorkflowBtn').isVisible())
    assert(await $('#toggleDetailsBtn').isHidden())
    assert(await $('#dismiss').isVisible())
    await $('#saveWorkflowBtn').click()
    assert(await $('#wfSaveView').isVisible())
    await $('#wfName').fill('日报归档')
    await $('#wfSaveConfirm').click()
    await $('#wfPopover').waitFor({ state: 'hidden' })
    assert(await $('#saveWorkflowBtn').isHidden())

    await $('#prompt').fill('/日报')
    assert(await $('#wfPopover').isVisible())
    assert.equal(await $('.wfSlashName').first().innerText(), '日报归档')
    await $('.wfSlashRunBtn').first().click()
    assert.equal(await $('#prompt').inputValue(), '')

    await $('#prompt').fill('/')
    assert(await $('#wfPopover').isVisible())
    await $('.wfDeleteBtn').first().click()
    assert(await $('#wfSlashEmpty').isVisible())
    await $('#prompt').press('Escape')

    // 4. Review approval card via Cmd/Ctrl + Enter
    await page.evaluate(() =>
      window.receive('state', {
        id: 'rev-1',
        phase: 'review',
        kind: 'click',
        text: '请确认点击发送按钮',
        review: '点击「发送」',
      }),
    )
    assert(await $('#review').isVisible())
    assert(await $('#saveWorkflowBtn').isHidden())
    await $('#allow').click()
    assert(await $('#review').isHidden())

    // 5. Antigravity-style compact Local Permissions dropdown + 4-Item Single-Page Settings
    assert.equal(await $('#modePill').getAttribute('data-safety'), 'turbo')
    assert.equal(await $('#modePill').getAttribute('title'), null)
    await $('#modePill').click()
    assert(await $('#modePopover').isVisible())
    await $('#modePopover [data-mode-option="always"]').click()
    assert(await $('#modePopover').isHidden())
    assert.equal(await $('#modePill').getAttribute('data-safety'), 'always')
    await $('#modePill').click()
    await $('#modePopover [data-mode-option="guide"]').click()
    assert.equal(await $('#modePill').getAttribute('data-safety'), 'guide')
    await $('#modePill').click()
    await $('#modePopover [data-mode-option="turbo"]').click()
    assert.equal(await $('#modePill').getAttribute('data-safety'), 'turbo')

    await $('#config').click()
    assert(await $('#settings').isVisible())
    assert.equal(await $('#settingsModelName').innerText(), 'OpenAI · gpt-6.1-terra')
    assert(await $('#resetShortcuts').isVisible())
    await $('#resetShortcuts').click()
    assert(await $('#resetShortcuts').isHidden())

    await $('#openAtLogin').check()
    await $('#checkUpdate').click()
    assert(await $('#updateNote').isVisible())
    await $('#closeSettings').click()
    assert(await $('#settings').isHidden())

    assert.deepEqual(errors, [])
    console.log(`Incremental IPC UI (${lang}) OK`)
  } finally {
    await page.close()
  }
}
