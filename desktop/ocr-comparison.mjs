const numeric = /^([$£€¥￥])?\s*([+-]?\d{1,12}(?:,\d{3})*(?:\.\d{1,6})?)\s*([\p{L} %]{0,24})$/u
const operators = {
  '<': (a, b) => a < b,
  '<=': (a, b) => a <= b,
  '>': (a, b) => a > b,
  '>=': (a, b) => a >= b,
  '=': (a, b) => a === b,
}

function normalized(text) {
  return text.normalize('NFKC').trim().toLowerCase()
}

function measured(text) {
  const found = numeric.exec(text.normalize('NFKC').trim())
  if (!found) return null
  const [, currency = '', raw, suffix] = found
  // Only fold known words. Case and a final s can distinguish symbols (MB/Mb, m/ms).
  // Keep the qualifier after a currency sign too: $ can mean USD or CAD.
  const word = /^(second|minute|hour|day|business day|week|month|year|item|unit|piece)s?$/i.exec(suffix)
  const unit = currency + (word ? word[1].toLowerCase() : suffix)
  return { value: Number(raw.replaceAll(',', '')), unit }
}

export function comparisonRequested(goal, rows) {
  const text = requestText(goal)
  return /\b(cheapest|lowest|highest|least expensive|most expensive|rank)\b|最便宜|最低|最高|排序/i.test(text) &&
    rows.filter((row) => row.length >= 3 && row.filter(([, text]) => measured(text)).length >= 2).length >= 2
}

function requestText(goal) {
  return typeof goal === 'string' ? goal : [goal.originalRequest, ...(goal.revisions ?? [])].join(' ')
}

function invalid() {
  throw Error('Comparison needs distinct aligned table columns, complete rows with consistent units, and valid limits')
}

function checkSumUnits(terms, units) {
  const labels = new Set(terms.map(([column]) => units.get(column)).filter(Boolean))
  // A $30 USD fare can include a $5 or 5 USD fee. Keep the qualified
  // labels so a bare $ cannot hide a conflict between $USD and $CAD.
  for (const label of labels) {
    if (/^[$£€¥][A-Z]{3}$/.test(label)) {
      labels.delete(label[0])
      labels.delete(label.slice(1))
    }
  }
  if (labels.size > 1) invalid()
}

export function compareRows(spec, targets, rows, goal) {
  const { columns, calculate = {}, limits, order } = spec ?? {}
  if (!Array.isArray(columns) || columns.length < 2 || columns.length > 8 ||
      !columns.every((col) => typeof col === 'string' && col.trim()) ||
      new Set(columns.map(normalized)).size !== columns.length ||
      !calculate || typeof calculate !== 'object' || Array.isArray(calculate) ||
      Object.keys(calculate).length > 4 ||
      !Array.isArray(limits) || limits.length > 6 ||
      !Array.isArray(order) || !order.length || order.length > 3) invalid()

  const boxes = Object.values(targets)
  const headers = columns.map((col) => {
    const matches = boxes.filter((box) => normalized(box.text) === normalized(col))
    if (matches.length !== 1) invalid()
    return matches[0]
  })
  const headerRow = rows.find((row) => headers.every((box) => row.some(([id]) => targets[id] === box)))
  if (!headerRow || headers.some((box, i) => i > 0 && box.x - headers[i - 1].x < 25)) invalid()

  const [key, ...metrics] = columns
  const formulas = Object.entries(calculate)
  const requestedNumbers = new Set(
    (requestText(goal).match(/[+-]?\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replaceAll(',', ''))),
  )
  for (const [name, terms] of formulas) {
    if (!/^[\p{L}][\p{L}\d_ ]{0,39}$/u.test(name) || columns.includes(name) ||
        !Array.isArray(terms) || !terms.length || terms.length > 8 ||
        terms.some((term) => !Array.isArray(term) || term.length !== 2 ||
          !metrics.includes(term[0]) || !Number.isFinite(term[1]) || Math.abs(term[1]) > 1e6 ||
          (term[1] !== 1 && !requestedNumbers.has(term[1])))) invalid()
  }
  const fields = [...metrics, ...formulas.map(([name]) => name)]
  for (const limit of limits) {
    if (!Array.isArray(limit) || limit.length !== 3 || !fields.includes(limit[0]) ||
        !Object.hasOwn(operators, limit[1]) || !requestedNumbers.has(limit[2])) invalid()
  }
  for (const sort of order) {
    if (!Array.isArray(sort) || sort.length !== 2 || !fields.includes(sort[0]) ||
        !['asc', 'desc'].includes(sort[1])) invalid()
  }

  // A row may share a baseline with labels in another pane. Match the columns
  // by their left edges, which stay aligned as a number gets more digits.
  const left = (box) => box.x - box.width / 2
  const sourceTargets = new Set(headers)
  const candidates = []
  const seenUnits = new Map()
  for (const row of rows.slice(rows.indexOf(headerRow) + 1)) {
    const cells = headers.map((header) => row
      .map(([id]) => targets[id])
      .filter((box) => Math.abs(left(box) - left(header)) <= 12))
    if (cells.slice(1).every((matches) => matches.length === 0)) {
      if (cells[0].some((box) => Math.abs(left(box) - left(headers[0])) <= 5)) invalid()
      continue
    }
    const values = cells.slice(1).map((matches) => matches.length === 1 && measured(matches[0].text))
    if (cells.some((matches) => matches.length !== 1) || !values.every(Boolean)) invalid()
    for (const [box] of cells) sourceTargets.add(box)
    const name = cells[0][0].text
    if (candidates.some((candidate) => normalized(candidate.name) === normalized(name))) invalid()
    const entries = values.map(({ unit, value }, i) => {
      const column = metrics[i]
      if (seenUnits.has(column) && seenUnits.get(column) !== unit) invalid()
      seenUnits.set(column, unit)
      return [column, value]
    })
    const results = Object.fromEntries(entries)
    for (const [metric, terms] of formulas) {
      checkSumUnits(terms, seenUnits)
      results[metric] = Number(terms.reduce((sum, [col, scale]) => sum + results[col] * scale, 0).toPrecision(13))
    }
    const eligible = limits.every(([metric, op, value]) => operators[op](results[metric], value))
    candidates.push({ name, values: results, eligible })
  }
  if (!candidates.length || candidates.length > 40) invalid()
  const ranked = candidates.filter(({ eligible }) => eligible).sort((a, b) => {
    for (const [field, direction] of order) {
      const difference = a.values[field] - b.values[field]
      if (difference) return direction === 'asc' ? difference : -difference
    }
    return 0
  })
  return {
    key, limits, order, candidates, winner: ranked[0]?.name ?? null,
    sourceTargets: Object.keys(targets).filter((id) => sourceTargets.has(targets[id])),
  }
}
