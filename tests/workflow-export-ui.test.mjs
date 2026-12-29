import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { start } from '../tools/demo.mjs'
import { exportWorkflowJson, importWorkflowJson } from '../src/workflows.mjs'

const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(path => path && existsSync(path))

async function openExporter(t, count) {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  t.after(() => server.close())
  await once(server, 'listening')
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.goto('http://127.0.0.1:' + server.address().port + '/ui/index.html?lang=pt-BR')
  await page.waitForSelector('body[data-ready=yes]')
  await page.evaluate(count => {
    const workflows = Array.from({ length: count }, (_, index) => ({
      id: 'wf-' + index,
      name: 'List ' + index,
      steps: Array.from({ length: 12 }, () => ({ name: 'type', text: 'Example phrase. '.repeat(26) })),
    }))
    localStorage.setItem('skydive_workflows_v1', JSON.stringify({ version: 1, workflows }))
  }, count)
  await page.locator('#workflowsBtn').click()
  if (!(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
    await page.locator('#wfHeaderMore > summary').click()
  }
  await page.locator('#wfExportAll').click()
  await page.locator('#wfJsonArea').waitFor()
  return page
}

const options = { skip: !executablePath && 'No local Chrome available' }

test('the first JSON shown for a large export fits the importer', options, async t => {
  const page = await openExporter(t, 54)
  const raw = await page.locator('#wfJsonArea').inputValue()
  assert.ok(importWorkflowJson(raw).length)
  const next = page.getByRole("button", { name: "Próxima", exact: true })
  await next.click()
  const last = await page.locator("#wfJsonArea").inputValue()
  assert.equal([raw, last].flatMap(importWorkflowJson).length, 54)
  await page.getByRole("button", { name: "Anterior", exact: true }).click()
  assert.equal(await page.locator("#wfJsonArea").inputValue(), raw)
  await page.locator("#wfJsonClose").click()
  assert.equal(await page.locator("#wfJsonArea").inputValue(), "")
})

test('when clipboard access is absent the panel selects JSON for manual copying', options, async t => {
  const page = await openExporter(t, 1)
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page.locator('#wfJsonCopy').click()
  assert.equal(await page.locator('#wfJsonArea').evaluate(el =>
    document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length), true)
})

test('Portuguese native desktop starts and resets export after workflow panel closes', options, async t => {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'pt-BR' })
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  const workflows = [{ id: 'sample', name: 'Exemplo', steps: [{ name: 'wait', ms: 350 }] }]
  await page.addInitScript(({ workflows, json }) => {
    window.sky = {
      listen() { return () => {} },
      async call(op) {
        if (op === 'boot') return {
          platform: 'linux', vision: true, model: 'Test',
          settings: { mode: 'vision', desktop: true, speed: 'fast' },
          displays: [{ id: '1', primary: true, bounds: { width: 1120, height: 820 } }],
          connection: { source: 'none', saved: false, locked: false },
        }
        if (op === 'workflowList') return workflows
        if (op === 'workflowExport') return json
        if (['listUpdateSources', 'appPolicyApps'].includes(op)) return []
        return {}
      },
    }
  }, { workflows, json: exportWorkflowJson(workflows) })
  await page.goto(origin + '/ui/index.html?lang=pt-BR')
  await page.waitForSelector('body[data-ready=yes]', { timeout: 8000 })
  assert.ok(await page.locator('body').evaluate(node => node.classList.contains('desktop')))
  const panel = page.locator('#workflowsPanel')
  const area = page.locator('#wfJsonArea')
  assert.ok(await panel.isHidden())
  if (!(await page.locator('#panelToolsMenu').evaluate(d => d.open))) {
    await page.locator('#panelToolsMenu > summary').click()
  }
  await page.locator('#panelWorkflows').click()
  if (!(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
    await page.locator('#wfHeaderMore > summary').click()
  }
  await page.locator('#wfExportAll').click()
  await area.waitFor({ state: 'visible' })
  assert.equal(importWorkflowJson(await area.inputValue())[0].id, 'sample')
  await page.locator('#closeWorkflows').click()
  assert.ok(await panel.isHidden())
  assert.equal(await area.inputValue(), '')
  assert.ok(await page.locator('#wfExportParts').isHidden())
})
