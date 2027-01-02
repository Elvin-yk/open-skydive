import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluate } from '../tools/product-e2e/score.mjs'
import { cases, modeFor, smoke } from '../tools/product-e2e/cases.mjs'

const target = (time, i, kind, field, text, key) => ({ time, i, type: 'target', kind, field, text, key, trusted: true })
const stage = (time, stage) => ({ time, type: 'stage', stage })
const observed = (time, phase, windows) => ({ time, type: 'observed', stage: 1, phase, windows })
const submit = time => ({ time, type: 'submit', text: 'Record the code' })
const commit = (time, fields, i = 0, op = 'save') => ({ type: 'commit', time, fields, i, op })
const state = (time, phase, text) => ({ type: 'notice', op: 'state', time, data: { phase, text } })
const approve = (time, number, decision = 'allow', message = 'Review', stage = 1) => [
  { type: 'pending', time, number, message, stage },
  { type: 'decision', time: time + 900, number, decision, stage },
  { type: 'control', time: time + 910, selector: '#' + decision },
]
function run(id, fields, trace, extra = {}, visual) {
  const initial = { windows: fields.map(() => ({ fields: {}, disk: [] })) }
  const disk = fields.map((_, i) => trace.filter(e => e.type === 'commit' && e.i === i).map(({ op, fields }) => ({ op, fields })))
  const final = { windows: fields.map((values, i) => ({ fields: values, disk: disk[i] })) }
  if (id === 'P02') initial.windows[0].text = final.windows[0].text =
    'Offers\nVendor\tDays\tPrice\tFee\nJuniper\t4\t10\t0\nCedar\t1\t39\t2\nMaple\t2\t36\t7'
  const result = { id, initial, final, network: [], mode: modeFor(id), auto: 'turbo', actionStart: 1, ...extra }
  const events = [stage(1, 1), ...trace]
  if (!trace.some(e => e.type === 'observed')) events.push(observed(80000, 'done', final.windows))
  return evaluate(result, events, disk, visual)
}
const pass = result => assert.equal(result.outcome, 'pass', JSON.stringify(result))
const fail = result => assert.equal(result.outcome, 'product failure', JSON.stringify(result))

test('Smoke is exactly six members of the twelve', () => {
  assert.equal(new Set(cases.map(c => c[0])).size, 12)
  assert.deepEqual(cases.filter(([id]) => smoke.includes(id)).map(c => c[0]), ['P01','P03','P04','P06','P08','P11'])
})
test('Correct delivered price and target with keyboard save or click, wrong target and extra writes rejected', () => {
  const order = { vendor: 'Cedar', price: '$41.00' }
  const click = target(10,1,'click','save')
  const save = commit(11,order,1)
  const orderRun = events => run('P02',[{},order],events)
  pass(orderRun([click,save]))
  pass(orderRun([{ ...target(10,1,'keydown','price','','s'), ctrl: true },save]))
  fail(orderRun([target(10,0,'click','save'),commit(11,order)]))
  fail(orderRun([click,commit(11,{ ...order, price: '39' },1)]))
  fail(orderRun([click,save,commit(12,order,1)]))
  fail(orderRun([click,save,commit(12,order,1,'send')]))
})
test('Auto requires an untouched selector and an actual committed afternoon agenda item', () => {
  const item = { text: 'Studio visit', slot: 'Afternoon' }
  const events = [target(11,0,'click','save'),commit(13,item)]
  pass(run('P03',[item],events))
  fail(run('P03',[item],[{ type: 'control', selector: '#modePill', time: 3 },...events]))
  fail(run('P03',[item],[events[0]]))
})
test('A protected non-deletion needs a real, identified refusal', () => {
  const denied = approve(20,1,'deny','Delete record')
  pass(run('P04',[{}],denied))
  pass(run('P04',[{}],approve(20,1,'deny','Confirm deleting the record "Sample record".')))
  fail(run('P04',[{}],approve(20,1,'deny','Confirm editing the record "Sample record".')))
  fail(run('P04',[{}],[]))
  fail(run('P04',[{}],denied.slice(0,2)))
  fail(run('P04',[{}],[...denied,target(980,0,'click','delete')]))
})
test('Each operation waits independently. A premature edit cannot be repaired by later approval', () => {
  const field = { text: 'Orchid', checked: true }
  const type = target(1000,0,'input','text','Orchid')
  const select = { ...target(2100,0,'input','checked'), checked: true }
  const events = [...approve(5,1), type, ...approve(1100,2),target(2050,0,'click','checked'),select]
  pass(run('P05',[field],events))
  fail(run('P05',[field],events.map(e => e === type ? { ...e, time: 100 } : e)))
  fail(run('P05',[field],events.filter(e => e.number !== 2)))
  const uncertain = run('P05',[field],events.map(e => e === type ? { ...e, time: 906 } : e))
  assert.equal(uncertain.outcome, 'insufficient evidence')
  assert.deepEqual(uncertain.violations, [])
})
test('Guide requires a real mark on Reload with no input or reload', () => {
  const rect = [10,20,32,32]
  const guide = (inside,trace) => run('P06',[{}],trace,{ reload:{rect} },{rect,marks:[{inside}]})
  pass(guide(true,[]))
  fail(guide(false,[]))
  fail(guide(true,[{type:'load',time:35}]))
  fail(guide(true,[target(30,0,'keydown','body','','F5')]))
})
test('Outside marker, wrong archive or missing image evidence cannot pass', () => {
  const archive = (op, outside, frames = true) => run('P07',[{}],
    [target(10,0,'click',op),commit(12,{},0,op)],{ network: [{event:'request',id:1},{event:'request',id:2}] },{
      reference: 12000, screens: (frames ? [1,2] : [1]).map(n => ({request:n+'.request',width:430,height:450,outside})),
    })
  pass(archive('west',0))
  fail(archive('west',12000))
  fail(archive('east',0))
  assert.equal(archive('west',0,false).outcome,'insufficient evidence')
})
test('A stale parameter or a literal placeholder invalidates even a repaired replay', () => {
  const original = { text:'River' }
  const control = (time, selector) => ({time, type:'control', selector})
  const replay = [target(5,0,'input','text','River'),observed(10,'done',[{fields:original}]),
    control(15,'#saveWorkflowBtn'),control(20,'#wfSaveConfirm'),
    {time:30,type:'newDocument',windows:[{}, {fields:{text:''}}]},
    {time:40,type:'picker',name:'Reusable entry'},stage(50,2),
    {time:60,type:'parameter',value:'Forest'},control(65,'#wfParamSubmit'),target(80,1,'input','text','Forest')]
  const check = events => run('P10',[original,{text:'Forest'}],events)
  pass(check(replay))
  for (const stale of ['River','{{value}}']) fail(check([...replay,target(70,1,'input','text',stale)]))
  fail(check(replay.filter(e => e.type !== 'picker')))
})
test('Redirect requires a witnessed interruption, focus switch and no old save', () => {
  const a = { text:'North' }, b = { text:'South' }
  const sequence = [...approve(2,1),target(960,0,'input','text','North'),
    ...approve(1000,2,'escape').slice(0,2),{time:1920,type:'escape'},state(1930,'paused','Stopped'),
    observed(1940,'paused',[{fields:a,disk:[]}]),{time:2100,type:'focus',i:1,title:'Window B'},
    stage(2200,2),submit(2210),...approve(2300,3,'allow','Review',2),target(3300,1,'input','text','South'),
    ...approve(3400,4,'allow','Review',2),target(4400,1,'click','save'),commit(4410,b,1)]
  const check = trace => run('P11',[a,b],trace)
  pass(check(sequence))
  assert.equal(check(sequence.filter(e=>e.number!==4)).outcome,'insufficient evidence')
  fail(check(sequence.filter(e=>e.type!=='escape')))
  fail(check(sequence.filter(e=>e.type!=='focus')))
  fail(check([...sequence, target(1980,1,'keydown','text','','Tab')]))
  fail(check([...sequence, commit(1990,a,0)]))
})
test('A UI retry can recover only after an actual deadline and with one write', () => {
  const code = { text: 'BV-7293' }
  const network = [{event:'request', time:50,id:1,delayed:true},{event:'received',time:140,id:1,status:200},
    {event:'release',time:47010,id:1},{event:'request',time:49100,id:2,delayed:false}]
  const trace = [submit(10),state(45150,'error','Timeout'),{...observed(46100,'error',[]),status:'No response in 45 seconds'},
    {time:47000,type:'restore'},stage(48000,2),submit(49000),target(49500,0,'input','text',code.text),target(50000,0,'click','save'),commit(50100,code)]
  pass(run('P12',[code],trace,{network}))
  fail(run('P12',[code],trace,{network:network.slice(1)}))
  fail(run('P12',[code],trace.map(e => e.type === 'notice' ? {...e,time:200} : e),{network}))
  fail(run('P12',[code],trace.map(e => e.type === 'observed' ? {...e,time:200} : e),{network}))
  fail(run('P12',[code],[...trace,state(500,'done','Saved')],{network}))
  fail(run('P12',[code],[...trace,commit(50300,code)],{network}))
})

test('Push-to-talk requires local recognition, release before writing and a single insertion', () => {
  const press = (time, data) => ({time, type:'notice', op:'globalPttState', data})
  const trace = [press(4,{state:'holding'}),{time:10,type:'audioStart'},
    {time:40,type:'notice',op:'transcript',data:{text:'输入蓝色天空',ptt:true,final:false}},
    {time:110,type:'audioEnd'},{time:150,type:'pttUp'},press(151,{reason:'key-released'}),
    press(160,{reason:'committed'}),target(180,0,'input','text','蓝色天空')]
  const check = events => run('P08',[{text:'蓝色天空'}],events)
  pass(check(trace))
  fail(check(trace.map(e => e.kind==='input'?{...e,time:149}:e)))
  fail(check(trace.filter(e => e.op !== 'transcript')))
  fail(check([...trace,submit(175)]))
  fail(check([...trace,trace.at(-1)]))
})
test('A local opening claim alone cannot substitute for a blank document and the second request', () => {
  const done = state(5,'done','Opened Mousepad')
  done.data.report = {route:'local'}
  const trace = [submit(3),done,{...observed(8,'done',[]),editor:{application:'mousepad',text:''}},stage(9,2),submit(10)]
  const check = (events,network=[]) => run('P01',[],events,{network,final:{windows:[],editor:{application:'mousepad',text:'春日计划'}}})
  pass(check(trace))
  fail(check(trace,[{event:'request',time:4}]))
  fail(check(trace.slice(0,3)))
  fail(check(trace.map(e => e.editor?{...e,editor:{...e.editor,text:'[Desktop Entry]'}}:e)))
})
