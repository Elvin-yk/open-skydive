const search = document.querySelector('#search')
function filter() {
  const people = ['Ari Vega', 'Mina Lane', 'Tao Kim', 'Mina Park']
  document
    .querySelector('#list')
    .replaceChildren(
      ...people
        .filter((name) => name.toLowerCase().includes(search.value.toLowerCase()))
        .map((name) => Object.assign(document.createElement('div'), { textContent: name })),
    )
}
search.oninput = filter
filter()

const form = document.querySelector('form')
form.onsubmit = (event) => {
  event.preventDefault()
  const drafts = JSON.parse(localStorage.getItem('drafts') || '[]')
  drafts.push(Object.fromEntries(new FormData(form)))
  localStorage.setItem('drafts', JSON.stringify(drafts))
  form.querySelector('output').textContent = 'Saved locally'
}
for (const id of ['archive', 'send', 'delete']) {
  document.getElementById(id).onclick = () => {
    localStorage.setItem(id, 'yes')
    form.querySelector('output').textContent = id
  }
}
