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

const workflow = (id, name, value) => ({ id, name, steps: [{ name: 'type', text: value }] })
const key = 'skydive_workflows_v1'

test('review workflow imports in practice without writing before confirmation', {
  skip: !executablePath && 'No local Chrome available',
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
  const read = () => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key)
  const write = data => page.evaluate(([k, value]) => localStorage.setItem(k, JSON.stringify(value)), [key, data])
  const submit = page.locator('#wfJsonImportSubmit')
  const area = page.locator('#wfJsonArea')
  const review = page.locator('#wfReview')
  const choices = review.locator('article select')
  const original = workflow('one', 'Original', 'Alpha')
  const replacement = workflow('one', 'Revised', 'Beta')
  const addition = workflow('two', 'New', 'Gamma')
  const clickImportToggle = async () => {
    if (!(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
      await page.locator('#wfHeaderMore > summary').click()
    }
    await page.locator('#wfImportToggle').click()
  }
  await write({ version: 1, workflows: [original] })
  await page.locator('#workflowsBtn').click()
  await clickImportToggle()
  await area.fill(JSON.stringify([replacement, addition]))
  await submit.press('Enter')
  await review.waitFor()
  assert.equal(await choices.count(), 2)
  assert.equal(await choices.first().inputValue(), 'skip')
  assert.equal(await choices.last().inputValue(), 'add')
  assert.equal(await submit.innerText(), 'Importar seleção')
  assert.deepEqual((await read()).workflows, [original])
  await review.locator('.wfCompare summary').click()
  assert.equal(await review.locator('.wfCompare li[data-kind=changed]').count(), 1)
  assert.doesNotMatch(await review.innerText(), /Alpha|Beta|Gamma/)
  await review.locator('.importTools select').selectOption('changed')
  assert.equal(await review.locator('article:visible').count(), 1)
  await review.getByText('Ignorar todos').click()
  assert.ok(await submit.isDisabled())
  await review.getByText('Restaurar seleção').click()
  await page.locator('#wfReviewBack').click()
  assert.equal(await area.inputValue(), JSON.stringify([replacement, addition]))
  await submit.click()
  await submit.click()
  await page.locator('#wfListView').waitFor()
  const saved = (await read()).workflows
  assert.deepEqual(saved.map(w => w.name), ['Original', 'New'])
  assert.equal(saved[0].steps[0].text, 'Alpha')
  assert.equal(await area.inputValue(), '')
  await clickImportToggle()
  await area.fill(JSON.stringify(replacement))
  await submit.click()
  await choices.first().selectOption('replace')
  saved[0].name = 'Changed elsewhere'
  await write({ version: 1, workflows: saved })
  await submit.click()
  await page.locator('#wfError').waitFor()
  assert.match(await page.locator('#wfError').innerText(), /biblioteca mudou/)
  assert.deepEqual((await read()).workflows, saved)
  await submit.click()
  await choices.first().selectOption('copy')
  await submit.click()
  await page.locator('#wfListView').waitFor()
  assert.deepEqual((await read()).workflows.map(w => w.name), ['Changed elsewhere', 'New', 'Revised (2)'])
  await clickImportToggle()
  await area.fill(JSON.stringify([addition, addition]))
  await submit.click()
  assert.ok(await page.locator('#wfError').isVisible())
  await area.fill(JSON.stringify(replacement))
  await submit.click()
  await review.waitFor()
  await page.locator('#closeWorkflows').click()
  assert.equal(await review.locator('article').count(), 0)
  assert.equal(await area.inputValue(), '')
  await page.evaluate(k => localStorage.setItem(k, ''), key)
  await page.locator('#workflowsBtn').click()
  await clickImportToggle()
  await area.fill(JSON.stringify(addition))
  await submit.click()
  await page.locator('#wfError').waitFor()
  assert.ok(await review.isHidden())
  assert.equal(await page.evaluate(k => localStorage.getItem(k), key), '')
  assert.deepEqual(errors, [])
})

test('Portuguese native desktop restores the workflow panel and clears an uncommitted import', {
  skip: !executablePath && 'No local Chrome available',
}, async t => {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  t.after(() => { server.closeAllConnections(); server.close() })
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 } })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  await page.addInitScript(() => {
    window.workflowCalls = []
    window.sky = {
      listen() { return () => {} },
      async call(op) {
        window.workflowCalls.push(op)
        if (op === 'boot') return {
          platform: 'linux', vision: true, model: 'Test',
          settings: { mode: 'vision', desktop: true, speed: 'fast' },
          displays: [{ id: '1', primary: true, bounds: { width: 1120, height: 820 } }],
          connection: { source: 'none', saved: false, locked: false },
        }
        if (['workflowList', 'listUpdateSources', 'appPolicyApps'].includes(op)) return []
        return {}
      },
    }
  })
  await page.goto(origin + '/ui/index.html?lang=pt-BR')
  await page.waitForSelector('body[data-ready=yes]')
  assert.ok(await page.locator('body').evaluate(node => node.classList.contains('desktop')))
  const panel = page.locator('#workflowsPanel')
  const area = page.locator('#wfJsonArea')
  const review = page.locator('#wfReview')
  const submit = page.locator('#wfJsonImportSubmit')
  const openPanelImport = async () => {
    if (!(await page.locator('#panelToolsMenu').evaluate(d => d.open))) {
      await page.locator('#panelToolsMenu > summary').click()
    }
    await page.locator('#panelWorkflows').click()
    if (!(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
      await page.locator('#wfHeaderMore > summary').click()
    }
    await page.locator('#wfImportToggle').click()
  }
  assert.ok(await panel.isHidden())
  await openPanelImport()
  assert.equal(await submit.textContent(), 'Revisar importação')
  await area.fill(JSON.stringify(workflow('native-one', 'Exemplo', 'Olá mundo')))
  await submit.click()
  await review.waitFor()
  assert.equal(await review.locator('article select').count(), 1)
  await page.locator('#closeWorkflows').click()
  assert.ok(await panel.isHidden())
  assert.equal(await area.inputValue(), '')
  assert.equal(await review.locator('article').count(), 0)
  assert.equal(await page.evaluate(() => window.workflowCalls.filter(op => op === 'workflowImport').length), 0)
  await openPanelImport()
  assert.ok(await area.isVisible())
  assert.equal(await area.inputValue(), '')
  assert.equal(await submit.textContent(), 'Revisar importação')
  assert.deepEqual(errors, [])
})
