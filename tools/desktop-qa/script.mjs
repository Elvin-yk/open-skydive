// Only the deterministic execution arm imports this module.
export function scriptBatch(d, turn) {
  return Promise.all([turn].flat().map((line) => scriptAction(d, line)))
}
async function scriptAction(d, line) {
  const [verb] = line.split(' ')
  const arg = line.slice(verb.length + 1)
  if (['circle', 'click', 'delayClick'].includes(verb)) {
    const point = await d.point(arg)
    const [x, y] = point.slice(6).split(',').map(Number)
    return { name: verb === 'circle' ? 'circle' : 'click', x, y, ...(verb === 'delayClick' ? { delayMs: 1000 } : {}) }
  }
  if (verb === 'key') return { name: verb, key: arg }
  if (arg) return { name: verb, text: arg }
  return { name: verb }
}

export function validateScript(t, budget) {
  const script = t.script
  if (
    !script.length ||
    script.length > budget.turns ||
    script.flat().length > budget.actions ||
    script.some((turn) => Array.isArray(turn) && (!turn.length || turn.length > budget.batch))
  )
    throw Error('Invalid reference action budget for ' + t.id)
}
