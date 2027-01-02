// Project rendered controls into the shared AX observation format. CDP layout
// and hit tests operate without injecting JavaScript into the target page.

import { createAxIds } from '../../src/ax-state.mjs'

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

const ROLE_ALIASES = Object.freeze({
  searchbox: 'textbox',
  menuitemcheckbox: 'checkbox',
  menuitemradio: 'radio',
  switch: 'checkbox',
})

const TEXT_BLOCKS = new Set(['DIV', 'P', 'LI', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'OUTPUT', 'PRE'])
const MAX_BODY_FRAGMENTS = 32
const MAX_CANDIDATES = 160
const nativeRoles = {
  A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', SUMMARY: 'button',
}
const inputRoles = {
  checkbox: 'checkbox', radio: 'radio', range: 'slider', number: 'spinbutton', search: 'textbox',
  submit: 'button', button: 'button', reset: 'button', image: 'button',
}

function cleanText(value, limit = 80) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

const styles = [
  'visibility', 'opacity', 'overflow-x', 'overflow-y', 'clip-path', 'content-visibility',
  'color', 'appearance', 'outline-style', 'background-color', 'background-image', 'filter',
  'mask-image', 'clip', '-webkit-text-fill-color', '-webkit-text-security',
]
const snapshotOptions = { computedStyles: styles, includePaintOrder: true }

function rgb(value) {
  const match = /^rgba?\(([^)]+)\)$/.exec(value ?? '')
  return match ? match[1].split(',').map(Number) : null
}

function contrast(ink, background) {
  return Math.max(...ink.slice(0, 3).map((channel, index) => Math.abs(channel - background[index])))
}

function contains(outer, inner) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}

function overlaps(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function collectLayoutBoxes(snap, viewport, frame, docIndexOffset = 0) {
  const frameRects = new Map([[0, frame ?? { x: 0, y: 0, ...viewport }]])
  const boxesByDoc = new Map()
  const strings = snap.strings ?? []
  for (const [di, doc] of (snap.documents ?? []).entries()) {
    const scope = frameRects.get(di)
    if (!scope) continue
    const { nodes, layout, textBoxes } = doc
    const { parentIndex, backendNodeId, nodeName } = nodes
    const clickable = new Set(nodes.isClickable?.index ?? [])
    const checked = new Set(nodes.inputChecked?.index ?? [])
    const byIndex = new Map()
    const painted = []
    const translate = ([x, y, width, height]) => ({
      x: scope.x + x - (doc.scrollOffsetX || 0),
      y: scope.y + y - (doc.scrollOffsetY || 0),
      width,
      height,
    })
    for (const [layoutIndex, ni] of layout.nodeIndex.entries()) {
      const [
        visibility, opacity, overflowX, overflowY, clipPath, content, color, appearance, outline,
        background, backgroundImage, filter, mask, clip, textFill, textSecurity,
      ] = (layout.styles[layoutIndex] ?? []).map((style) => strings[style])
      const rect = translate(layout.bounds[layoutIndex])
      const box = {
        rect, visibility, opacity, overflowX, overflowY, clipPath, content, color, appearance, outline,
        background, backgroundImage, filter, mask, clip, textFill, textSecurity,
        tag: strings[nodeName[ni]], texts: [], descendants: new Set([backendNodeId[ni]]),
        order: layout.paintOrders?.[layoutIndex],
      }
      byIndex.set(ni, box)
      if (rect.width > 0 && rect.height > 0) painted.push({ ni, box })
    }
    function uncut(ni, rect) {
      if (!contains(scope, rect)) return false
      for (let i = ni; i >= 0; i = parentIndex[i]) {
        const box = byIndex.get(i)
        if (!box) continue
        if (
          (box.visibility && box.visibility !== 'visible') || Number(box.opacity ?? 1) < 0.1 ||
          (box.clipPath && box.clipPath !== 'none') || (box.clip && box.clip !== 'auto') ||
          (box.filter && box.filter !== 'none') || (box.mask && box.mask !== 'none') ||
          (box.textSecurity && box.textSecurity !== 'none') || box.content === 'hidden'
        ) return false
        if (i === ni || box.tag === 'HTML' || box.tag === 'BODY') continue
        if (box.overflowX && box.overflowX !== 'visible' &&
            (rect.x < box.rect.x || rect.x + rect.width > box.rect.x + box.rect.width)) return false
        if (box.overflowY && box.overflowY !== 'visible' &&
            (rect.y < box.rect.y || rect.y + rect.height > box.rect.y + box.rect.height)) return false
      }
      return true
    }
    // A second paint box that could cover any part of the rectangle is
    // sufficient to fall back to pixels. Do not infer which glyphs survived.
    function unobstructed(ni, rect, order = byIndex.get(ni)?.order) {
      if (!Number.isInteger(order)) return false
      const ancestors = new Set()
      for (let i = ni; i >= 0; i = parentIndex[i]) ancestors.add(i)
      return !painted.some(({ ni: other, box }) => {
        if (ancestors.has(other) || box.order < order || box.tag === '#text' ||
            box.visibility === 'hidden' || box.opacity === '0' || !overlaps(rect, box.rect)) return false
        // A clipped-out box cannot cover the text where it intersects it.
        const left = Math.max(rect.x, box.rect.x)
        const top = Math.max(rect.y, box.rect.y)
        const right = Math.min(rect.x + rect.width, box.rect.x + box.rect.width)
        const bottom = Math.min(rect.y + rect.height, box.rect.y + box.rect.height)
        for (let i = parentIndex[other]; i >= 0; i = parentIndex[i]) {
          const clip = byIndex.get(i)
          if (!clip || clip.tag === 'HTML' || clip.tag === 'BODY') continue
          if (clip.overflowX && clip.overflowX !== 'visible' &&
              (left >= clip.rect.x + clip.rect.width || right <= clip.rect.x)) return false
          if (clip.overflowY && clip.overflowY !== 'visible' &&
              (top >= clip.rect.y + clip.rect.height || bottom <= clip.rect.y)) return false
        }
        return true
      })
    }
    const rectByBackend = new Map()
    for (const [ni, box] of byIndex) {
      const attrs = (nodes.attributes?.[ni] ?? []).map((i) => strings[i])
      const attribute = (name) => {
        const index = attrs.findIndex((value, i) => i % 2 === 0 && value === name)
        return index === -1 ? undefined : attrs[index + 1]
      }
      const type = attribute('type')?.toLowerCase()
      if (box.tag === 'INPUT' && (type === 'password' || type === 'hidden')) continue
      const declared = attribute('role')
      const role = box.tag === 'INPUT' ? (Object.hasOwn(inputRoles, type) ? inputRoles[type] : 'textbox') :
        nativeRoles[box.tag] ?? (INTERACTIVE_ROLES.has(declared) ? declared : clickable.has(ni) ? 'button' : undefined)
      if (!role) continue
      box.role = ROLE_ALIASES[role] ?? role
      if (box.tag === 'INPUT' && box.appearance === 'auto' && (type === 'checkbox' || type === 'radio') &&
          unobstructed(ni, box.rect)) box.checked = checked.has(ni)
      if (backendNodeId[ni] && box.rect.width >= 2 && box.rect.height >= 2 && uncut(ni, box.rect)) {
        rectByBackend.set(backendNodeId[ni], box)
      }
    }
    for (const ni of byIndex.keys()) {
      for (let parent = parentIndex[ni]; parent >= 0; parent = parentIndex[parent]) {
        byIndex.get(parent)?.descendants.add(backendNodeId[ni])
      }
    }
    function hasVisibleInk(ni) {
      let ink
      let opacity = 1
      for (let i = ni; i >= 0; i = parentIndex[i]) {
        const box = byIndex.get(i)
        if (!box) continue
        ink ??= rgb(box.textFill || box.color)
        opacity *= Number(box.opacity ?? 1)
        if ((ink?.[3] ?? 1) * opacity < 0.25) return false
        if (box.backgroundImage && box.backgroundImage !== 'none') return false
        const background = rgb(box.background)
        if (background && (background[3] ?? 1) === 1) return Boolean(ink && contrast(ink, background) >= 24)
      }
      return Boolean(ink && contrast(ink, [255, 255, 255]) >= 24)
    }
    // Only paint-backed text from a control or a visible text block.
    const body = []
    for (const [ti, li] of (textBoxes?.layoutIndex ?? []).entries()) {
      const ni = layout.nodeIndex[li]
      const text = (strings[layout.text[li]] ?? '').slice(textBoxes.start[ti], textBoxes.start[ti] + textBoxes.length[ti])
      const rect = translate(textBoxes.bounds[ti])
      if (!cleanText(text) || rect.width < 2 || rect.height < 5 || !uncut(ni, rect) ||
          !hasVisibleInk(ni) || !unobstructed(ni, rect, layout.paintOrders?.[li])) continue
      const fragment = { text, rect, backend: backendNodeId[ni], parent: backendNodeId[parentIndex[ni]] }
      let bodyText = false
      let controlText = false
      for (let i = ni; i >= 0; i = parentIndex[i]) {
        const ancestor = byIndex.get(i)
        if (!ancestor) continue
        if (ancestor.role || ancestor.tag === 'LABEL' || ancestor.tag === 'INPUT' || ancestor.tag === 'TEXTAREA') {
          ancestor.texts.push(fragment)
          controlText = true
        }
        if (TEXT_BLOCKS.has(ancestor.tag)) bodyText = true
      }
      if (bodyText && !controlText) body.push(fragment)
    }
    const labels = new Map()
    for (const [ni, box] of byIndex) {
      if (box.tag !== 'LABEL' || !box.texts.length) continue
      const attrs = (nodes.attributes?.[ni] ?? []).map((i) => strings[i])
      for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'for') labels.set(attrs[i + 1], box.texts)
    }
    for (const [ni, box] of byIndex) {
      if (box.tag !== 'INPUT' && box.tag !== 'SELECT' && box.tag !== 'TEXTAREA') continue
      const attrs = (nodes.attributes?.[ni] ?? []).map((i) => strings[i])
      for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'id' && labels.has(attrs[i + 1])) box.texts.push(...labels.get(attrs[i + 1]))
      for (let i = parentIndex[ni]; i >= 0; i = parentIndex[i]) {
        const parent = byIndex.get(i)
        if (parent?.tag === 'LABEL') {
          box.texts.push(...parent.texts)
          break
        }
      }
    }
    const children = nodes.contentDocumentIndex
    for (const [i, ni] of (children?.index ?? []).entries()) {
      const host = byIndex.get(ni)
      if (host && uncut(ni, host.rect) && unobstructed(ni, host.rect)) frameRects.set(children.value[i], host.rect)
    }
    const frameId = strings[doc.frameId] ?? ''
    const visibleFrameOwners = new Set(
      [...byIndex].filter(([ni, box]) => box.tag === 'IFRAME' && uncut(ni, box.rect) && unobstructed(ni, box.rect))
        .map(([ni]) => backendNodeId[ni]),
    )
    body.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)
    boxesByDoc.set(docIndexOffset + di, { frameId, rectByBackend, visibleFrameOwners, body: body.slice(0, MAX_BODY_FRAGMENTS) })
  }
  return boxesByDoc
}

function projectPaintedControls({ boxesByDoc, viewport, observationId, windowId, idFor }) {
  const { width: vw, height: vh } = viewport
  const visible = []
  const names = new Map()

  for (const [docIndex, doc] of boxesByDoc) {
    for (const [bid, painted] of doc.rectByBackend) {
      if (visible.length >= MAX_CANDIDATES) break
      const box = painted.rect
      const name = cleanText([...new Set(painted.texts)].map(({ text }) => text).join(' '))
      if (!name) continue
      const cx = box.x + box.width / 2
      const cy = box.y + box.height / 2
      if (!contains({ x: 0, y: 0, width: vw, height: vh }, box)) continue

      const frame = doc?.frameId || docIndex
      const role = painted.role
      const candidate = {
        role,
        ...(name ? { name } : {}),
        x: Math.max(0, Math.min(1000, Math.round((cx / vw) * 1000))),
        y: Math.max(0, Math.min(1000, Math.round((cy / vh) * 1000))),
        width: Math.max(0, Math.min(1000, Math.round((box.width / vw) * 1000))),
        height: Math.max(0, Math.min(1000, Math.round((box.height / vh) * 1000))),
        ...(painted.checked !== undefined ? { checked: painted.checked } : {}),
      }
      const identity = JSON.stringify([frame, role, name.toLowerCase()])
      names.set(identity, (names.get(identity) ?? 0) + 1)
      visible.push({ identity, frame, candidate, binding: {
        windowId,
        node: bid,
        document: docIndex,
        rawRect: {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.max(1, Math.round(box.width)),
          height: Math.max(1, Math.round(box.height)),
        },
      } })
    }
    if (visible.length >= MAX_CANDIDATES) break
  }

  const bindings = Object.create(null)
  // A live list can replace its DOM nodes on each render. A unique painted
  // label and role within the same frame continue to describe the same target.
  // Duplicate labels keep their native identity and still require fresh binding.
  const candidates = visible.map(({ identity, frame, candidate, binding }) => {
    const id = names.get(identity) === 1 ? idFor('visible', identity) : idFor('native', frame, binding.node)
    bindings[id] = { id, ...binding }
    return { id, ...candidate }
  })
  return {
    observationId,
    windowId,
    candidates,
    bindings,
    visibleText: [...boxesByDoc.values()].flatMap(({ body }) => body).map(({ text }) => text),
  }
}

export function createCdpAxCollector(page, { windowId = 'tab-1' } = {}) {
  const idsForSnapshot = createAxIds()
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
        const snap = await cdp.send('DOMSnapshot.captureSnapshot', snapshotOptions)
        const boxesByDoc = collectLayoutBoxes(snap, viewport)
        const mainScrollX = snap.documents?.[0]?.scrollOffsetX || 0
        const mainScrollY = snap.documents?.[0]?.scrollOffsetY || 0
        const hitSessions = new Map([...boxesByDoc.keys()].map((index) =>
          [index, { client: cdp, x: -mainScrollX, y: -mainScrollY }],
        ))
        // Collect cross-origin (OOPIF) child frames that live in separate renderer processes.
        const mainFrame = typeof page.mainFrame === 'function' ? page.mainFrame() : null
        const frames = typeof page.frames === 'function' ? page.frames() : []
        let nextDocIndex = boxesByDoc.size
        for (const frame of frames) {
          if (!frame || frame === mainFrame || frame.isDetached()) continue
          const fCdp = await frameSession(frame)
          if (!fCdp) continue
          try {
            const [fSnap, fBox] = await Promise.all([
              fCdp.send('DOMSnapshot.captureSnapshot', snapshotOptions),
              frame.frameElement().then((el) => el?.boundingBox()).catch(() => null),
            ])
            if (!fBox || !contains({ x: 0, y: 0, ...viewport }, fBox)) continue
            const center = {
              x: Math.floor(fBox.x + fBox.width / 2 + mainScrollX),
              y: Math.floor(fBox.y + fBox.height / 2 + mainScrollY),
            }
            const parentHit = await cdp.send('DOM.getNodeForLocation', center)
            const frameId = fSnap.strings?.[fSnap.documents?.[0]?.frameId]
            const owner = frameId && await cdp.send('DOM.getFrameOwner', { frameId })
            if (!owner || parentHit.backendNodeId !== owner.backendNodeId ||
                !boxesByDoc.get(0)?.visibleFrameOwners.has(owner.backendNodeId)) continue
            const baseIdx = nextDocIndex
            const fBoxes = collectLayoutBoxes(fSnap, viewport, fBox, baseIdx)
            for (const [k, v] of fBoxes.entries()) {
              boxesByDoc.set(k, v)
              hitSessions.set(k, {
                client: fCdp,
                x: fBox.x - (fSnap.documents?.[0]?.scrollOffsetX || 0),
                y: fBox.y - (fSnap.documents?.[0]?.scrollOffsetY || 0),
              })
              nextDocIndex = Math.max(nextDocIndex, k + 1)
            }
          } catch {}
        }
        // Build targets only from rendered fragments. The semantic AX tree can
        // change independently of what Chrome actually paints.
        await Promise.all([...boxesByDoc].map(async ([docIndex, doc]) => {
          const { client, x, y } = hitSessions.get(docIndex)
          const hit = async (rect, accepted, fraction = 0.5, ignorePointerEventsNone = false) => {
            const res = await client.send('DOM.getNodeForLocation', {
              x: Math.floor(rect.x - x + rect.width * fraction),
              y: Math.floor(rect.y - y + rect.height / 2),
              ignorePointerEventsNone,
            }).catch(() => null)
            return res && accepted.has(res.backendNodeId)
          }
          const hits = new Map()
          const textVisible = (fragment) => {
            if (!hits.has(fragment)) {
              const owners = new Set([fragment.backend, fragment.parent])
              hits.set(fragment, Promise.all([0.12, 0.5, 0.88].map((at) => hit(fragment.rect, owners, at, true)))
                .then((points) => points.every(Boolean)))
            }
            return hits.get(fragment)
          }
          const filterText = async (fragments) => {
            const checks = await Promise.all(fragments.map(textVisible))
            return fragments.filter((_, i) => checks[i])
          }
          const targets = [...doc.rectByBackend].slice(0, MAX_CANDIDATES)
          const [verified, body] = await Promise.all([
            Promise.all(targets.map(async ([backend, box]) => {
              if (!(await hit(box.rect, box.descendants))) return null
              box.texts = await filterText([...new Set(box.texts)])
              return [backend, box]
            })),
            filterText(doc.body),
          ])
          doc.body = body
          doc.rectByBackend = new Map(verified.filter(Boolean))
        }))
        const observation = projectPaintedControls({
          boxesByDoc,
          viewport,
          observationId: `cdp-${++seq}`,
          idFor: idsForSnapshot(windowId),
          windowId,
        })
        return observation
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
