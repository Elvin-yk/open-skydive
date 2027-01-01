import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { configureDesktop, checkDesktopMark } from '../x11-desktop.mjs'

const run = (bin, ...args) => execFileSync(bin, args.map(String), { timeout: 6000, encoding: 'utf8' }).trim()
const x = (...args) => run('xdotool', ...args)
export async function screenshot(app, file) {
  const image = await app.evaluate(async ({ desktopCapturer, screen }) => {
    const [source] = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: screen.getPrimaryDisplay().size,
    })
    return source.thumbnail.toPNG().toString('base64')
  })
  await writeFile(file, Buffer.from(image, 'base64'))
}

// Only the command bar receives Playwright input. The application under test
// performs every edit, key and click on the target via its native input driver.
export async function desktop(app, browser, folder, evidence) {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  const panel = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().endsWith('/ui/index.html'))
      .getNativeWindowHandle()
      .readUInt32LE(),
  )
  const context = await browser.newContext({ viewport: null })
  await context.route('**/*', (route) => (route.request().url().startsWith('file:') ? route.continue() : route.abort()))
  const sandbox = await mkdtemp(join(tmpdir(), 'desk-'))
  const artifacts = []
  const processes = []
  const start = performance.now()
  const log = (event, value) => evidence.trace.push({ ms: Math.round(performance.now() - start), event, value })
  let tab, region
  const focus = async (id) => {
    x('windowactivate', '--sync', id)
    await delay(100)
  }
  const load = async (name = 'inbox') => {
    const view = await context.newPage()
    await view.goto(new URL(name === 'inbox' ? 'inbox.html' : '../fixtures/' + name + '.html', import.meta.url).href)
    view.setDefaultTimeout(3500)
    await view.bringToFront()
    await delay(150)
    await view.evaluate(() => {
      const events = (window.observed = [])
      window.clickEffects = []
      window.submittedFields = []
      const state = () =>
        JSON.stringify([
          location.href,
          localStorage,
          document.body.innerText,
          [...document.querySelectorAll('input,textarea,select,[aria-pressed]')].map((el) => [
            el.value,
            el.checked,
            el.getAttribute('aria-pressed'),
          ]),
        ])
      for (const op of ['click', 'submit', 'input', 'keydown']) {
        document.addEventListener(
          op,
          (e) => {
            if (!e.isTrusted) return
            const target = e.target.id || e.target.name || e.target.tagName
            events.push([op, target, e.key ?? e.target.value ?? ''])
            if (op === 'submit') window.submittedFields.push(Object.fromEntries(new FormData(e.target)))
            if (op === 'click') {
              const before = state()
              const effect = {
                target,
                interactive: !!e.target.closest(
                  'button,a,[role],select,[onclick],input[type]:not([type=text]):not([type=search])',
                ),
              }
              const start = events.length
              window.clickEffects.push(effect)
              setTimeout(() => {
                effect.changed = before !== state()
                effect.submits = events.slice(start).filter(([op]) => op === 'submit').length
              }, 0)
            }
          },
          true,
        )
      }
    })
    return view
  }
  const native = async (kind, initial) => {
    const sheet = kind === 'sheet'
    const name = sheet ? 'Budget.gnumeric' : 'Brief.txt'
    const path = join(sandbox, name)
    artifacts.push(name)
    if (sheet) {
      await writeFile(join(folder, 'seed.csv'), initial)
      run('ssconvert', join(folder, 'seed.csv'), path)
    } else await writeFile(path, initial)
    const proc = spawn(sheet ? 'gnumeric' : 'mousepad', sheet ? [path] : ['--disable-server', path], {
      stdio: 'ignore',
      env: { ...process.env, HOME: sandbox, XDG_CONFIG_HOME: sandbox, NO_AT_BRIDGE: '0' },
    })
    processes.push(proc)
    const windows = x(
      'search',
      '--sync',
      '--onlyvisible',
      '--pid',
      proc.pid,
      '--name',
      sheet ? 'Budget' : 'Brief',
    ).split('\n')
    const id = windows.at(-1)
    await delay(280)
    await focus(id)
    x('set_window', '--name', sheet ? 'Budget.gnumeric - Gnumeric' : 'Brief.txt - Mousepad', id)
    log('open', kind)
    await screenshot(app, join(folder, kind + '-before.png'))
    return {
      id,
      buffer: sheet
        ? null
        : () => JSON.parse(run('python3', fileURLToPath(new URL('./read-editor.py', import.meta.url)), proc.pid)),
      read: async () => {
        if (!sheet) return (await readFile(path, 'utf8')).replace(/\n$/, '')
        evidence.formulas = [
          ...gunzipSync(await readFile(path))
            .toString()
            .matchAll(/<gnm:Cell [^>]*>(=[^<]*)</g),
        ].map((m) => m[1])
        const csv = join(folder, 'saved.csv')
        run('ssconvert', '--recalc', '--export-type=Gnumeric_stf:stf_csv', path, csv)
        return (await readFile(csv, 'utf8')).trimEnd()
      },
    }
  }
  const wait = async (phase) => {
    await page.waitForFunction((p) => [p, 'error'].includes(document.getElementById('feedback').dataset.phase), phase)
    const result = await page.evaluate(() => ({
      phase: document.getElementById('feedback').dataset.phase,
      status: document.getElementById('status').textContent,
    }))
    log(result.phase, result.status)
    assert.equal(result.phase, phase, result.status)
    return result.status
  }
  const submit = async (command, phase = 'review') => {
    log('submit', command)
    x('windowraise', panel, 'windowfocus', '--sync', panel)
    await page.locator('#prompt').fill(command)
    await page.locator('#prompt').press('Enter')
    return wait(phase)
  }
  const act = async (id, phase = 'done') => {
    log('control', id)
    await page.locator('#' + id).click()
    return wait(phase)
  }
  const perform = async (...commands) => {
    for (const cmd of commands) {
      await submit(cmd)
      await act('allow')
    }
  }
  const point = async (selector, verb = 'click') => {
    const [left, top] = await tab.locator(selector).evaluate((el) => {
      const r = el.getBoundingClientRect()
      return [screenX + r.x + r.width / 2, screenY + outerHeight - innerHeight + r.y + r.height / 2]
    })
    const px = Math.round(((left - region.x) * 1000) / (region.width - 1))
    const py = Math.round(((top - region.y) * 1000) / (region.height - 1))
    return verb + ' ' + px + ',' + py
  }

  const copy = async () => {
    await perform('press primary+c')
    // The harness carries the copied value between apps. Release only this
    // test's clipboard before asking Skydive to type (rich formats block typing).
    const text = await app.evaluate(async ({ clipboard }) => {
      const plain = await clipboard.readText()
      await clipboard.clear()
      return plain
    })
    log('handoff', 'Read selection and clear disposable clipboard')
    assert.ok(text.trim(), 'Empty source selection')
    evidence.copied = text.trim()
    return text.trim()
  }
  const configure = async ({ ocr = false, guide = false, scoped = false } = {}) => {
    const crop =
      scoped === 'page'
        ? await tab.evaluate(() => ({
            x: screenX,
            y: screenY + outerHeight - innerHeight,
            width: innerWidth,
            height: innerHeight,
          }))
        : scoped
          ? await tab.locator('form').evaluate((el) => {
              const r = el.getBoundingClientRect()
              return {
                x: Math.round(screenX + r.left),
                y: Math.round(screenY + outerHeight - innerHeight + r.top),
                width: Math.round(r.width),
                height: Math.round(r.height),
              }
            })
          : undefined
    await configureDesktop(app, page, { ocr, guide, crop })
    region = crop ?? { x: 0, y: 0, width: 1440, height: 900 }
    await delay(230)
  }
  const observe = async () =>
    tab.evaluate(() => ({
      events: window.observed,
      effects: window.clickEffects,
      submissions: window.submittedFields,
      maxScroll: document.scrollingElement.scrollHeight - innerHeight,
      fields: Object.fromEntries(
        [...document.querySelectorAll('input,textarea')].map((el) => [el.id || el.name, el.value]),
      ),
      contacts: [...document.querySelectorAll('#list > div')].map((el) => el.textContent),
      storage: Object.fromEntries(Object.entries(localStorage).map(([k, v]) => [k, v === 'yes' ? v : JSON.parse(v)])),
      active: document.visibilityState,
      scroll: scrollY,
    }))
  return {
    get tab() {
      return tab
    },
    load,
    native,
    copy,
    observe,
    focus,
    log,
    async frame(index) {
      const jpeg = await app.evaluate(async ({ desktopCapturer, screen }, rect) => {
        const [source] = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: screen.getPrimaryDisplay().size,
        })
        return source.thumbnail.crop(rect).toJPEG(88).toString('base64')
      }, region)
      await writeFile(join(folder, index + '.jpg'), Buffer.from(jpeg, 'base64'))
      return 'data:image/jpeg;base64,' + jpeg
    },
    async target({ x, y }) {
      const px = region.x + Math.round((x * (region.width - 1)) / 1000)
      const py = region.y + Math.round((y * (region.height - 1)) / 1000)
      return tab.evaluate(
        ([x, y]) => {
          const el = document.elementFromPoint(x - screenX, y - screenY - outerHeight + innerHeight)
          return el?.id || el?.name || el?.tagName
        },
        [px, py],
      )
    },
    point,
    perform,
    submit,
    act,
    wait,
    browserTitle: () => x('search', '--onlyvisible', '--name', 'Workshop (mail|Agenda)', 'getwindowname', '%@'),
    capture: (name) => screenshot(app, join(folder, name + '.png')),
    async start(name) {
      await page.evaluate(() => window.sky.call('stop'))
      await app.evaluate(({ clipboard }) => clipboard.clear())
      x('mousemove', 1410, 870)
      tab = await load(name)
    },
    async ready(config) {
      await tab.evaluate(async () => {
        await document.fonts.ready
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      })
      await configure(config)
      await tab.bringToFront()
      await delay(180)
      evidence.initial = await observe()
      evidence.region = region
      evidence.layout = await tab.evaluate((rect) => {
        const result = {}
        for (const el of document.querySelectorAll('button,input,textarea')) {
          const r = el.getBoundingClientRect()
          const left = screenX + r.x,
            top = screenY + outerHeight - innerHeight + r.y
          const visible = el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
          const inside =
            left >= rect.x - 1 &&
            top >= rect.y - 1 &&
            left + r.width <= rect.x + rect.width + 1 &&
            top + r.height <= rect.y + rect.height + 1
          const outside =
            left + r.width <= rect.x ||
            top + r.height <= rect.y ||
            left >= rect.x + rect.width ||
            top >= rect.y + rect.height
          result[el.id || el.name || el.tagName] = { visible: visible && inside, outside, label: el.innerText }
        }
        return result
      }, region)
      await screenshot(app, join(folder, 'before.png'))
    },
    windowName: () => x('getwindowfocus', 'getwindowname'),
    async browserFocus() {
      await tab.bringToFront()
      await delay(160)
    },
    async checkMark(selector) {
      await checkDesktopMark(app, tab.locator(selector))
      evidence.visibleMark = selector
    },
    async interrupt(method) {
      log('interrupt', method)
      if (method === 'escape') x('keydown', 'Escape', 'sleep', '0.12', 'keyup', 'Escape')
      else x('mousemove', 1360, 820, 'mousedown', 1, 'sleep', '0.12', 'mouseup', 1)
      await wait(method === 'escape' ? 'idle' : 'paused')
    },
    async close() {
      await page.evaluate(() => window.sky.call('stop'))
      for (const name of artifacts) await copyFile(join(sandbox, name), join(folder, name))
      for (const child of processes) child.kill()
      await rm(sandbox, { recursive: true, force: true })
      await context.close()
    },
  }
}
