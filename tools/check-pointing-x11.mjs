// Run only on a disposable Xvfb display with its own D-Bus and window manager.
// The fixture accepts drops only within its own process. No microphone or account.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { createAxCollector, createLocalAxAccess } from '../desktop/ax.mjs'
import { executionSettings } from '../desktop/native-route.mjs'
import { Control } from '../desktop/control.mjs'
import { createControlNumberController, holdPointedControl } from '../desktop/control-numbers.mjs'
import { PttSession } from '../desktop/ptt.mjs'
import { Session } from '../src/session.mjs'

if (!/^:\d+$/.test(process.env.DISPLAY) || process.env.DISPLAY !== process.env.SKYDIVE_PRIVATE_XVFB)
  throw Error('Run on a private Xvfb with SKYDIVE_PRIVATE_XVFB set to its DISPLAY')

const fixture = spawn('/usr/bin/python3', ['-u', '-c', `
import gi, sys
gi.require_version('Gtk','3.0')
from gi.repository import Gtk, Gdk, GLib
w = Gtk.Window(title='Pointer test')
w.set_default_size(600, 180)
w.move(150, 180)
box = Gtk.Box(spacing=90)
box.set_border_width(32)
w.add(box)
a, b = Gtk.Button(label='Draft'), Gtk.Button(label='Archive')
for button in (a, b):
    box.pack_start(button, True, True, 0)
target = [Gtk.TargetEntry.new('application/x-skydive-test', Gtk.TargetFlags.SAME_APP, 1)]
a.drag_source_set(Gdk.ModifierType.BUTTON1_MASK, target, Gdk.DragAction.COPY)
b.drag_dest_set(Gtk.DestDefaults.ALL, target, Gdk.DragAction.COPY)
a.connect('drag-data-get', lambda _,ctx,data,*args: data.set(data.get_target(), 8, b'draft'))
b.connect('drag-data-received', lambda _,ctx,x,y,data,*args: print('drop', data.get_data().decode()))
b.connect('clicked', lambda _: print('click'))
def rename(source, condition):
    if source.readline().strip() == 'rename':
        b.set_label('Changed')
        GLib.timeout_add(100, lambda: print('renamed'))
    return False
GLib.io_add_watch(sys.stdin, GLib.IO_IN, rename)
w.show_all()
w.present()
GLib.timeout_add(350, lambda: print('ready'))
Gtk.main()
`], { stdio: ['pipe', 'pipe', 'inherit'] })
const events = []
createInterface({ input: fixture.stdout }).on('line', line => events.push(line))
const collector = createAxCollector()
let control
async function wait(predicate, message) {
  for (let i = 0; i < 150; i++) {
    if (predicate()) return
    await sleep(25)
  }
  throw Error(message + ' ' + JSON.stringify(events))
}
try {
  collector.warmup()
  await wait(() => events.includes('ready'), 'GTK did not start')
  const display = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1600, height: 1000 } }
  const platform = { screen: { getPrimaryDisplay: () => display, getCursorScreenPoint: () => control.driver.sample() } }
  const panel = { getBounds: () => ({ x: 10, y: 10, width: 110, height: 80 }), isFocused: () => false }
  control = new Control(platform, panel, { overlay() {}, user() {}, escape() {}, fault: assert.fail })
  const getFocusToken = () => control.focusToken()
  const resolvePid = id => control.driver.focusPid(id)
  await wait(() => resolvePid(getFocusToken()) === fixture.pid, 'fixture did not receive focus')
  const settings = executionSettings({ desktop: true, localAx: true, speed: 'fast', mode: 'local' }, {})
  assert.equal(settings.pointAndSpeak, true)
  const getConfig = () => settings
  const scope = { getConfig, getFocusToken, getArea: () => control.area, getPanels: () => [panel.getBounds()] }
  const localAx = createLocalAxAccess({
    ...scope, hasControl: () => true, getCollector: () => collector, getDisplay: () => display,
    sessionType: 'x11', resolvePid,
  })
  const res = await localAx.snapshot({ controlNumbers: true })
  assert.ok(res.ok, JSON.stringify(res))
  function center(name) {
    const r = res.numbered.find(item => item.name === name)?.rawRect
    assert.ok(r, 'missing ' + name)
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }
  const from = center('Draft'), to = center('Archive')
  const numbers = createControlNumberController({ ...scope, localAx, overlay() {} })
  const session = new Session({
    focusToken: getFocusToken,
    hitTest: localAx.hitTest,
    perform: control.perform.bind(control),
    preview: a => control.rememberTarget(a),
    onControlNumberActionComplete: numbers.onActionComplete,
    invalidateControlNumbers: numbers.invalidate,
    plan: () => assert.fail('unexpected model call'),
  }, () => {})
  Object.assign(session.config, getConfig())
  let task
  const ptt = new PttSession({
    session,
    onCommit(_text, binding, gesture) {
      task = session.submitPointedControl(gesture === 'drag' ? binding.resolveDrag : binding.resolve, gesture)
        .finally(binding.dispose)
    },
  })
  function aim(point) {
    assert.equal(resolvePid(getFocusToken()), fixture.pid)
    control.driver.move(point)
    control.observe()
    assert.equal(control.sample.x, point.x)
    assert.equal(control.sample.y, point.y)
  }
  async function run(phrase, drag, approve, rename = false) {
    aim(drag ? from : to)
    ptt.begin(1, null, null, holdPointedControl(session, numbers, () => control))
    if (drag) aim(to)
    ptt.onTranscript(phrase, true)
    assert.ok((await ptt.commit(1)).committed)
    await wait(() => ['review', 'error', 'paused'].includes(session.state.phase), 'no review')
    assert.equal(session.state.phase, 'review', session.state.text)
    assert.match(session.state.text, drag ? /Draft → Archive/ : /Archive/)
    if (rename) {
      fixture.stdin.write('rename\n')
      await wait(() => events.includes('renamed'), 'GTK did not update the control')
    }
    session.review(session.state.id, approve)
    await task
    if (approve) assert.equal(session.state.phase, rename ? 'error' : 'done', session.state.text)
    if (rename) assert.match(session.state.text, /已变化/)
    assert.equal(localAx.getCached(), null)
    assert.equal(control.driver.sample().buttons, 0)
  }
  await run('drag this there', true, false)
  assert.deepEqual(events, ['ready'])
  console.log('Rejected drag produced no input')
  await run('点这里', false, true)
  await wait(() => events.includes('click'), 'GTK did not receive the click')
  console.log('GTK received one approved click')
  await run('把这个拖到那里', true, true)
  await wait(() => events.includes('drop draft'), 'GTK did not receive the drop')
  assert.deepEqual(events, ['ready', 'click', 'drop draft'])
  console.log('GTK received one approved drag and drop')
  await run('drag this here', true, true, true)
  await sleep(100)
  assert.deepEqual(events, ['ready', 'click', 'drop draft', 'renamed'])
  console.log('Changed destination blocked the approved drag')
} finally {
  control?.close()
  await collector.close()
  fixture.kill()
}
