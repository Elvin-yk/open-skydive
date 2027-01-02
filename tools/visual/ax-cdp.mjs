// Thin CDP Accessibility Tree adapter for Playwright pages (tools/visual/*).
// Zero JS injected into the target page; emits the exact Observation shape
// consumed by src/actions.mjs (createAxContext) and src/ax-state.mjs.

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'slider',
  'spinbutton',
  'treeitem',
  'listbox',
  'status',
  'alert',
])

const CONTEXT_ROLES = new Set([
  'dialog',
  'alertdialog',
  'region',
  'navigation',
  'main',
  'form',
  'list',
  'listitem',
  'table',
  'row',
  'group',
  'tabpanel',
  'menu',
  'toolbar',
  'complementary',
  'article',
])

const ROLE_ALIASES = Object.freeze({
  searchbox: 'textbox',
  menuitemcheckbox: 'checkbox',
  menuitemradio: 'radio',
  switch: 'checkbox',
})

const MAX_CANDIDATES = 160

function cleanText(value, limit = 80) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

function collectNodeText(node, byId, limit = 80) {
  const direct = cleanText(node?.name?.value, limit)
  if (direct) return direct
  if (!Array.isArray(node?.childIds) || !node.childIds.length) return ''
  const parts = []
  for (const cid of node.childIds) {
    const child = byId.get(cid)
    if (!child || child.ignored) continue
    const role = String(child.role?.value || '').toLowerCase()
    if (role === 'statictext' || role === 'inlinetextbox') {
      const t = cleanText(child.name?.value, limit)
      if (t) parts.push(t)
    }
  }
  return cleanText(parts.join(' '), limit)
}

function propMap(node) {
  const map = Object.create(null)
  if (!Array.isArray(node?.properties)) return map
  for (const p of node.properties) {
    if (p?.name) map[p.name] = p.value?.value
  }
  return map
}

function nearestContext(node, byId) {
  let cur = node?.parentId ? byId.get(node.parentId) : null
  for (let depth = 0; cur && depth < 8; depth++) {
    const role = String(cur.role?.value || '').toLowerCase()
    const name = cleanText(cur.name?.value, 60)
    if (name && CONTEXT_ROLES.has(role)) return name
    cur = cur.parentId ? byId.get(cur.parentId) : null
  }
  return ''
}

function collectLayoutBoxes(snap, baseOffset = [0, 0], docIndexOffset = 0) {
  const docs = Array.isArray(snap?.documents) ? snap.documents : []
  const strings = Array.isArray(snap?.strings) ? snap.strings : []
  const frameOffsets = new Map()
  const boxesByDoc = new Map()

  for (let di = 0; di < docs.length; di++) {
    const doc = docs[di]
    const scrollX = Number(doc?.scrollOffsetX) || 0
    const scrollY = Number(doc?.scrollOffsetY) || 0
    const [parentOffX, parentOffY] = frameOffsets.get(di) ?? baseOffset
    const backendIds = doc?.nodes?.backendNodeId ?? []
    const nodeIndices = doc?.layout?.nodeIndex ?? []
    const bounds = doc?.layout?.bounds ?? []
    const rectByNodeIdx = new Map()
    const rectByBackend = new Map()

    for (let i = 0; i < nodeIndices.length; i++) {
      const ni = nodeIndices[i]
      const b = bounds[i]
      if (!Array.isArray(b) || b.length < 4) continue
      const vx = parentOffX + b[0] - scrollX
      const vy = parentOffY + b[1] - scrollY
      const vw = b[2]
      const vh = b[3]
      const rect = { x: vx, y: vy, width: vw, height: vh }
      rectByNodeIdx.set(ni, rect)
      const bid = backendIds[ni]
      if (bid) rectByBackend.set(bid, rect)
    }

    const contentDocs = doc?.nodes?.contentDocumentIndex
    if (contentDocs && Array.isArray(contentDocs.index) && Array.isArray(contentDocs.value)) {
      for (let i = 0; i < contentDocs.index.length; i++) {
        const hostNodeIdx = contentDocs.index[i]
        const childDocIdx = contentDocs.value[i]
        const hostRect = rectByNodeIdx.get(hostNodeIdx)
        if (hostRect && Number.isInteger(childDocIdx)) {
          frameOffsets.set(childDocIdx, [hostRect.x, hostRect.y])
        }
      }
    }

    const frameId = typeof doc?.frameId === 'number' ? strings[doc.frameId] : ''
    boxesByDoc.set(docIndexOffset + di, { frameId, rectByBackend })
  }
  return boxesByDoc
}

export function normalizeCdpAxTrees({ trees, boxesByDoc, viewport, observationId, windowId }) {
  const vw = viewport?.width || 1440
  const vh = viewport?.height || 900
  const candidates = []
  const bindings = Object.create(null)
  let seq = 0
  let sensitiveFocused = false

  for (const { docIndex, nodes } of trees) {
    if (!Array.isArray(nodes) || !nodes.length) continue
    const rectByBackend = boxesByDoc.get(docIndex)?.rectByBackend ?? new Map()
    const byId = new Map()
    for (const n of nodes) {
      if (n?.nodeId) byId.set(n.nodeId, n)
    }

    for (const n of nodes) {
      if (candidates.length >= MAX_CANDIDATES) break
      if (!n || n.ignored) continue
      const rawRole = String(n.role?.value || '').toLowerCase()
      if (!INTERACTIVE_ROLES.has(rawRole)) continue

      const props = propMap(n)
      if (props.hidden === true) continue
      const isPassword = rawRole === 'password' || props.inputType === 'password'
      if (isPassword && props.focused === true) sensitiveFocused = true

      const bid = n.backendDOMNodeId
      const box = bid ? rectByBackend.get(bid) : null
      if (!box || box.width < 2 || box.height < 2) continue

      const name =
        rawRole === 'status' || rawRole === 'alert'
          ? collectNodeText(n, byId, 80)
          : cleanText(n.name?.value, 80)
      if ((rawRole === 'status' || rawRole === 'alert') && !name) continue

      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      const offscreen = box.y + box.height <= 0 || box.y >= vh || box.x + box.width <= 0 || box.x >= vw
      const scrollHint = offscreen ? (cy < 0 ? 'above' : cy >= vh ? 'below' : undefined) : undefined

      const id = `c${++seq}`
      const role = isPassword ? 'password' : ROLE_ALIASES[rawRole] ?? rawRole
      const context = nearestContext(n, byId)
      const val = !isPassword && typeof n.value?.value === 'string' ? cleanText(n.value.value, 80) : undefined
      const checked =
        props.checked === 'true' || props.checked === true
          ? true
          : props.checked === 'false' || props.checked === false
            ? false
            : props.checked === 'mixed'
              ? 'mixed'
              : undefined

      const candidate = {
        id,
        role,
        ...(name ? { name } : {}),
        ...(context && context !== name ? { context } : {}),
        x: Math.max(0, Math.min(1000, Math.round((cx / vw) * 1000))),
        y: Math.max(0, Math.min(1000, Math.round((cy / vh) * 1000))),
        width: Math.max(0, Math.min(1000, Math.round((box.width / vw) * 1000))),
        height: Math.max(0, Math.min(1000, Math.round((box.height / vh) * 1000))),
        disabled: props.disabled === true,
        ...(typeof props.focused === 'boolean' ? { focused: props.focused } : {}),
        ...(typeof props.selected === 'boolean' ? { selected: props.selected } : {}),
        ...(checked !== undefined ? { checked } : {}),
        ...(typeof props.expanded === 'boolean' ? { expanded: props.expanded } : {}),
        ...(val !== undefined ? { value: val } : {}),
        ...(offscreen ? { offscreen: true } : {}),
        ...(scrollHint ? { scrollHint } : {}),
      }
      candidates.push(candidate)
      bindings[id] = {
        id,
        windowId,
        rawRect: {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.max(1, Math.round(box.width)),
          height: Math.max(1, Math.round(box.height)),
        },
      }
    }
    if (candidates.length >= MAX_CANDIDATES) break
  }

  return {
    observationId,
    windowId,
    candidates,
    bindings,
    ...(sensitiveFocused ? { sensitiveFocused: true } : {}),
  }
}

export function createCdpAxCollector(page, { windowId = 'tab-1' } = {}) {
  let cdpPromise = null
  const frameSessions = new Map()
  let seq = 0
  let closed = false

  async function session() {
    if (closed) return null
    if (!cdpPromise) {
      cdpPromise = page.context().newCDPSession(page).catch(() => {
        cdpPromise = null
        return null
      })
    }
    return cdpPromise
  }

  async function frameSession(frame) {
    if (closed || frame.isDetached()) return null
    if (!frameSessions.has(frame)) {
      // newCDPSession(frame) only succeeds for OOPIF (cross-origin) child frames;
      // same-origin child frames throw and are cached as null so we skip them cleanly.
      frameSessions.set(
        frame,
        page.context().newCDPSession(frame).catch(() => null),
      )
    }
    return frameSessions.get(frame)
  }

  return {
    async snapshot() {
      if (closed || page.isClosed()) return null
      const cdp = await session()
      if (!cdp || closed) return null
      try {
        const viewport = page.viewportSize()
        if (!viewport?.width || !viewport?.height) return null
        const [snap, mainTree] = await Promise.all([
          cdp.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }),
          cdp.send('Accessibility.getFullAXTree'),
        ])
        const boxesByDoc = collectLayoutBoxes(snap)
        const trees = [{ docIndex: 0, nodes: mainTree?.nodes ?? [] }]
        if (boxesByDoc.size > 1) {
          const extra = []
          for (const [docIndex, info] of boxesByDoc.entries()) {
            if (docIndex === 0 || !info.frameId) continue
            extra.push(
              cdp
                .send('Accessibility.getFullAXTree', { frameId: info.frameId })
                .then((res) => ({ docIndex, nodes: res?.nodes ?? [] }))
                .catch(() => ({ docIndex, nodes: [] })),
            )
          }
          trees.push(...(await Promise.all(extra)))
        }
        // Collect cross-origin (OOPIF) child frames that live in separate renderer processes.
        const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null
        const frames = typeof page.frames === 'function' ? page.frames() : []
        let nextDocIndex = boxesByDoc.size
        for (const frame of frames) {
          if (!frame || frame === mainFrame || frame.isDetached()) continue
          const fCdp = await frameSession(frame)
          if (!fCdp) continue
          try {
            const [fSnap, fTree, fBox] = await Promise.all([
              fCdp.send('DOMSnapshot.captureSnapshot', { computedStyles: [] }),
              fCdp.send('Accessibility.getFullAXTree'),
              frame.frameElement().then((el) => el?.boundingBox()).catch(() => null),
            ])
            const offset = fBox && Number.isFinite(fBox.x) && Number.isFinite(fBox.y) ? [fBox.x, fBox.y] : [0, 0]
            const baseIdx = nextDocIndex
            const fBoxes = collectLayoutBoxes(fSnap, offset, baseIdx)
            for (const [k, v] of fBoxes.entries()) {
              boxesByDoc.set(k, v)
              nextDocIndex = Math.max(nextDocIndex, k + 1)
            }
            trees.push({ docIndex: baseIdx, nodes: fTree?.nodes ?? [] })
          } catch {}
        }
        return normalizeCdpAxTrees({
          trees,
          boxesByDoc,
          viewport,
          observationId: `cdp-${++seq}`,
          windowId,
        })
      } catch {
        return null
      }
    },
    async close() {
      closed = true
      const cdp = await cdpPromise?.catch(() => null)
      cdpPromise = null
      if (cdp) await cdp.detach().catch(() => {})
      for (const p of frameSessions.values()) {
        const fCdp = await p?.catch(() => null)
        if (fCdp) await fCdp.detach().catch(() => {})
      }
      frameSessions.clear()
    },
  }
}
