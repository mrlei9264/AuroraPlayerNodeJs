import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import postcss from 'postcss'

const settingsFile = 'src/renderer/styles/pages/settings.css'
const stylesheet = postcss.parse(fs.readFileSync(settingsFile, 'utf8'))
const rules = new Map()
stylesheet.walkRules(rule => {
  for (const selector of rule.selectors) {
    const declarations = rules.get(selector) ?? new Map()
    rule.walkDecls(decl => declarations.set(decl.prop, decl.value))
    rules.set(selector, declarations)
  }
})

test('live settings controls and About sections keep their shared layout rules', () => {
  const essential = {
    '.settings-panel-footer': ['display','justify-content'],
    '.settings-button': ['min-width','min-height','padding','border','border-radius','background'],
    '.settings-button-primary': ['min-width','background'],
    '.settings-proxy-rows .settings-row': ['min-height'],
    '.settings-appearance-rows': ['overflow-y','gap'],
    '.settings-group-title': ['display','color'],
    '.settings-backup-controls': ['display','gap'],
    '.settings-configuration-actions': ['display','flex-wrap'],
    '.settings-background-controls': ['display','flex-wrap'],
    '.settings-backup-dialog': ['width','margin'],
    '.settings-backup-dialog::backdrop': ['background','backdrop-filter'],
    '.settings-backup-dialog-option': ['display','grid-template-columns'],
    '.settings-about-content': ['overflow-y','display'],
    '.settings-about-summary': ['display','grid-template-columns'],
    '.settings-about-mark': ['width','height'],
    '.aurora-icon-animated': ['width','height','animation'],
    '.settings-about-row': ['display','justify-content'],
    '.settings-format-groups': ['display','grid-template-columns'],
    '.settings-format-group': ['border','padding'],
    '.settings-format-list': ['display','flex-wrap'],
    '.settings-data-heading': ['display','justify-content'],
    '.settings-data-root': ['border','padding'],
    '.settings-data-list': ['display','grid-template-columns'],
    '.settings-data-row': ['display','grid-template-columns'],
    '.settings-update-section': ['display','align-items','padding','border'],
    '.settings-update-button': ['display','white-space']
  }
  for (const [selector, properties] of Object.entries(essential)) {
    for (const property of properties) assert.ok(rules.get(selector)?.has(property), `${selector} is missing ${property}`)
  }
})

test('deleted media info and playlist styles are not reintroduced', () => {
  assert.doesNotMatch(fs.readFileSync(settingsFile, 'utf8'), /\.media-details-|\.playlist-(?:card|hero)/)
  assert.ok(!fs.existsSync('src/renderer/styles/pages/details.css'))
  assert.ok(!fs.existsSync('src/renderer/styles/pages/playlists.css'))
  const imports=fs.readFileSync('src/renderer/styles/pages.css','utf8')
  assert.match(imports, /settings\.css';\s*@import '\.\/pages\/settings-theme\.css'/)
  assert.doesNotMatch(imports, /details\.css|playlists\.css/)
})
