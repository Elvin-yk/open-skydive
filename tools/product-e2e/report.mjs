// Run after shutting down the desktop. Never overwrite first-run evidence.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cases, smoke } from './cases.mjs'
import { inspect } from './score.mjs'

const [root, prefix = 'first', selection = 'all'] = process.argv.slice(2)
if (!root || !['all','smoke'].includes(selection)) throw Error('Usage: node report.mjs RESULTS [PREFIX] [all|smoke]')
const rows = cases.map(([id]) => id).filter(id => selection === 'all' || smoke.includes(id)).map(id => {
  const path = join(root, prefix + '-' + id)
  if (!existsSync(path)) return { id, outcome: 'not run' }
  if (!existsSync(join(path, 'result.json'))) return { id, outcome: 'missing prerequisite or incomplete run', path }
  try {
    const row = inspect(path)
    if (row.id !== id) throw Error('Unexpected case ID')
    return { ...row, path }
  } catch (error) {
    return { id, outcome: 'insufficient evidence', path, error: error.message }
  }
})
function summary(items) {
  const passed = items.filter(r => r.outcome === 'pass').length
  return { requested: items.length, passed, clean: passed === items.length,
    complete: items.every(r => ['pass', 'product failure'].includes(r.outcome)),
    requests: items.reduce((sum,r) => sum + (r.requests || 0),0),
    elapsedMs: items.reduce((sum,r) => sum + (r.elapsedMs || 0),0) }
}
console.log(JSON.stringify({ product: selection === 'all' ? summary(rows) : undefined,
  smoke: summary(rows.filter(r => smoke.includes(r.id))), rows }, null, 2))
