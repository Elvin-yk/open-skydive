import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createSetup } from './setup.mjs'
import { SpeechPool } from './speech-pool.mjs'
import electron from 'electron'
import { viewport } from '../src/viewport.mjs'
import { Session, defaults } from '../src/session.mjs'
import { snapshot } from './capture.mjs'
import { Control } from './control.mjs'
import { loadConfig, modelMenu, selectModel } from './config.mjs'
import { recognize, resolveLabel } from './ocr.mjs'
import { textPlan } from './text-model.mjs'
import { boundFrames, infer } from './vision.mjs'
import { Live } from './realtime.mjs'
import { modelFiles } from './speech.mjs'

const { app, BrowserWindow, Menu, desktopCapturer, globalShortcut, ipcMain, screen, systemPreferences } =
  electron
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const base = loadConfig(join(root, '.env'))
let config = base,
  setup,
  installing = false
const index = join(root, 'ui/index.html')
const winURL = pathToFileURL(index).href
const prefs = (file) => ({
  preload: join(root, 'desktop', file),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  backgroundThrottling: false,
  spellcheck: false,
})
let selecting = null
let win,
  overlay,
  control,
  live,
  geometry,
  shortcut = ''
const speech = new SpeechPool()
let mic = false,
  frameBusy = false,
  callId = 0,
  voiceRun = 0
let frameHistory = { task: null, frames: [] }
const requests = new Map()
const send = (op, value) => {
  if (win && !win.isDestroyed()) win.webContents.send('event', op, value)
}
function restrict(w) {
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
}

function request(op, value, signal) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const id = ++callId
    const onAbort = () => finish(null, signal.reason)
    const timer = setTimeout(() => finish(null, Error('界面响应超时')), 12000)
    function finish(result, error) {
      clearTimeout(timer)
      requests.delete(id)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else if (result?.error) reject(Error(result.error))
      else resolve(result)
    }
    requests.set(id, finish)
    signal?.addEventListener('abort', onAbort, { once: true })
    send('request', { op, value, id })
  })
}

async function image(signal) {
  if (control) {
    control.assertDisplay()
    if (session.config.mode !== 'live') return snapshot(electron, control, win, session.config.region, signal)
    const frame = await request(
      'frame',
      {
        display: control.display.bounds,
        region: session.config.region,
        panel: win.getBounds(),
      },
      signal,
    )
    if (typeof frame !== 'string' || !frame.startsWith('data:image/jpeg;base64,') || frame.length > 4000000) {
      throw Error('屏幕帧无效，已取消操作')
    }
    return frame
  }
  const box = await request('bounds', null, signal)
  const native = await win.webContents.capturePage(box)
  if (native.isEmpty()) throw Error('练习画布还未准备好')
  const photo = native.getSize().width > 900 ? native.resize({ width: 900 }) : native
  return 'data:image/jpeg;base64,' + photo.toJPEG(76).toString('base64')
}

function timing(stage, start) {
  if (process.env.SKYDIVE_TIMINGS === '1')
    console.info('timing', stage, Math.round(performance.now() - start))
}

const host = {
  anchors: () => (control ? null : geometry),
  async locate(command, signal) {
    const labels = await recognize(await image(signal), signal, config.ocrLang)
    return resolveLabel(command, labels)
  },
  async plan(task, signal) {
    const started = performance.now()
    const provider = selectModel(config, task.config.modelSlot)
    if (task.config.mode === 'vision' && provider.textOnly) {
      const labels = control ? await recognize(await image(signal), signal, config.ocrLang) : null
      signal.throwIfAborted()
      const controls = control ? undefined : await request('controls', null, signal)
      timing(control ? 'screenAndOcr' : 'controls', started)
      const start = performance.now()
      const plan = await textPlan(provider, { ...task, controls }, labels, signal)
      timing('inference', start)
      return plan
    }
    const frame = await image(signal)
    timing('capture', started)
    signal.throwIfAborted()
    if (task.config.mode === 'live') {
      if (!live?.ready) throw Error('实时连接还未就绪')
      return live.next(task, frame, signal)
    }
    const inference = performance.now()
    let visualInput = frame
    if ((provider.visionApi === 'chat' || provider.api === 'chat') && (provider.maxFrames ?? 1) > 1) {
      if (frameHistory.task !== session.task) frameHistory = { task: session.task, frames: [] }
      frameHistory.frames = boundFrames([...frameHistory.frames, frame], provider.maxFrames)
      visualInput = frameHistory.frames
    }
    const actions = await infer(
      provider,
      { ...task, controls: control ? undefined : geometry },
      visualInput,
      signal,
    )
    timing('inference', inference)
    return actions
  },
  async perform(a, cfg, signal) {
    const started = performance.now()
    if (cfg.desktop) {
      if (!control) throw Error('桌面控制已退出')
      mark({ name: 'clearPreview' })
      await control.perform(a, cfg, signal)
      timing(a.name, started)
      return
    }
    await request('perform', { action: a, speed: cfg.speed }, signal)
    timing(a.name, started)
  },
  preview(a) {
    if (a.x != null)
      mark({
        name: 'mark',
        x: a.x,
        y: a.y,
        shape: 'circle',
        width: 42,
        height: 60,
        color: 'amber',
        label: '待确认',
        preview: true,
      })
  },
  cancel() {
    control?.release()
    mark({ name: 'clearPreview' })
    send('cancel')
  },
  exit: closeSession,
}

const session = new Session(host, (state) => {
  send('state', state)
  if (['done', 'error', 'idle'].includes(state.phase)) frameHistory = { task: null, frames: [] }
  if (state.phase === 'review' || (!['thinking', 'running'].includes(state.phase) && !live?.speaking))
    send('endCapture')
})

function mark(a) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send('mark', a)
}

function stopMic() {
  mic = false
  ++voiceRun
  live?.setMic(false)
  speech.stop()
  send('endMic')
  if (!session.controller) send('endCapture')
}

function dispose() {
  stopMic()
  frameHistory = { task: null, frames: [] }
  speech.close()
  live?.close()
  live = null
  session.forget()
  control?.close()
  control = null
  if (overlay && !overlay.isDestroyed()) overlay.destroy()
  overlay = null
  send('endCapture')
}

function closeSession() {
  if (control) {
    configure({ ...defaults }).catch((e) => send('error', e.message))
  } else {
    dispose()
    session.config = { ...defaults }
    send('configured', session.config)
    win.hide()
  }
}

function fault(reason) {
  stopMic()
  session.stop(reason)
  send('error', reason)
}

async function chooseRegion(language) {
  if (selecting) return
  stopMic()
  session.takeOver()
  const display = screen.getPrimaryDisplay()
  const picker = (selecting = new BrowserWindow({
    ...display.bounds,
    frame: false,
    transparent: true,
    hasShadow: false,
    show: false,
    resizable: false,
    skipTaskbar: true,
    enableLargerThanScreen: true,
    webPreferences: prefs('picker.cjs'),
  }))
  restrict(picker)
  picker.setAlwaysOnTop(true, 'screen-saver')
  const lang = language === 'zh' ? 'zh' : 'en'
  const result = Promise.withResolvers()
  function onSelect(event, region) {
    if (event.sender !== picker.webContents || event.senderFrame !== picker.webContents.mainFrame) return
    if (region && screen.getPrimaryDisplay().id === display.id) {
      try {
        viewport(display.bounds, region)
        result.resolve({
          ...region,
          displayId: display.id,
          scale: display.scaleFactor,
          screenWidth: display.bounds.width,
          screenHeight: display.bounds.height,
        })
      } catch {
        result.resolve(null)
      }
    }
    picker.destroy()
  }
  ipcMain.on('selection', onSelect)
  picker.once('closed', () => {
    ipcMain.off('selection', onSelect)
    selecting = null
    result.resolve(null)
    if (!win.isDestroyed()) win.show()
  })
  picker.webContents.on('render-process-gone', () => picker.destroy())
  try {
    await picker.loadFile(join(root, 'ui/select.html'), { query: { lang } })
    if (!picker.isDestroyed()) {
      win.hide()
      picker.show()
      picker.focus()
    }
    return await result.promise
  } finally {
    if (!picker.isDestroyed()) picker.destroy()
  }
}

function makePanel() {
  const { bounds, workArea } = screen.getPrimaryDisplay()
  const width = Math.min(510, workArea.width)
  win.setMinimumSize(300, 60)
  win.setResizable(false)
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  win.setBounds({
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + 14,
    width,
    height: 144,
  })
  overlay = new BrowserWindow({
    ...control.area,
    frame: false,
    transparent: true,
    focusable: false,
    hasShadow: false,
    skipTaskbar: true,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: prefs('overlay.cjs'),
  })
  restrict(overlay)
  overlay.setIgnoreMouseEvents(true, { forward: true })
  overlay.setAlwaysOnTop(true, 'pop-up-menu')
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  // Without an active X11 composite manager (_NET_WM_CM_S0), a transparent
  // BrowserWindow renders as an opaque black cover over the display.
  overlay.loadFile(join(root, 'ui/overlay.html')).then(() => {
    if (control?.driver?.composited !== false) overlay?.showInactive()
  })
}

function makeStudio() {
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(1120, area.width)
  const height = Math.min(820, area.height)
  win.setAlwaysOnTop(false)
  win.setVisibleOnAllWorkspaces(false)
  win.setResizable(true)
  win.setMinimumSize(Math.min(680, width), Math.min(620, height))
  win.setBounds({
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  })
}

function connectRealtime() {
  if (!config.realtimeKey) throw Error('请设置 OPENAI_API_KEY')
  const instance = new Live(config, {
    ready: () => send('liveReady', true),
    bargeIn: () => session.takeOver('正在听你的新指令'),
    voice: () => session.submit('Act on the most recent spoken request.', { voice: true }),
    error: (message) => {
      if (instance !== live) return
      live = null
      send('liveReady', false)
      fault(message)
    },
  })
  live = instance
}

async function configure(options, notify = true) {
  if (!['local', 'vision', 'live'].includes(options.mode)) throw Error('未知的后端')
  const modelSlot = options.mode === 'vision' ? (options.modelSlot ?? 'primary') : 'primary'
  if (options.mode === 'vision' && !selectModel(config, modelSlot).token)
    throw Error('所选模型未配置，请检查设置')
  if (options.mode === 'live' && !config.realtimeKey) throw Error('实时模式需要 OpenAI 密钥')
  const region = options.desktop === true ? (options.region ?? null) : null
  if (region) {
    const d = screen.getPrimaryDisplay()
    if (
      d.id !== region.displayId ||
      d.scaleFactor !== region.scale ||
      d.bounds.width !== region.screenWidth ||
      d.bounds.height !== region.screenHeight
    )
      throw Error('请重新框选屏幕区域')
    viewport(d.bounds, region)
  }
  const wasDesktop = !!control
  dispose()
  const settings = {
    region,
    quick: options.quick !== false,
    localOcr:
      options.desktop === true &&
      ((options.mode === 'local' && options.localOcr === true) ||
        (options.mode === 'vision' && selectModel(config, modelSlot).textOnly)),
    mode: options.mode,
    modelSlot,
    desktop: options.desktop === true,
    speed: ['slow', 'normal', 'fast'].includes(options.speed) ? options.speed : 'normal',
    instructions: String(options.instructions ?? '').slice(0, 1200),
    guide: !!options.guide,
    fastClicks: options.fastClicks === true && options.desktop === true,
    autoApprove: config.autoApprove === true && options.desktop === true,
  }
  try {
    if (settings.desktop) {
      control = new Control(electron, win, {
        region,
        overlay: mark,
        locate: host.locate,
        escape: () => {
          if (!selecting) session.escape()
        },
        user: ({ changedFocus }) => {
          if (session.state.phase !== 'review' || changedFocus) session.takeOver()
        },
        fault: (reason) => {
          closeSession()
          send('error', reason)
        },
      })
      makePanel()
    } else if (wasDesktop) makeStudio()
    if (settings.mode === 'live') connectRealtime()
    session.config = settings
  } catch (e) {
    dispose()
    makeStudio()
    session.config = { ...defaults }
    send('configured', session.config)
    throw e
  }
  if (notify) send('configured', settings)
  session.update('idle', '')
}

async function startMic() {
  const run = ++voiceRun
  if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) {
    throw Error('麦克风权限未开启')
  }
  if (run !== voiceRun) return
  if (session.config.mode === 'live') {
    if (!live?.ready) throw Error('实时连接未就绪')
    live.setMic(true)
  } else {
    if (!modelFiles(config.voicePath)) throw Error('运行 npm run voice:install 安装中英语音包')
    const started = performance.now()
    speech.start({
      path: config.voicePath,
      speed: session.config.speed,
      onError() {
        if (run === voiceRun) fault('语音模型启动失败，请检查模型文件')
      },
      onReady() {
        if (run !== voiceRun || !mic) return
        timing('speechReady', started)
        send('voiceReady')
      },
      onText(text, final) {
        if (run !== voiceRun || !mic) return
        if (!final) session.takeOver('检测到新语音')
        send('transcript', { text, final })
        if (final) session.submit(text, { voice: true })
      },
    })
  }
  if (run !== voiceRun) return
  mic = true
  return live ? 24000 : 16000
}

function needsFrame() {
  return (
    session.config.mode === 'live' &&
    !!live?.ready &&
    session.state.phase !== 'review' &&
    (!!session.controller || (mic && live.speaking))
  )
}
function permissionHandlers() {
  const profile = win.webContents.session
  profile.setPermissionCheckHandler(
    (wc, permission) =>
      wc === win.webContents &&
      ((permission === 'media' && mic) || (permission === 'display-capture' && !!control)),
  )
  profile.setPermissionRequestHandler((wc, permission, callback, details) => {
    const audio = permission === 'media' && mic && details.mediaTypes?.every((t) => t === 'audio')
    const video =
      permission === 'display-capture' &&
      control &&
      needsFrame() &&
      details.mediaTypes?.every((t) => t === 'video')
    callback(wc === win.webContents && !!(audio || video))
  })
  profile.setDisplayMediaRequestHandler(async (req, cb) => {
    const active = control
    if (!active || req.frame !== win.webContents.mainFrame || !needsFrame()) return cb({})
    try {
      const list = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      })
      const source =
        list.find((s) => s.display_id === String(active.display.id)) ||
        (list.length === 1 && screen.getAllDisplays().length === 1 ? list[0] : null)
      cb(source && active === control && needsFrame() ? { video: source } : {})
    } catch {
      cb({})
    }
  })
}

function capabilities() {
  return {
    connection: setup.status(),
    canInstallVoice: !config.voicePath,
    mode: session.config.mode,
    settings: session.config,
    ...modelMenu(config),
    live: !!config.realtimeKey,
    voice: !!modelFiles(config.voicePath),
    hotkey: shortcut,
    platform: process.platform,
  }
}

function register() {
  const valid = (e) =>
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    e.senderFrame.url === winURL
  ipcMain.on('reply', (e, id, value) => {
    if (valid(e)) requests.get(id)?.(value)
  })
  ipcMain.on('pcm', (e, chunk) => {
    if (!valid(e) || !mic || !(chunk instanceof Float32Array) || chunk.length > 2400) return
    if (live) live.audio(chunk)
    else speech.push(chunk)
  })
  ipcMain.handle('control', async (e, op, data) => {
    if (!valid(e)) return
    try {
      switch (op) {
        case 'boot':
          return capabilities()
        case 'saveConnection':
        case 'unlockConnection':
        case 'clearConnection':
          if (control || selecting) throw Error('请先退出桌面控制')
          if (op === 'saveConnection') setup.save(data)
          else if (op === 'unlockConnection') setup.unlock()
          else setup.clear()
          config = setup.config
          await configure({ ...defaults }, false)
          return capabilities()
        case 'installVoice':
          if (control || selecting || installing || config.voicePath) throw Error('请检查语音包路径')
          if (!modelFiles()) {
            installing = true
            try {
              await promisify(execFile)(process.execPath, [join(root, 'tools', 'voice-install.mjs')], {
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
                windowsHide: true,
                timeout: 900000,
                maxBuffer: 4 * 1024 * 1024,
              })
              if (!modelFiles()) throw Error()
            } catch {
              throw Error('下载失败，请检查网络、curl 和 tar 后重试')
            } finally {
              installing = false
            }
          }
          return capabilities()
        case 'panelBounds':
          return control && needsFrame() ? win.getBounds() : null
        case 'selectRegion':
          return await chooseRegion(data)
        case 'layout':
          if (control && Number.isFinite(data)) {
            const area = screen.getPrimaryDisplay().workArea
            const bounds = win.getBounds()
            const height = Math.min(area.height, Math.max(82, Math.ceil(data)))
            if (height !== bounds.height)
              win.setBounds({
                ...bounds,
                height,
                y: Math.min(bounds.y, area.y + area.height - height),
              })
          }
          break
        case 'anchors':
          geometry = data
          break
        case 'configure':
          await configure(data)
          break
        case 'submit':
          if (typeof data === 'string') session.submit(data)
          break
        case 'erase':
          mark({ name: 'clear' })
          break
        case 'stop':
          session.stop()
          mark({ name: 'clear' })
          break
        case 'exit':
          closeSession()
          break
        case 'mic':
          if (data === true) return await startMic()
          stopMic()
          break
        case 'review':
          session.review(data.id, data.accept === true)
          break
        case 'pause':
          session.takeOver()
          break
        case 'resume':
          session.resume()
          break
        case 'fault':
          fault(String(data).slice(0, 180))
          break
        case 'reset':
          session.forget()
          if (live) {
            stopMic()
            live.close()
            connectRealtime()
          }
          break
        case 'quit':
          app.quit()
          break
        case 'minimize':
          if (!control) win.minimize()
          break
        case 'maximize':
          if (!control) win.isMaximized() ? win.unmaximize() : win.maximize()
          break
      }
    } catch (e) {
      return { error: e.message }
    }
  })
}

// Only capture during active speech or an active task. Drop late frames on pause or review.
const frames = setInterval(async () => {
  const receiver = live
  if (frameBusy || !needsFrame()) return
  frameBusy = true
  try {
    const frame = await image()
    if (live === receiver && needsFrame()) receiver.frame(frame)
  } catch {
    if (live === receiver && needsFrame()) fault('实时画面不可用')
  } finally {
    frameBusy = false
  }
}, 850)

app.whenReady().then(async () => {
  setup = createSetup({
    safeStorage: electron.safeStorage,
    directory: app.getPath('userData'),
    base,
  })
  config = setup.config
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
      : null,
  )
  win = new BrowserWindow({
    icon: join(root, 'assets/icon.png'),
    width: 1120,
    height: 820,
    frame: false,
    transparent: true,
    show: false,
    hasShadow: false,
    webPreferences: prefs('preload.cjs'),
  })
  restrict(win)
  makeStudio()
  permissionHandlers()
  register()
  for (const key of ['Control+Space', 'Control+Shift+Space']) {
    if (
      globalShortcut.register(key, () => {
        if (win.isVisible()) {
          closeSession()
          win.hide()
        } else {
          win.show()
          win.focus()
        }
      })
    ) {
      shortcut = key
      break
    }
  }
  win.webContents.on('before-input-event', (event, input) => {
    if (!control && input.type === 'keyDown' && input.key === 'Escape' && !input.isAutoRepeat) {
      event.preventDefault()
      session.escape()
    }
    if (input.type === 'keyDown' && (input.meta || input.control) && input.key.toLowerCase() === 'q')
      app.quit()
  })
  win.webContents.on('render-process-gone', () => app.quit())
  win.on('close', () => {
    selecting?.destroy()
    dispose()
  })
  app.on('activate', () => win.show())
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => {
      selecting?.destroy()
      if (control) closeSession()
    })
  }
  electron.powerMonitor.on('suspend', () => {
    if (control) closeSession()
    else {
      session.stop()
      stopMic()
    }
  })
  await win.loadFile(index)
  win.show()
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', () => {
  clearInterval(frames)
  globalShortcut.unregisterAll()
})
