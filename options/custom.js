
var Custom = () => {
  var defaults = {
    theme: '',
    color: 'auto',
    _colors: ['auto', 'light', 'dark'],
    error: '',
  }

  var state = Object.assign({}, defaults)

  chrome.runtime.sendMessage({message: 'custom.get'}, (res) => {
    Object.assign(state, res)
    m.redraw()
  })

  var events = {
    file: (e) => {
      document.querySelector('input[type=file]').click()
    },
    theme: (e) => {
      var file = e.target.files[0]
      if (file) {
        var minified
        var reader = new FileReader()
        reader.readAsText(file, 'UTF-8')
        reader.onload = (e) => {
          minified = csso.minify(e.target.result).css
          chrome.runtime.sendMessage({
            message: 'custom.set',
            custom: {
              theme: minified,
              color: state.color,
            },
          }, (res) => {
            // res may be undefined — the message channel closed before a reply (the background
            // did not answer). That must **not** count as a successful save: the theme was not
            // stored, yet the UI would show "saved" (upstream #300).
            var error = res && res.error ? res.error : ''
            if (!res) {
              error = t('custom_save_failed')
            }
            if (error) {
              state.error = error
            }
            else {
              state.theme = minified
              state.error = ''
            }
            m.redraw()
          })
        }
      }
    },
    remove: (e) => {
      state.theme = ''
      state.error = ''
      chrome.runtime.sendMessage({
        message: 'custom.set',
        custom: {
          theme: state.theme,
          color: state.color,
        },
      })
      m.redraw()
    },
    color: (e) => {
      state.color = state._colors[e.target.selectedIndex]
      chrome.runtime.sendMessage({
        message: 'custom.set',
        custom: {
          theme: state.theme,
          color: state.color,
        },
      })
    }
  }

  var oncreate = {
    ripple: (vnode) => {
      mdc.ripple.MDCRipple.attachTo(vnode.dom)
    }
  }

  var onupdate = {}

  var render = () => [
    m('.bs-callout m-custom',
      state.error &&
      m('.row',
        m('.col-12',
          m('span.m-label.m-error', state.error)
        )
      ),
      m('.row',
        m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
          m('span.m-label',
            t('custom_theme')
          )
        ),
        m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
          m('input', {
            type: 'file',
            accept: '.css',
            onchange: events.theme,
            oncancel: events.theme,
          }),
          m('button.mdc-button mdc-button--raised m-button', {
            oncreate: oncreate.ripple,
            onclick: events.file
            },
            t(!state.theme ? 'custom_add' : 'custom_update')
          ),
          state.theme &&
          m('button.mdc-button mdc-button--raised m-button', {
            oncreate: oncreate.ripple,
            onclick: events.remove
            },
            t('custom_remove')
          ),
        ),
      ),
      state.theme &&
      m('.row',
        m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
          m('span.m-label',
            t('custom_color_scheme')
          )
        ),
        m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
          m('select.mdc-elevation--z2 m-select', {
            onchange: events.color
            },
            state._colors.map((color) =>
              m('option', {
                selected: state.color === color,
              }, color)
            )
          )
        ),
      ),
    )
  ]

  return {state, render}
}
