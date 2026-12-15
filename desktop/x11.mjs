import koffi from 'koffi'
import { delay } from '../src/actions.mjs'

const keyNames = {
  primary: 'Control_L',
  shift: 'Shift_L',
  enter: 'Return',
  tab: 'Tab',
  escape: 'Escape',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  home: 'Home',
  end: 'End',
  left: 'Left',
  right: 'Right',
  up: 'Up',
  down: 'Down',
  pageup: 'Page_Up',
  pagedown: 'Page_Down',
}

// All X coordinates here are physical pixels. The driver converts Electron DIPs
// at the boundary. This backend intentionally supports one X screen only.
export function openX11({ clipboard }, display) {
  if (!process.env.DISPLAY || process.env.XDG_SESSION_TYPE === 'wayland') throw Error('桌面控制需要 X11 会话')
  const x = koffi.load('libX11.so.6')
  const test = koffi.load('libXtst.so.6')
  const open = x.func('void *XOpenDisplay(const char *)')
  const close = x.func('int XCloseDisplay(void *)')
  const sync = x.func('int XSync(void *, int)')
  const symbol = x.func('unsigned long XStringToKeysym(const char *)')
  const code = x.func('unsigned char XKeysymToKeycode(void *, unsigned long)')
  const pointer = x.func(
    'int XQueryPointer(void *, unsigned long, _Out_ unsigned long *, _Out_ unsigned long *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ int *, _Out_ unsigned int *)',
  )
  const keymap = x.func('int XQueryKeymap(void *, void *)')
  const rootWindow = x.func('unsigned long XDefaultRootWindow(void *)')
  const getFocus = x.func('int XGetInputFocus(void *, _Out_ unsigned long *, _Out_ int *)')
  const setFocus = x.func('int XSetInputFocus(void *, unsigned long, int, unsigned long)')
  const internAtom = x.func('unsigned long XInternAtom(void *, const char *, int)')
  const selectionOwner = x.func('unsigned long XGetSelectionOwner(void *, unsigned long)')
  const move = test.func('int XTestFakeMotionEvent(void *, int, int, int, unsigned long)')
  const button = test.func('int XTestFakeButtonEvent(void *, unsigned int, int, unsigned long)')
  const keyboard = test.func('int XTestFakeKeyEvent(void *, unsigned int, int, unsigned long)')
  const connection = open(null)
  if (!connection) throw Error('无法连接 X11 显示器')
  const root = rootWindow(connection)
  const scanCode = (name) => code(connection, symbol(keyNames[name] ?? name))
  const escape = scanCode('escape')
  const flush = () => sync(connection, 0)
  const scale = display.scaleFactor
  const cmAtom = internAtom(connection, '_NET_WM_CM_S0', 0)
  const composited = cmAtom ? Boolean(selectionOwner(connection, cmAtom)) : false
  function key(name) {
    const codes = name.split('+').map(scanCode)
    if (codes.some((c) => !c)) throw Error('当前键盘布局不支持此快捷键')
    try {
      for (const c of codes) keyboard(connection, c, 1, 0)
    } finally {
      for (const c of codes.reverse()) keyboard(connection, c, 0, 0)
      flush()
    }
  }
  return {
    composited,
    close: () => close(connection),
    foreground() {
      const id = [0]
      getFocus(connection, id, [0])
      return id[0] > 1 ? id[0] : null
    },
    activate(id) {
      setFocus(connection, id, 2, 0)
      flush()
    },
    sample() {
      const buttons = [0],
        px = [0],
        py = [0]
      pointer(connection, root, [0], [0], px, py, [0], [0], buttons)
      // Never return, retain or log typed keys. Only active input and Esc matter.
      const bits = Buffer.alloc(32)
      keymap(connection, bits)
      const esc = Boolean(bits[escape >> 3] & (1 << (escape & 7)))
      return {
        x: Math.round(px[0] / scale),
        y: Math.round(py[0] / scale),
        esc,
        typing: bits.some((v) => v !== 0),
        buttons: (buttons[0] >> 8) & 31,
      }
    },
    move(pos) {
      move(connection, -1, Math.round(pos.x * scale), Math.round(pos.y * scale), 0)
      flush()
    },
    button(which, down) {
      button(connection, which === 'right' ? 3 : 1, Number(down), 0)
      flush()
    },
    wheel(dy) {
      for (let i = 0; i < Math.max(1, Math.round(Math.abs(dy) / 90)); i++) {
        button(connection, dy > 0 ? 5 : 4, 1, 0)
        button(connection, dy > 0 ? 5 : 4, 0, 0)
      }
      flush()
    },
    key,
    async type(text, signal) {
      // XTest has no Unicode input method. Don't destroy images, HTML or files.
      const formats = (await clipboard.read()).flatMap((item) => item.types)
      if (formats.some((f) => !/^text\/plain\b/i.test(f))) {
        throw Error('剪贴板里有非纯文本数据。为避免覆盖，本次输入已取消。')
      }
      const previous = await clipboard.readText()
      signal.throwIfAborted()
      await clipboard.writeText(text)
      try {
        signal.throwIfAborted()
        key('primary+v')
        await delay(170, signal)
      } finally {
        if ((await clipboard.readText()) === text) {
          if (previous) await clipboard.writeText(previous)
          else clipboard.clear()
        }
      }
    },
  }
}
