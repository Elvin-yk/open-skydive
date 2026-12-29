import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { start } from '../tools/demo.mjs'
import { validateWorkflow, exportWorkflowJson, importWorkflowJson } from '../src/workflows.mjs'

const executablePath = [
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
  '/usr/bin/google-chrome', '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(path => path && existsSync(path))

test('late native list and export responses cannot reopen or overwrite a newer workflow view', {
  skip: !executablePath && 'No local Chromium binary found',
}, async t => {
  const { chromium } = await import('playwright-core')
  const server = start(0)
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const browser = await chromium.launch({ executablePath })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1120, height: 820 } })
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    window.requests = []
    window.sky = {
      listen() { return () => {} },
      async call(op, data) {
        if (op === 'boot') return {
          platform: 'linux', vision: true, model: 'Test',
          settings: { mode: 'vision', desktop: true, speed: 'fast' },
          displays: [{ id: '1', primary: true, bounds: { width: 1120, height: 820 } }],
          connection: { source: 'none', saved: false, locked: false },
        }
        if (op === 'workflowRun') throw Error('Run declined')
        if (['workflowList', 'workflowExport'].includes(op))
          return new Promise(resolve => window.requests.push({ op, data, resolve }))
        if (['listUpdateSources', 'appPolicyApps'].includes(op)) return []
        return {}
      },
    }
  })
  const workflow = (id, name) => validateWorkflow({ id, name, steps: [{ name: 'wait', ms: 350 }] })
  const saved = [workflow('a', 'Primeiro'), workflow('b', 'Segundo')]
  const older = [workflow('old', 'Anterior')]
  const all = exportWorkflowJson(saved)
  const single = exportWorkflowJson(saved[0])
  const click = async selector => {
    if (selector === '#panelWorkflows' && !(await page.locator('#panelToolsMenu').evaluate(d => d.open))) {
      await page.locator('#panelToolsMenu > summary').click()
    }
    if (['#wfExportAll', '#wfImportToggle'].includes(selector) && !(await page.locator('#wfHeaderMore').evaluate(d => d.open))) {
      await page.locator('#wfHeaderMore > summary').click()
    }
    if (selector.includes('[data-wf-action=export]')) {
      const card = selector.replace(/\s*\[data-wf-action=export\]$/, '')
      const more = page.locator(`${card} .wfCardMore`)
      if ((await more.count()) && !(await more.evaluate(d => d.open))) {
        await more.locator('summary').click()
      }
    }
    return page.locator(selector).click()
  }
  const panel = page.locator('#workflowsPanel')
  const list = page.locator('#wfListView')
  const area = page.locator('#wfJsonArea')
  const names = () => page.locator('#wfList .wfCard strong').allTextContents()
  let index = 0
  async function receive(op, data) {
    const n = index++
    await page.waitForFunction(i => window.requests.length > i, n)
    const request = await page.evaluate(i => {
      const { op, data } = window.requests[i]
      return { op, data }
    }, n)
    assert.equal(request.op, op)
    assert.deepEqual(request.data, data)
    return value => page.evaluate(async ({ n, value }) => {
      window.requests[n].resolve(value)
      await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
    }, { n, value })
  }

  await page.goto(origin + '/ui/index.html?lang=pt-BR')
  await page.waitForSelector('body[data-ready=yes]')
  await click('#panelWorkflows')
  const oldList = await receive('workflowList', undefined)
  await click('#closeWorkflows')
  await click('#panelWorkflows')
  const freshList = await receive('workflowList', undefined)
  await freshList(saved)
  assert.deepEqual(await names(), ['Primeiro', 'Segundo'])
  // A rehearsal may inspect the already loaded definition, but must not run or save it.
  await page.evaluate(() => {
    window.rehearsalCalls = []
    const original = window.sky.call
    window.sky.call = (op, data) => {
      if (op.startsWith('workflow')) window.rehearsalCalls.push(op)
      return original(op, data)
    }
  })
  await click('#wfList [data-workflow-id=a] [data-wf-action=rehearse]')
  await page.locator('#wfRehearsal').waitFor()
  await page.locator('#wfRehearsal select').selectOption({ index: 1 })
  await page.keyboard.press('Escape')
  await page.locator('#wfRehearsal').waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => window.rehearsalCalls), [])
  await oldList(older)
  assert.deepEqual(await names(), ['Primeiro', 'Segundo'])

  await click('#wfList [data-workflow-id=a] [data-wf-action=export]')
  const oldSingle = await receive('workflowExport', ['a'])
  await click('#closeWorkflows')
  await oldSingle(single)
  assert.ok(await panel.isHidden())
  assert.equal(await area.inputValue(), '')

  await click('#panelWorkflows')
  const reopen = await receive('workflowList', undefined)
  await reopen(saved)
  await click('#wfExportAll')
  const oldAll = await receive('workflowExport', null)
  await click('#wfImportToggle')
  await area.fill('rascunho de importação')
  await oldAll(all)
  assert.equal(await area.inputValue(), 'rascunho de importação')
  assert.ok(!(await area.evaluate(node => node.readOnly)))
  await click('#wfJsonClose')

  await click('.wfLibrary summary')
  await click('[data-library-action=visible]')
  await click('[data-library-action=export]')
  const oldSelected = await receive('workflowExport', ['a', 'b'])
  await click('#wfImportToggle')
  await click('#wfJsonClose')
  await oldSelected(all)
  assert.ok(await list.isVisible())
  assert.equal(await area.inputValue(), '')

  await click('#wfExportAll')
  const superseded = await receive('workflowExport', null)
  await click('#wfList [data-workflow-id=a] [data-wf-action=export]')
  const latest = await receive('workflowExport', ['a'])
  await latest(single)
  assert.deepEqual(importWorkflowJson(await area.inputValue()).map(w => w.id), ['a'])
  await superseded(all)
  assert.deepEqual(importWorkflowJson(await area.inputValue()).map(w => w.id), ['a'])
  await click('#closeWorkflows')
  assert.equal(await area.inputValue(), '')
  await click('#panelWorkflows')
  const deferred = await receive('workflowList', undefined)
  await click('#wfImportToggle')
  await area.fill('pending import')
  await deferred([...saved, ...older])
  assert.equal(await area.inputValue(), 'pending import')
  await click('#wfJsonClose')
  assert.deepEqual(await names(), ['Primeiro', 'Segundo', 'Anterior'])

  await click('.wfLibrary summary')
  await page.locator('.wfLibrary input[type=search]').fill('Primeiro')
  await click('[data-library-action=visible]')
  assert.deepEqual(await names(), ['Primeiro'])
  await click('#wfList [data-workflow-id=a] [data-wf-action=run]')
  await page.locator('#wfError').waitFor()
  assert.deepEqual(await names(), ['Primeiro', 'Segundo', 'Anterior'])
  assert.equal(await page.locator('#wfList input:checked').count(), 0)
  await click('.wfLibrary summary')
  assert.ok(await page.locator('[data-library-action=export]').isDisabled())
  assert.deepEqual(errors, [])
})
