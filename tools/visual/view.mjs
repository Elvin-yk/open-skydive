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
