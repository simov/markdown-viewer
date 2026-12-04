
var Origins = () => {
  var defaults = {
    // storage
    origins: {},
    match: '',
    // UI
    host: '',
    timeout: null,
    file: true,
    error: '',
    // chrome
    permissions: {},
  }

  var state = Object.assign({}, defaults)

  chrome.extension.isAllowedFileSchemeAccess((isAllowedAccess) => {
    state.file = /Firefox/.test(navigator.userAgent)
      ? true // ff: `Allow access to file URLs` option isn't available
      : isAllowedAccess
    m.redraw()
  })

  chrome.runtime.sendMessage({message: 'options.origins'}, (res) => {
    Object.assign(state, {file: state.file}, res)
    chrome.permissions.getAll(({origins}) => {
      state.permissions = origins.reduce((all, origin) =>
        (all[origin.replace(/(.*)\/\*$/, '$1')] = true, all), {})
      m.redraw()
    })
  })

  var events = {
    file: () => {
      chrome.tabs.create({url: `chrome://extensions/?id=${chrome.runtime.id}`})
    },

    host: (e) => {
      state.scheme = e.target.value.replace(/(.*):\/\/.*/i, '$1')
      state.domain = e.target.value.replace(/.*:\/\/([^/]+).*/i, '$1')
      state.host = e.target.value
    },

    add: (all) => () => {
      if (!all && !state.host && !['https', 'http', '*'].includes(state.scheme)) {
        return
      }
      var origin = all ? '*://*' : `${state.scheme}://${state.domain}`
      if (/Firefox/.test(navigator.userAgent) && /:\d{2,4}/.test(origin)) {
        origin = origin.replace(/(:\d{2,4})/, '')
      }
      chrome.permissions.request({origins: [`${origin}/*`]}, (granted) => {
        if (granted) {
          chrome.runtime.sendMessage({message: 'origin.add', origin})
          state.origins[origin] = {
            header: true,
            path: true,
            match: state.match,
          }
          state.host = ''
          state.permissions[origin] = true
          state.error = ''
          m.redraw()
        }
      })
    },

    remove: (origin) => () => {
      // **Update storage → then revoke the permission → then redraw** (upstream #287).
      // The old implementation revoked first: when it could not (or the permission was never
      // granted) the callback got false and the whole if block was skipped — the origin stayed
      // in the list and the button looked completely dead.
      // The background now does it in the "storage → permission" order and answers with the
      // result; here the list is redrawn and feedback shown either way.
      chrome.runtime.sendMessage({message: 'origin.remove', origin}, (res) => {
        var error = res && res.error ? res.error : ''
        if (!res) {
          // No reply = we do not know whether it was removed. That must not count as success —
          // the origin would vanish from the list while it may still be in storage.
          error = t('origins_remove_failed')
        }
        delete state.origins[origin]
        delete state.permissions[origin]
        state.error = error
        m.redraw()
      })
    },

    refresh: (origin) => () => {
      chrome.permissions.request({origins: [`${origin}/*`]}, (granted) => {
        if (granted) {
          state.permissions[origin] = true
          m.redraw()
        }
      })
    },

    header: (origin) => () => {
      state.origins[origin].header = !state.origins[origin].header
      var {header, path, match} = state.origins[origin]
      chrome.runtime.sendMessage({
        message: 'origin.update',
        origin,
        options: {header, path, match},
      })
    },

    path: (origin) => () => {
      state.origins[origin].path = !state.origins[origin].path
      var {header, path, match} = state.origins[origin]
      chrome.runtime.sendMessage({
        message: 'origin.update',
        origin,
        options: {header, path, match},
      })
    },

    match: (origin) => (e) => {
      state.origins[origin].match = e.target.value
      clearTimeout(state.timeout)
      state.timeout = setTimeout(() => {
        var {header, path, match} = state.origins[origin]
        chrome.runtime.sendMessage({
          message: 'origin.update',
          origin,
          options: {header, path, match},
        })
      }, 750)
    },
  }

  var oncreate = {
    ripple: (vnode) => {
      mdc.ripple.MDCRipple.attachTo(vnode.dom)
    },
    textfield: (vnode) => {
      mdc.textfield.MDCTextField.attachTo(vnode.dom)
    }
  }

  var onupdate = {
    header: (origin) => (vnode) => {
      if (vnode.dom.classList.contains('is-checked') !== state.origins[origin].header) {
        vnode.dom.classList.toggle('is-checked')
      }
    },
    path: (origin) => (vnode) => {
      if (vnode.dom.classList.contains('is-checked') !== state.origins[origin].path) {
        vnode.dom.classList.toggle('is-checked')
      }
    }
  }

  var render = () =>
    m('.m-origins',

      // error feedback (e.g. the host permission could not be revoked)
      state.error &&
      m('.row',
        m('.col-12',
          m('span.m-label.m-error', state.error)
        )
      ),

      // file access
      m('.row',
        m('.col-xxl-10.col-xl-10.col-lg-9.col-md-8.col-sm-12',
          m('h3', t('origins_file_access')),
        ),
        m('.col-xxl-2.col-xl-2.col-lg-3.col-md-4.col-sm-12',
          // file access is disabled
          (!state.file || null) &&
          m('button.mdc-button mdc-button--raised m-button m-btn-file', {
            oncreate: oncreate.ripple,
            onclick: events.file
            },
            t('origins_allow_access')
          )
        ),
      ),
      ...Object.keys(state.origins)
        .filter((origin) => origin === 'file://' && state.file)
        .map(callout),

      // site access
      m('.row',
        m('.col-xxl-10.col-xl-10.col-lg-10.col-md-9.col-sm-8',
          m('h3', t('origins_site_access')),
        ),
        (!Object.keys(state.origins).includes('*://*') || null) &&
        m('.col-xxl-2.col-xl-2.col-lg-2.col-md-3.col-sm-4',
          m('button.mdc-button mdc-button--raised m-button m-btn-all', {
            oncreate: oncreate.ripple,
            onclick: events.add(true)
            },
            t('origins_allow_all')
          ),
        ),
      ),

      // add origin
      m('.bs-callout m-box-add',
        m('.row',
          m('.col-xxl-11.col-xl-11.col-lg-10.col-md-10.col-sm-12',
            m('.mdc-text-field m-textfield', {
              oncreate: oncreate.textfield,
              },
              m('input.mdc-text-field__input', {
                type: 'text',
                value: state.host,
                onchange: events.host,
                placeholder: t('origins_placeholder')
              }),
              m('.mdc-line-ripple')
            ),
          ),
          m('.col-xxl-1.col-xl-1.col-lg-2.col-md-2.col-sm-12',
            m('button.mdc-button mdc-button--raised m-button m-btn-add', {
              oncreate: oncreate.ripple,
              onclick: events.add()
              },
              t('origins_add')
            ),
          )
        )
      ),

      // allowed origins
      ...Object.keys(state.origins)
        .filter((origin) => origin !== 'file://')
        .sort((a, b) => a < b ? 1 : a > b ? -1 : 0)
        .map(callout)
    )

  var callout = (origin) =>
    m('.bs-callout', {class: !state.permissions[origin] ? 'm-box-refresh' : undefined},
      // origin
      m('.row',
        m('.col-xxl-8.col-xl-8.col-lg-8.col-md-7.col-sm-12 m-overflow', m('span.m-origin', origin)),
        m('.col-xxl-4.col-xl-4.col-lg-4.col-md-5.col-sm-12',
          // remove
          (origin !== 'file://' || null) &&
          m('button.mdc-button mdc-button--raised m-button m-btn-remove', {
            oncreate: oncreate.ripple,
            onclick: events.remove(origin)
            },
            t('origins_remove')
          ),
          // refresh
          (!state.permissions[origin] || null) &&
          m('button.mdc-button mdc-button--raised m-button m-btn-refresh', {
            oncreate: oncreate.ripple,
            onclick: events.refresh(origin)
            },
            t('origins_refresh')
          )
        )
      ),
      // header detection
      m('.row',
        m('.col-sm-12',
          m('.overflow',
            m('span.m-switch', {
              onupdate: onupdate.header,
              title: t('origins_toggle_header')
              },
              m('button.mdc-switch', {
                type: 'button',
                role: 'switch',
                'aria-checked': state.origins[origin].header ? 'true' : 'false',
                class: state.origins[origin].header ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                onclick: events.header(origin)
                },
                m('.mdc-switch__track'),
                m('.mdc-switch__handle-track',
                  m('.mdc-switch__handle',
                    m('.mdc-switch__shadow', m('.mdc-elevation-overlay')),
                    m('.mdc-switch__ripple'),
                    m('.mdc-switch__icons',
                      m('svg.mdc-switch__icon.mdc-switch__icon--on', {viewBox: '0 0 24 24'},
                        m('path', {d: 'M19.69,5.23L8.96,15.96l-4.23-4.23L2.96,13.5l6,6L21.46,7L19.69,5.23z'})
                      ),
                      m('svg.mdc-switch__icon.mdc-switch__icon--off', {viewBox: '0 0 24 24'},
                        m('path', {d: 'M20 13H4v-2h16v2z'})
                      )
                    )
                  )
                ),
                m('.mdc-switch__focus-ring-wrapper', m('.mdc-switch__focus-ring'))
              ),
              m('span.mdc-switch-label',
                t('origins_content_type'),
                m('span', 'text/markdown'),
                ', ',
                m('span', 'text/x-markdown'),
                ', ',
                m('span', 'text/plain'),
              )
            ),
          )
        )
      ),
      // path matching regexp
      m('.row',
        m('.col-sm-12',
          m('.overflow',
            m('span.m-switch', {
              onupdate: onupdate.path,
              title: t('origins_toggle_path')
              },
              m('button.mdc-switch', {
                type: 'button',
                role: 'switch',
                'aria-checked': state.origins[origin].path ? 'true' : 'false',
                class: state.origins[origin].path ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                onclick: events.path(origin)
                },
                m('.mdc-switch__track'),
                m('.mdc-switch__handle-track',
                  m('.mdc-switch__handle',
                    m('.mdc-switch__shadow', m('.mdc-elevation-overlay')),
                    m('.mdc-switch__ripple'),
                    m('.mdc-switch__icons',
                      m('svg.mdc-switch__icon.mdc-switch__icon--on', {viewBox: '0 0 24 24'},
                        m('path', {d: 'M19.69,5.23L8.96,15.96l-4.23-4.23L2.96,13.5l6,6L21.46,7L19.69,5.23z'})
                      ),
                      m('svg.mdc-switch__icon.mdc-switch__icon--off', {viewBox: '0 0 24 24'},
                        m('path', {d: 'M20 13H4v-2h16v2z'})
                      )
                    )
                  )
                ),
                m('.mdc-switch__focus-ring-wrapper', m('.mdc-switch__focus-ring'))
              ),
              m('span.mdc-switch-label',
                t('origins_path_regexp')
              )
            ),
            m('.mdc-text-field m-textfield', {
              oncreate: oncreate.textfield
              },
              m('input.mdc-text-field__input', {
                type: 'text',
                onkeyup: events.match(origin),
                value: state.origins[origin].match,
              }),
              m('.mdc-line-ripple')
            )
          )
        )
      )
    )

  return {state, render}
}
