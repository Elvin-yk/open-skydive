import sharp from 'sharp'
import { setTimeout as delay } from 'node:timers/promises'

const width = 288,
  height = 180

export async function sample(page, check) {
  check()
  const png = await page.screenshot({ type: 'png', scale: 'css', timeout: 12000 })
  check()
  const pixels = await sharp(png).resize(width, height, { fit: 'fill' }).greyscale().raw().toBuffer()
  check()
  return { png, pixels }
}

export async function encode(frame) {
  const {
    data,
    info: { width: w, height: h },
  } = await sharp(frame.png)
    .resize({ width: 1152, height: 720, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 84 })
    .toBuffer({ resolveWithObject: true })
  return { image: 'data:image/jpeg;base64,' + data.toString('base64'), size: { width: w, height: h } }
}

export function changed(before, after, region = [0, 0, 1000, 1000], threshold = 22) {
  const [l, t, r, b] = region
  const left = Math.max(0, Math.min(width - 1, Math.floor((l * width) / 1000))),
    right = Math.max(left + 1, Math.min(width, Math.ceil((r * width) / 1000)))
  const top = Math.max(0, Math.min(height - 1, Math.floor((t * height) / 1000))),
    bottom = Math.max(top + 1, Math.min(height, Math.ceil((b * height) / 1000)))
  let count = 0
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const i = y * width + x
      if (Math.abs(before.pixels[i] - after.pixels[i]) >= threshold) count++
    }
  return count / ((right - left) * (bottom - top))
}

export function boxAround(x, y, rx = 140, ry = 100) {
  return [Math.max(0, x - rx), Math.max(0, y - ry), Math.min(1000, x + rx), Math.min(1000, y + ry)]
}

// Build a compact 1:1 native-sharpness Before (left) | After (right) ROI strip
// around changed pixels + target focus points (~80-85% fewer visual tokens than
// a second full 1152x720 frame while keeping 1:1 pixel fidelity on tiny indicators).
export async function buildRoiComparison(before, after, focusPoints = [], focusRegion) {
  let minX = width,
    minY = height,
    maxX = -1,
    maxY = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x
      if (Math.abs(before.pixels[i] - after.pixels[i]) >= 16) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  const includeNormBox = ([l, t, r, b]) => {
    minX = Math.min(minX, Math.floor((l * width) / 1000))
    maxX = Math.max(maxX, Math.ceil((r * width) / 1000))
    minY = Math.min(minY, Math.floor((t * height) / 1000))
    maxY = Math.max(maxY, Math.ceil((b * height) / 1000))
  }
  if (Array.isArray(focusRegion) && focusRegion.length === 4) includeNormBox(focusRegion)
  for (const pt of focusPoints) {
    if (pt?.x != null && pt?.y != null) includeNormBox(boxAround(pt.x, pt.y, 90, 75))
  }
  if (maxX < minX || maxY < minY) includeNormBox([320, 320, 680, 680])

  const [bImg, aImg] = await Promise.all([
    sharp(before.png).resize({ width: 1152, height: 720, fit: 'inside', withoutEnlargement: true }).toBuffer({ resolveWithObject: true }),
    sharp(after.png).resize({ width: 1152, height: 720, fit: 'inside', withoutEnlargement: true }).toBuffer({ resolveWithObject: true }),
  ])
  const W = aImg.info.width,
    H = aImg.info.height
  if (bImg.info.width !== W || bImg.info.height !== H) return null

  const cx = Math.round((((minX + maxX) / 2) / width) * W)
  const cy = Math.round((((minY + maxY) / 2) / height) * H)
  const rawW = Math.round(((maxX - minX + 1) / width) * W) + 72
  const rawH = Math.round(((maxY - minY + 1) / height) * H) + 64
  const cropW = Math.min(W, Math.max(220, Math.min(420, rawW)))
  const cropH = Math.min(H, Math.max(140, Math.min(260, rawH)))
  const left = Math.max(0, Math.min(W - cropW, Math.round(cx - cropW / 2)))
  const top = Math.max(0, Math.min(H - cropH, Math.round(cy - cropH / 2)))

  const [leftCrop, rightCrop] = await Promise.all([
    sharp(bImg.data).extract({ left, top, width: cropW, height: cropH }).toBuffer(),
    sharp(aImg.data).extract({ left, top, width: cropW, height: cropH }).toBuffer(),
  ])
  const gap = 4
  const strip = await sharp({
    create: { width: cropW * 2 + gap, height: cropH, channels: 3, background: { r: 36, g: 36, b: 36 } },
  })
    .composite([
      { input: leftCrop, left: 0, top: 0 },
      { input: rightCrop, left: cropW + gap, top: 0 },
    ])
    .jpeg({ quality: 82 })
    .toBuffer()

  return {
    image: 'data:image/jpeg;base64,' + strip.toString('base64'),
    pixelBox: [left, top, left + cropW, top + cropH],
    normBox: [
      Math.round((left * 1000) / W),
      Math.round((top * 1000) / H),
      Math.round(((left + cropW) * 1000) / W),
      Math.round(((top + cropH) * 1000) / H),
    ],
  }
}

// Allowing an enabled button to invert or brighten in-place within a batch,
// while rejecting any shifted row, closed dropdown or flat background patch.
export function sameLabel(before, after, x, y) {
  const cx = Math.floor((x * width) / 1000),
    cy = Math.floor((y * height) / 1000)
  if (cx < 7 || cy < 2 || cx >= width - 7 || cy >= height - 2) return false
  let a = 0,
    b = 0,
    aa = 0,
    bb = 0,
    ab = 0,
    n = 0
  for (let r = cy - 2; r <= cy + 2; r++)
    for (let col = cx - 7; col <= cx + 7; col++) {
      const i = r * width + col,
        u = before.pixels[i],
        v = after.pixels[i]
      a += u
      b += v
      aa += u * u
      bb += v * v
      ab += u * v
      n++
    }
  const left = aa - (a * a) / n,
    right = bb - (b * b) / n
  return Math.min(left, right) > n * 95 && Math.abs(ab - (a * b) / n) > 0.98 * Math.sqrt(left * right)
}

// Guard ONLY actions 1..k inside a multi-step batch using target-localized
// regions so unrelated live video/tickers elsewhere on screen do not abort
// valid form batches, while any local layout/dropdown shift halts immediately.
export function batchBoundary(initial, previous, latest, action, anchor) {
  if (changed(initial, latest) > 0.72 || changed(previous, latest) > 0.6) return 'scene'
  if (action.name === 'key' || action.name === 'type') {
    if (!anchor || anchor.x == null) return changed(previous, latest) > 0.35 ? 'scene' : undefined
    return changed(previous, latest, boxAround(anchor.x, anchor.y, 45, 30)) > 0.45 ? 'scene' : undefined
  }
  if (action.name === 'scroll' || action.x == null || action.y == null) return undefined
  const { x, y } = action
  const localDelta = changed(initial, latest, boxAround(x, y, 38, 28), 12)
  if (localDelta <= 0.04) return undefined
  if (action.name === 'click' && sameLabel(initial, latest, x, y)) return undefined
  return 'target'
}

export function createWatch() {
  let rapid = 0
  return async (before, action, sampleFrame, signal) => {
    const start = performance.now()
    let frame = before
    const deadline = start + (action.timeoutMs ?? action.ms ?? 5000)
    const interval = rapid >= 3 ? 2400 : rapid >= 2 ? 1500 : 160
    do {
      await delay(Math.max(1, Math.min(interval, deadline - performance.now())), undefined, { signal })
      frame = await sampleFrame()
      if (action.region && changed(before, frame, action.region) > 0.01) {
        rapid = performance.now() - start < 500 ? rapid + 1 : 0
        return { frame, reason: 'change' }
      }
    } while (performance.now() < deadline)
    rapid = 0
    return { frame, reason: 'timeout' }
  }
}
