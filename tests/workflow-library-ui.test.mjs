import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { start } from '../tools/demo.mjs'

const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(path => path && existsSync(path))

test('find, select and export a subset without changing saved workflows', {
  skip: !executablePath && 'No local Chromium binary found',
}, async t => {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  t.after(() => server.close())
  await once(server, 'listening')
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('http://127.0.0.1:' + server.address().port + '/ui/index.html?lang=pt-BR')
  await page.waitForSelector('body[data-ready=yes]')
  const key = 'skydive_workflows_v1'
  const workflows = ['Relatório 10', 'Relatório 2', 'Outro'].map((name, i) => ({
    id: 'w' + i, name, scope: i === 0 ? 'desktop' : 'canvas',
    steps: [{ name: 'type', text: 'Example' }],
  }))
  const write = data => page.evaluate(([key, workflows]) =>
    localStorage.setItem(key, JSON.stringify({ version: 1, workflows })), [key, data])
  const open = () => page.locator('#workflowsBtn').click()
  const close = () => page.locator('#closeWorkflows').click()
  const library = page.locator('.wfLibrary')
  const search = library.locator('input[type=search]')
  const cards = page.locator('#wfList .wfCard')
  const action = name => library.locator('[data-library-action=' + name + ']')
  await write(workflows.slice(0, 1))
  await open()
  await cards.first().waitFor()
  assert.equal(await library.count(), 0)
  await close()
  await write(workflows)
  await open()
  await library.locator('summary').press('Enter')
  await search.waitFor()
  assert.match(await library.innerText(), /Exportar seleção/)
  assert.ok(await action('export').isDisabled())
  await library.locator('[name=order]').selectOption('name')
  assert.deepEqual(await cards.locator('strong').allTextContents(), ['Outro', 'Relatório 2', 'Relatório 10'])
  await search.fill('relatorio')
  await library.locator('[name=filter]').selectOption('canvas')
  assert.equal(await cards.count(), 1)
  await action('visible').click()
  await search.fill('missing')
  assert.equal(await cards.count(), 0)
  assert.match(await library.innerText(), /Fora do filtro 1/)
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  assert.equal(await cards.count(), 2)
  await cards.first().locator('input').press('Space')
  await action('export').click()
  const json = JSON.parse(await page.locator('#wfJsonArea').inputValue())
  assert.deepEqual(json.workflows.map(w => w.id), ['w1', 'w2'])
  assert.deepEqual(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).workflows, key), workflows)
  await page.locator('#wfJsonClose').click()
  await action('clear').click()
  assert.ok(await action('export').isDisabled())
  await action('visible').click()
  // The browser store may change from another tab without refreshing this panel.
  const changed = structuredClone(workflows)
  changed[1].steps[0].text = 'Changed after selection'
  await write(changed)
  await action('export').click()
  assert.ok(await page.locator('#wfJsonView').isHidden())
  assert.match(await page.locator('#wfError').innerText(), /A biblioteca mudou/)
  assert.ok(await action('export').isDisabled())
  await close()
  await open()
  await library.locator('summary').click()
  assert.equal(await search.inputValue(), '')
  assert.equal(await cards.count(), 3)
  await close()

  // Exercise the selected export through the same size-limited view as Export all.
  const large = Array.from({ length: 18 }, (_, i) => ({
    id: 'large-' + i, name: 'Large ' + i,
    steps: Array.from({ length: 36 }, () => ({ name: 'type', text: 'Example '.repeat(60) })),
  }))
  await write([...large, workflows[0]])
  await open()
  await library.locator('summary').click()
  await search.fill('large')
  await action('visible').click()
  await action('export').click()
  const parts = page.locator('#wfExportParts')
  await parts.waitFor()
  const exported = []
  const next = parts.getByRole('button', { name: 'Próxima' })
  do {
    const raw = await page.locator('#wfJsonArea').inputValue()
    assert.ok(Buffer.byteLength(raw) <= 256 * 1024)
    exported.push(...JSON.parse(raw).workflows.map(w => w.id))
    if (await next.isDisabled()) break
    await next.click()
  } while (exported.length < large.length)
  assert.deepEqual(exported, large.map(w => w.id))
  await page.locator('#wfJsonClose').click()
  if (!(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
    await page.locator('#wfHeaderMore > summary').click()
  }
  await page.locator('#wfImportToggle').click()
  assert.ok(await parts.isHidden())
  assert.equal(await page.locator('#wfJsonArea').inputValue(), '')
  assert.deepEqual(errors, [])
})

test('all supported languages fit a compact panel and closing clears the selection', {
  skip: !executablePath && 'No local Chromium binary found',
}, async t => {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  t.after(() => server.close())
  await once(server, 'listening')
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } })
  page.setDefaultTimeout(5000)
  const labels = { 'pt-BR': 'Exportar seleção', 'es-419': 'Exportar selección', 'zh-CN': '导出所选', 'en-US': 'Export selected' }
  for (const [language, label] of Object.entries(labels)) {
    await page.goto('http://127.0.0.1:' + server.address().port + '/ui/index.html?lang=' + language)
    await page.waitForSelector('body[data-ready=yes]')
    await page.evaluate(() => {
      const workflows = ['a', 'b'].map(id => ({
        id, name: id.repeat(72), steps: [{ name: 'type', text: 'Example' }],
      }))
      localStorage.setItem('skydive_workflows_v1', JSON.stringify({ version: 1, workflows }))
    })
    await page.locator('#workflowsBtn').click()
    const toggle = page.locator('.wfLibrary summary')
    await toggle.click()
    const button = page.locator('[data-library-action=export]')
    assert.equal(await button.innerText(), label + ' (0)')
    await page.locator('[data-library-action=visible]').click()
    assert.equal(await button.innerText(), label + ' (2)')
    assert.ok(await page.locator('#workflowsPanel').evaluate(el => el.scrollWidth <= el.clientWidth), language)
    await toggle.click()
    await toggle.click()
    assert.ok(await button.isDisabled())
    await page.locator('#closeWorkflows').click()
  }
})
