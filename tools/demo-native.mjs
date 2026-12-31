// Run only inside a private 1280 × 800 Xvfb desktop with xcompmgr.
// Requires Playwright Chromium, FFmpeg, Tesseract (eng), xdotool, Xvfb and a compositor.
// npx playwright-core install chromium
// xvfb-run -a -s "-screen 0 1280x800x24" sh -c 'xcompmgr -n & SKYDIVE_PRIVATE_XVFB=$DISPLAY node tools/demo-native.mjs'
// For the Chinese edition, set SKYDIVE_DEMO_LANG=zh.
// The document is local. Chromium's native Find, X11 keyboard events,
// the control bar, the review prompts and the annotation are real.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, chromium } from 'playwright-core'
import { openPractice } from './launch-practice.mjs'

if (!/^:\d+$/.test(process.env.DISPLAY) || process.env.SKYDIVE_PRIVATE_XVFB !== process.env.DISPLAY) {
  throw Error('Use a private Xvfb instance with SKYDIVE_PRIVATE_XVFB set to DISPLAY')
}
const x = (...args) => execFileSync('xdotool', args.map(String)).toString().trim()
assert.equal(x('getdisplaygeometry'), '1280 800')
const root = fileURLToPath(new URL('../', import.meta.url))
const zh = process.env.SKYDIVE_DEMO_LANG === 'zh'
const stem = zh ? 'chromium-search-zh' : 'chromium-search'
const locale = zh ? 'zh_CN.UTF-8' : 'en_US.UTF-8'
const output = resolve(process.argv[2] || 'out/native')
await mkdir(output, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'skydive-native-'))
const flags = [
  '--disable-gpu',
  '--disable-dev-shm-usage',
  zh ? '--lang=zh-CN' : '--lang=en-US',
  '--disable-background-networking',
]
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
const idle = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const log = []
let app, browser, capture, started
const event = (value) => {
  const row = { ms: Math.round(performance.now() - started), value }
  log.push(row)
  console.log(row)
}

const guide = `<!doctype html><meta charset="utf-8"><title>Field Guide</title>
<style>body{margin:0;font:16px/1.6 system-ui,sans-serif}section{min-height:920px;padding:48px}</style>
<section id="sea"><h1>${zh ? '海岸线' : 'Sea Level'}</h1></section>
<section id="forest"><h1>${zh ? '松林径' : 'Pine Trails'}</h1></section>
<section id="dusk"><h1>${zh ? '日落山脊' : 'Sunset Ridge'}</h1><dl><dt>Golden Hour</dt><dd>17:40</dd></dl></section>`

async function stop() {
  if (!capture) return
  const end = once(capture, 'exit')
  capture.stdin.end('q')
  const [code] = await end
  capture = null
  assert.equal(code, 0)
}
try {
  app = await _electron.launch({
    executablePath: createRequire(import.meta.url)('electron'),
    args: [...flags, '--user-data-dir=' + profile, root],
    env: { ...process.env, LANG: locale, LC_ALL: locale },
  })
  const panel = await app.firstWindow()
  const $ = (id) => panel.locator('#' + id)
  await openPractice(panel)
  if ((await panel.locator('html').getAttribute('lang')) !== (zh ? 'zh-CN' : 'en')) {
    await $('language').click()
    await panel.waitForSelector(
      zh ? 'html[lang=zh-CN] body[data-ready=yes]' : 'html[lang=en] body[data-ready=yes]',
    )
    await openPractice(panel)
  }
  const bar = await app.evaluate(async ({ BrowserWindow }, chinese) => {
    const control = BrowserWindow.getAllWindows()[0]
    const wallpaper = new BrowserWindow({
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
      frame: false,
      focusable: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    const bg = `<meta charset=utf-8><style>
   body{margin:0;background:linear-gradient(118deg,#1b3048,#253e5d 50%,#111f36);font:18px Arial,sans-serif;color:#c4d5e7}
   header{display:flex;align-items:center;justify-content:space-between;padding:46px 44px}
   strong{display:block;color:white;font-size:27px;letter-spacing:-.7px;margin-bottom:9px}
   aside{text-align:right}
   </style><header><div><strong>Valen Skydive</strong>${chinese ? '本地指令 · 无需 API' : 'Local commands · No API'}</div>
   <aside><strong>Chromium</strong>${chinese ? '本地网页 · 脚本代为确认' : 'Local page · Scripted approvals'}</aside></header>`
    await wallpaper.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(bg))
    wallpaper.showInactive()
    globalThis.demoWallpaper = wallpaper
    return control.getNativeWindowHandle().readUInt32LE(0)
  }, zh)
  browser = await chromium.launch({
    executablePath: process.env.SKYDIVE_BROWSER || chromium.executablePath(),
    headless: false,
    chromiumSandbox: process.env.SKYDIVE_TEST_NO_SANDBOX !== '1',
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      ...flags,
      '--test-type',
      '--window-size=1216,594',
      '--window-position=32,172',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-sync',
      '--disable-features=Translate',
      '--no-first-run',
    ],
  })
  const book = await browser.newPage({ viewport: null })
  await book.route('**/*', (route) =>
    route.request().url() === 'http://localhost/field-guide'
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: guide })
      : route.abort(),
  )
  await book.goto('http://localhost/field-guide')
  await book.waitForSelector('#sea')
  const chrome = x('search', '--onlyvisible', '--name', 'Field Guide').split('\n')[0]
  x('windowmove', chrome, 32, 172)
  x('windowsize', chrome, 1216, 594)
  x('windowraise', chrome)
  assert.equal(await book.evaluate(() => scrollY), 0)
  const focus = () => {
    x('windowraise', bar)
    x('windowfocus', '--sync', bar)
  }
  focus()
  await $('config').click()
  await $('mode').selectOption('local')
  await $('localOcr').check()
  await $('closeSettings').click()
  await panel.evaluate(() => window.sky.call('configure', { desktop: true, mode: 'local', localOcr: true, speed: 'normal' }))
  await panel.waitForSelector('body.desktop')
  await idle(420)
  x('windowfocus', '--sync', chrome)
  x('mousemove', 1165, 645)
  await idle(230)
  focus()
  const verify = async (phase) => {
    await panel.waitForFunction(
      (p) => [p, 'error', 'paused'].includes(document.querySelector('#feedback').dataset.phase),
      phase,
      { timeout: 7000 },
    )
    assert.equal(await $('feedback').getAttribute('data-phase'), phase, await $('status').innerText())
  }
  const submit = async (text) => {
    focus()
    await $('prompt').fill(text)
    await idle(1350)
    await $('prompt').press('Enter')
    event(text)
  }
  const approve = async (pattern) => {
    await verify('review')
    x('windowraise', bar)
    const prompt = await $('status').innerText()
    assert.match(prompt, pattern)
    event(prompt)
    await idle(1050)
    await $('allow').click()
    await idle(115)
    x('windowraise', bar)
    await idle(185)
  }
  capture = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-framerate',
      '24',
      '-video_size',
      '1280x800',
      '-i',
      process.env.DISPLAY,
      '-an',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      '4',
      '-crf',
      '15',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      '-y',
      join(output, stem + '.mp4'),
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  )
  started = performance.now()
  await idle(270)
  await submit(zh ? '查找，然后输入“日落山脊”' : 'find then type "Sunset Ridge"')
  await approve(/primary\+f/)
  await approve(zh ? /日落山脊/ : /Sunset Ridge/)
  await verify('done')
  x('windowraise', bar)
  await book.waitForFunction(
    () => {
      const box = document.querySelector('#dusk').getBoundingClientRect()
      return box.top < innerHeight * 0.35 && scrollY > innerHeight
    },
    null,
    { timeout: 4000 },
  )
  event('Verified native Find reached Sunset Ridge')
  await idle(1400)
  await submit(zh ? '圈出“17:40”' : 'circle "17:40"')
  await verify('done')
  const last = await book.locator('dd').last().boundingBox()
  const metrics = await book.evaluate(() => ({
    x: screenX + (outerWidth - innerWidth) / 2,
    y: screenY + outerHeight - innerHeight,
  }))
  const ink = app.windows().find((w) => w.url().includes('overlay.html'))
  const ring = await ink.locator('ellipse,rect').first().boundingBox({ timeout: 2500 })
  assert.ok(Math.abs(ring.x + ring.width / 2 - (metrics.x + last.x + last.width / 2)) < last.width / 2)
  assert.ok(Math.abs(ring.y + ring.height / 2 - (metrics.y + last.y + last.height / 2)) < last.height)
  event('Verified annotation over 17:40')
  await idle(2100)
  await stop()
  await writeFile(join(output, stem + '.json'), JSON.stringify(log, null, 2) + '\n')
  // The inline preview has a smaller frame size and rate, but the same timing.
  execFileSync('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-threads',
    '3',
    '-i',
    join(output, stem + '.mp4'),
    '-filter_complex_threads',
    '2',
    '-filter_complex',
    '[0:v]fps=8,scale=1056:-2:flags=lanczos,split=2[a][b];[a]palettegen=stats_mode=full:max_colors=255[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle',
    '-loop',
    '0',
    '-y',
    join(output, stem + '.gif'),
  ])
} finally {
  await stop()
  await browser?.close()
  await app?.close()
  await rm(profile, { recursive: true, force: true })
}
