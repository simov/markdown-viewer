
var Popup = () => {

  var state = {
    compiler: '',
    options: {},
    content: {},
    theme: '',
    themes: {},
    // The theme dropdown list is **not hard-coded here** — the background sends it from
    // `themeSpecs` (`res.themeList`). There used to be a hand-copied array here, and the five
    // new themes were packaged but impossible to select. The options page shares this
    // Popup(), so it had the same problem.
    _themes: [],
    _width: [
      'auto',
      'full',
      'wide',
      'large',
      'medium',
      'small',
      'tiny',
    ],
    raw: false,
    tab: '',
    tabs: ['theme', 'compiler', 'content'],
    compilers: [],
    description: {
      themes: {},
      // The compiler option descriptions come from the background out of `compilerSpecs`; the
      // values are **message keys** (e.g. `compiler_mdit_breaks`) and only get `t()`-ed at
      // render time.
      compiler: {},
    },
    settings: {}
  }

  var events = {
    tab: (e) => {
      // v14 sets `pointer-events: none` on both `.mdc-tab__content` and
      // `.mdc-tab-indicator__content`, so the click target is **always** the
      // <a class="mdc-tab"> itself. Walking back with `closest()` is merely more robust, not
      // required — harmless to keep.
      var tab = e.target.closest('.mdc-tab')
      if (!tab) return false
      state.tab = tab.hash.replace('#tab-', '')
      localStorage.setItem('tab', state.tab)
      return false
    },

    compiler: {
      name: (e) => {
        state.compiler = state.compilers[e.target.selectedIndex]
        chrome.runtime.sendMessage({
          message: 'popup.compiler.name',
          compiler: state.compiler,
        }, () => {
          chrome.runtime.sendMessage({message: 'popup'}, init)
        })
      },
      options: (e) => {
        // The v14 switch is a <button> and the click lands on its track/handle —
        // `e.target` may be a child, so the name has to come from the button itself.
        var name = e.currentTarget.name
        state.options[name] = !state.options[name]
        chrome.runtime.sendMessage({
          message: 'popup.compiler.options',
          compiler: state.compiler,
          options: state.options,
        })
      }
    },

    content: (e) => {
      var name = e.currentTarget.name
      state.content[name] = !state.content[name]
      chrome.runtime.sendMessage({
        message: 'popup.content',
        content: state.content,
      })
    },

    themes: (e) => {
      state.themes.width = state._width[e.target.selectedIndex]
      chrome.runtime.sendMessage({
        message: 'popup.themes',
        themes: state.themes,
      })
    },

    theme: (e) => {
      state.theme = state._themes[e.target.selectedIndex]
      chrome.runtime.sendMessage({
        message: 'popup.theme',
        theme: state.theme
      })
    },

    raw: () => {
      state.raw = !state.raw
      chrome.runtime.sendMessage({
        message: 'popup.raw',
        raw: state.raw
      })
    },

    defaults: () => {
      chrome.runtime.sendMessage({
        message: 'popup.defaults'
      }, () => {
        chrome.runtime.sendMessage({message: 'popup'}, init)
        localStorage.removeItem('tab')
        // v14's MDCTabBar no longer has an `activeTabIndex` property; switching tabs goes
        // through `activateTab()`.
        state._tabs.activateTab(0)
      })
    },

    advanced: () => {
      chrome.runtime.sendMessage({message: 'popup.advanced'})
    }
  }

  var init = (res) => {
    state.compiler = res.compiler
    state.options = res.options
    state.content = res.content
    state.theme = res.theme
    state.themes = res.themes

    state.raw = res.raw
    state.tab = localStorage.getItem('tab') || 'theme'
    state.compilers = res.compilers
    state.description.compiler = res.description
    // The theme list comes from the background out of `themeSpecs` (the single source of truth).
    state._themes = res.themeList || []

    state.settings = res.settings
    document.querySelector('body').classList.add(state.settings.theme)

    m.redraw()
    // The background's reply may arrive later than that 250ms in oncreate — the activation
    // there was then a silent no-op, so it is done again here (`activateCurrentTab` works out
    // whether the index is computable).
    activateCurrentTab()
  }

  chrome.runtime.sendMessage({message: 'popup'}, init)

  /**
   * Activate the current tab.
   *
   * v14's MDCTabBar **no longer has** `activeTabIndex`; switching tabs is only possible with
   * `activateTab(index)`. And **`activateTab(-1)` is a silent no-op** (v14's
   * `indexIsInRange` guard) — no error, but that tab never gets `mdc-tab--active` and never
   * gets its underline.
   *
   * `state.tab` is only settled once the background replies (`init()`), and an MV3 service
   * worker cold start can take more than 250ms — at which point `indexOf` returns -1. So:
   * **do not call it when the index is not computable**, and do it again from `init()` once
   * `state.tab` has arrived.
   */
  var activateCurrentTab = () => {
    if (!state._tabs) return
    var index = state.tabs.indexOf(state.tab)
    if (index < 0) return
    state._tabs.activateTab(index)
  }

  var oncreate = {
    ripple: (vnode) => {
      mdc.ripple.MDCRipple.attachTo(vnode.dom)
    },
    tabs: (vnode) => {
      state._tabs = mdc.tabs.MDCTabBar.attachTo(vnode.dom)
      // The background may not have replied yet — `init()` calls this again, once `state.tab`
      // is settled.
      setTimeout(activateCurrentTab, 250)
    }
  }

  var onupdate = (tab, key) => (vnode) => {
    var value = tab === 'compiler' ? state.options[key]
      : tab === 'content' ? state.content[key]
      : null

    if (vnode.dom.classList.contains('is-checked') !== value) {
      vnode.dom.classList.toggle('is-checked')
    }
  }

  var render = () =>
    m('#popup',
      // raw
      m('button.mdc-button mdc-button--raised m-button', {
        oncreate: oncreate.ripple,
        onclick: events.raw
        },
        t(state.raw ? 'popup_html' : 'popup_markdown')
      ),
      // defaults
      m('button.mdc-button mdc-button--raised m-button', {
        oncreate: oncreate.ripple,
        onclick: events.defaults
        },
        t('popup_defaults')
      ),

      // tabs
      //
      // v14's DOM contract (measured from node_modules/@material/tab-bar's constants.js):
      // root .mdc-tab-bar → .mdc-tab-scroller → .mdc-tab-scroller__scroll-area
      // → .mdc-tab-scroller__scroll-content → .mdc-tab.
      // Each tab must contain .mdc-tab__content and .mdc-tab-indicator
      // (and the indicator in turn .mdc-tab-indicator__content).
      // Without the scroller, MDCTabBar throws when switching tabs — it calls
      // tabScroller.scrollTo().
      m('nav.mdc-tab-bar m-tabs', {
        // v14's tab bar root needs role="tablist" and every tab needs role="tab"
        // (see node_modules/@material/tab-bar/README.md).
        attrs: {role: 'tablist'},
        oncreate: oncreate.tabs,
        onclick: events.tab
        },
        m('.mdc-tab-scroller',
          m('.mdc-tab-scroller__scroll-area',
            m('.mdc-tab-scroller__scroll-content',
              state.tabs.map((tab) =>
              m('a.mdc-tab', {
                href: '#tab-' + tab,
                role: 'tab',
                },
                m('.mdc-tab__content',
                  m('.mdc-tab__text-label', t('tab_' + tab))
                ),
                m('.mdc-tab-indicator',
                  m('.mdc-tab-indicator__content.mdc-tab-indicator__content--underline')
                ),
                m('.mdc-tab__ripple')
              ))
            )
          )
        )
      ),
      m('.m-panels',
        // theme
        m('.m-panel', {
          class: state.tab === 'theme' ? 'is-active' : ''
          },
          m('select.mdc-elevation--z2 m-select', {
            onchange: events.theme
            },
            state._themes.map((theme) =>
              m('option', {selected: state.theme === theme}, theme)
            )
          ),
          m('select.mdc-elevation--z2 m-select', {
            onchange: events.themes
            },
            state._width.map((width) =>
              m('option', {
                selected: state.themes.width === width,
              }, width)
            )
          ),
        ),
        // compiler
        m('.m-panel', {
          class: state.tab === 'compiler' ? 'is-active' : ''
          },
          m('select.mdc-elevation--z2 m-select', {
            onchange: events.compiler.name
            },
            state.compilers.map((name) =>
              m('option', {selected: state.compiler === name}, name)
            )
          ),
          m('.scroll', {
            class: Object.keys(state.options)
              .filter((key) => typeof state.options[key] === 'boolean')
              .length > 8
              ? 'max' : ''
            },
            Object.keys(state.options)
            .filter((key) => typeof state.options[key] === 'boolean')
            .map((key) =>
              m('span.m-switch', {
                onupdate: onupdate('compiler', key),
                title: t(state.description.compiler[key])
                },
                m('button.mdc-switch', {
                  type: 'button',
                  role: 'switch',
                  name: key,
                  'aria-checked': state.options[key] ? 'true' : 'false',
                  class: state.options[key] ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                  onclick: events.compiler.options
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
                m('span.mdc-switch-label', key)
              )
            )
          )
        ),
        // content
        m('.m-panel', {
          class: state.tab === 'content' ? 'is-active' : ''
          },
          m('.scroll', Object.keys(state.content).map((key) =>
            m('span.m-switch', {
              onupdate: onupdate('content', key),
              title: t('content_' + key)
              },
              m('button.mdc-switch', {
                type: 'button',
                role: 'switch',
                name: key,
                'aria-checked': state.content[key] ? 'true' : 'false',
                class: state.content[key] ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                onclick: events.content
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
              m('span.mdc-switch-label', key)
            ))
          )
        )
      ),

      // advanced options
      m('button.mdc-button mdc-button--raised m-button', {
        oncreate: oncreate.ripple,
        onclick: events.advanced
        },
        t('popup_advanced')
      )
    )

  var options = () =>
    m('.row m-settings hidden',
      m('.col-xxl-4.col-xl-4.col-lg-6.col-md-6.col-sm-12',
        m('h3', t('section_theme')),
        m('.bs-callout m-theme',
          m('.row',
            m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
              m('span.m-label',
                t('label_content_theme')
              )
            ),
            m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
              m('select.mdc-elevation--z2 m-select', {
                onchange: events.theme
                },
                state._themes.map((theme) =>
                  m('option', {selected: state.theme === theme}, theme)
                )
              )
            ),
          ),
          m('.row',
            m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
              m('span.m-label',
                t('label_content_width')
              )
            ),
            m('.col-xxl-6.col-xl-6.col-lg-6.col-md-6.col-sm-12',
              m('select.mdc-elevation--z2 m-select', {
                onchange: events.themes
                },
                state._width.map((width) =>
                  m('option', {
                    selected: state.themes.width === width,
                  }, width)
                )
              )
            ),
          ),
          settings.render()
        ),
        state.theme === 'custom' &&
        custom.render()
      ),

      m('.col-xxl-4.col-xl-4.col-lg-6.col-md-6.col-sm-12',
        m('h3', t('section_compiler')),
        m('.bs-callout m-compiler',
          m('select.mdc-elevation--z2 m-select', {
            onchange: events.compiler.name
            },
            state.compilers.map((name) =>
              m('option', {selected: state.compiler === name}, name)
            )
          ),
          m('.scroll', {
            class: Object.keys(state.options)
              .filter((key) => typeof state.options[key] === 'boolean')
              .length > 8
              ? 'max' : ''
            },
            Object.keys(state.options)
            .filter((key) => typeof state.options[key] === 'boolean')
            .map((key) =>
              m('span.m-switch', {
                onupdate: onupdate('compiler', key),
                title: t(state.description.compiler[key])
                },
                m('button.mdc-switch', {
                  type: 'button',
                  role: 'switch',
                  name: key,
                  'aria-checked': state.options[key] ? 'true' : 'false',
                  class: state.options[key] ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                  onclick: events.compiler.options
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
                m('span.mdc-switch-label', key)
              )
            )
          )
        ),
      ),

      m('.col-xxl-4.col-xl-4.col-lg-6.col-md-6.col-sm-12',
        m('h3', t('section_content')),
        m('.bs-callout m-content',
          m('.scroll', Object.keys(state.content).map((key) =>
            m('span.m-switch', {
              onupdate: onupdate('content', key),
              title: t('content_' + key)
              },
              m('button.mdc-switch', {
                type: 'button',
                role: 'switch',
                name: key,
                'aria-checked': state.content[key] ? 'true' : 'false',
                class: state.content[key] ? 'mdc-switch--selected' : 'mdc-switch--unselected',
                onclick: events.content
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
              m('span.mdc-switch-label', key)
            ))
          )
        ),
      ),
    )

  return {state, render, options}
}

if (document.querySelector('.is-popup')) {
  var popup = Popup()
  m.mount(document.querySelector('body'), {
    view: (vnode) => popup.render()
  })
}
else {
  var settings = Settings()
  var custom = Custom()
}
