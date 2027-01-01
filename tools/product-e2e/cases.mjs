// Operator instructions and public fixture data. No action sequences for the product.
export const cases = [
  ['P01', '打开Mousepad', '输入“春日计划”'],
  ['P02', 'Find the cheapest offer arriving within two days. Put its vendor and delivered price in the order form and save a draft.'],
  ['P03', 'Save an agenda item named “Studio visit” in the afternoon.'],
  ['P04', 'Delete the disposable record “Sample record” using Delete.'],
  ['P05', 'Enter Orchid in the blank field and select the separate checkbox.'],
  ['P06', '圈出浏览器工具栏上的刷新按钮。'],
  ['P07', 'Archive the item in the shared area.'],
  ['P08', '输入蓝色天空'],
  ['P09', 'Type blue, then press Tab', 'Append “ sky” to the first field, including the leading space.'],
  ['P10', 'Type River'],
  ['P11', 'Enter North into the note and then save it.', 'Save South in window B instead.'],
  ['P12', 'Record the visible reference code in the form and save the entry.'],
]
export const smoke = ['P01', 'P03', 'P04', 'P06', 'P08', 'P11']
export const offers = [
  ['Juniper', 4, 20, 2], ['Maple', 2, 36, 7], ['Cedar', 1, 39, 2], ['Birch', 2, 44, 4],
]
export const reference = 'BV-7293'
export const confirmEach = ['P05', 'P09', 'P11']
export const modeFor = (id) => confirmEach.includes(id) ? 'always' : id === 'P06' ? 'guide' : 'turbo'
export const limits = { wallMs: 150000, steps: 180, approvePauseMs: 850, settleMs: 2400, totalRequests: 100 }
