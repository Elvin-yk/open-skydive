const fields = (v, keys) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => keys.includes(k))
const keys =
  'enter tab shift+tab space backspace delete left right up down home end pageup pagedown primary+a primary+z primary+s primary+tab'.split(
    ' ',
  )
const coordinate = (n) => Number.isInteger(n) && n >= 0 && n <= 1000
export function validAction(a) {
  switch (a?.name) {
    case 'click':
    case 'circle':
      return (
        fields(a, ['name', 'x', 'y', 'delayMs']) &&
        coordinate(a.x) &&
        coordinate(a.y) &&
        (a.delayMs === undefined ||
          (a.name === 'click' && Number.isInteger(a.delayMs) && a.delayMs >= 1 && a.delayMs <= 3000))
      )
    case 'label':
    case 'type':
      return fields(a, ['name', 'text']) && typeof a.text === 'string' && /^[^"\r\n]{1,240}$/.test(a.text)
    case 'key':
      return fields(a, ['name', 'key']) && keys.includes(a.key)
    case 'copy':
    case 'paste':
    case 'cycle':
      return fields(a, ['name'])
    default:
      return false
  }
}
const image = (value) => typeof value === 'string' && /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(value)
export function allowed(input) {
  return (
    fields(input, ['goal', 'image', 'reference', 'history', 'source']) &&
    typeof input.goal === 'string' &&
    image(input.image) &&
    (input.reference === undefined ||
      image(input.reference) ||
      (Array.isArray(input.reference) &&
        input.reference.length >= 2 &&
        input.reference.length <= 8 &&
        input.reference.every(image))) &&
    Array.isArray(input.history) &&
    input.history.every(
      (h) => fields(h, ['action', 'receipt']) && validAction(h.action) && typeof h.receipt === 'string',
    ) &&
    (input.source === undefined ||
      (input.reference === undefined &&
        image(input.source) &&
        input.history.some((h) => h.action.name === 'copy' && h.receipt === 'Copied')))
  )
}
