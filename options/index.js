
// The top navigation labels (`__MSG_` does not work in HTML, so they are filled in here).
var NAV_LABELS = {
  origins: 'nav_origins',
  settings: 'nav_settings',
  help: 'nav_help',
}

Array.from(document.querySelectorAll('.nav a')).forEach((link) => {
  var key = NAV_LABELS[link.dataset.nav]
  if (key) link.textContent = t(key)
})

var origins = Origins()
var popup = Popup()

m.mount(document.querySelector('main'), {
  view: () => [
    origins.render(),
    popup.options(),
  ]
})

// header menu
document.querySelector('.nav').addEventListener('click', (e) => {
  e.preventDefault()
  // ⚠️ Branch on `data-nav`, **never** on `innerText`: once the text is localised an
  // innerText comparison never holds (in a Chinese UI clicking "Settings" does nothing).
  var link = e.target.closest('a[data-nav]')
  if (!link) return
  var nav = link.dataset.nav

  Array.from(document.querySelectorAll('.nav a')).forEach((item) => {
    item.classList.remove('active')
  })

  if (nav === 'origins') {
    document.querySelector('.m-origins').classList.remove('hidden')
    document.querySelector('.m-settings').classList.add('hidden')
    link.classList.add('active')
  }
  else if (nav === 'settings') {
    document.querySelector('.m-origins').classList.add('hidden')
    document.querySelector('.m-settings').classList.remove('hidden')
    link.classList.add('active')
  }
  else if (nav === 'help') {
    window.location = 'https://github.com/simov/markdown-viewer#table-of-contents'
  }
})
