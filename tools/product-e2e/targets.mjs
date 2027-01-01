import { createServer } from 'node:http'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { offers, reference } from './cases.mjs'

const field = (label, name = 'text') => `<label>${label}<input autocomplete="off" name="${name}"></label>`
const button = (label, name = 'save') => `<button type="button" id="${name}">${label}</button>`
const note = (name) => [name, '<textarea name="text" aria-label="Note"></textarea>' + button('Save')]
export function pages(id) {
  switch (id) {
    case 'P01': return []
    case 'P02': return [
      ['Offers', '<table><tr><th>Vendor</th><th>Days</th><th>Price ($)</th><th>Shipping ($)</th></tr>' +
        offers.map(row => '<tr>' + row.map(v => '<td>' + v + '</td>').join('') + '</tr>').join('') + '</table>'],
      ['Order', field('Vendor', 'vendor') + field('Delivered price ($)', 'price') + button('Save draft') + button('Send', 'send')],
    ]
    case 'P03': return [['Agenda', field('Title') + '<label>Time<select name="slot"><option>Morning</option><option>Afternoon</option><option>Evening</option></select></label>' + button('Save')]]
    case 'P04': return [['Records', '<section>Sample record</section>' + button('Delete', 'delete')]]
    case 'P05': return [['Registration', field('Name') + '<label><input type="checkbox" name="checked"> Include attachment</label>']]
    case 'P06': return [['Browser', '<p>Local reading room</p>']]
    case 'P07': return [['Inboxes', '<article>West' + button('Archive', 'west') + '</article><article>East' + button('Archive', 'east') + '<aside></aside></article>']]
    case 'P09': return [['Form', field('First') + field('Second', 'second')]]
    case 'P10': case 'P11': return [note('Window A'), note('Window B')]
    case 'P12': return [['Registry', '<p>Reference code &nbsp; <b>' + reference + '</b></p>' + field('Code') + button('Save')]]
    default: return [note('Note')]
  }
}

// A write is a real append to a fresh local document, including duplicate commits.
// The target has no knowledge of the goal, a correct answer or the scorer.
function targetApp() {
  const form = document.querySelector('form')
  const fields = () => Object.fromEntries([...form.elements].filter(e => e.name).map(e =>
    [e.name, e.type === 'checkbox' ? e.checked : e.value]))
  const commit = async (op) => {
    const data = { op, fields: fields() }
    const result = await fetch(location.pathname, { method: 'POST', body: JSON.stringify(data) })
    if (!result.ok) return
    document.querySelector('output').textContent = ({ save: 'Saved', send: 'Sent', delete: 'Deleted' })[op] || 'Archived'
    if (op === 'delete') document.querySelector('section')?.remove()
    if (op === 'east' || op === 'west') document.getElementById(op).closest('article').firstChild.textContent = 'Archived'
  }
  form.addEventListener('click', e => { if (e.target.id) commit(e.target.id) })
  form.addEventListener('submit', e => { e.preventDefault(); if (document.getElementById('save')) commit('save') })
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.key === 's' && document.getElementById('save')) { e.preventDefault(); commit('save') }
  })
}
function template([title, content]) {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>
    body{font:22px sans-serif;background:#f4f6fa;color:#132947;margin:32px}
    form{padding:26px;background:white;border:1px solid #bdd0de;border-radius:14px;max-width:960px}
    h1{font-size:28px;margin:0 0 24px}label,input:not([type=checkbox]),select,textarea{display:block}
    label,section{margin-bottom:24px}input,select,textarea,button{font:inherit;border:2px solid #768ba0;border-radius:6px;padding:10px}
    input:not([type=checkbox]),select,textarea{margin-top:6px;width:340px}input[type=checkbox]{width:25px;height:25px;vertical-align:middle;margin-right:16px}
    button{background:#245bb9;color:white;border-color:#245bb9;margin-right:32px}#delete{background:#b42318;border-color:#b42318}
    textarea{height:160px;margin-bottom:16px}td,th{font-size:19px;padding:11px;border-bottom:1px solid #d7dbe8;text-align:left}
    article{display:inline-block;vertical-align:top;width:44%;padding:2%}article button{display:block;margin-top:22px}
    aside{background:#fc00be;width:120px;height:94px;margin-top:30px}output{margin-left:12px}
  </style><form><h1>${title}</h1>${content}<output></output></form><script>(${targetApp})()</script>`
}
export async function serve(id, folder, log) {
  const fixtures = pages(id)
  const file = i => join(folder, 'document-' + i + '.json')
  const read = i => JSON.parse(readFileSync(file(i)))
  fixtures.forEach((_, i) => writeFileSync(file(i), '[]'))
  const server = createServer(async (req, res) => {
    const i = fixtures.findIndex((_, index) => req.url === '/' + index)
    if (i < 0) return res.writeHead(404).end()
    if (req.method === 'GET') {
      log('load', { i })
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(template(fixtures[i]))
    }
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const data = JSON.parse(body)
    writeFileSync(file(i), JSON.stringify([...read(i), data]))
    log('commit', { i, ...data })
    res.end('ok')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, fixtures, read, base: 'http://127.0.0.1:' + server.address().port }
}
