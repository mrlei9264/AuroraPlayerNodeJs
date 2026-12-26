import React from 'react'
import { createRoot } from 'react-dom/client'
import { defineMpvVideoElement } from 'electron-mpv-video/renderer'
import App from './App'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/noto-sans-sc'
import './styles/tokens.css'
import './styles/base.css'
import './styles/startup.css'
import './styles/pages.css'
import './styles/player.css'
import './styles/theme-accent.css'
import './styles/library.css'
import './styles/theme-tahoe.css'
import './styles/tahoe-optics.css'
import './styles/window-controls.css'
import './styles/cinema-chrome.css'
import './styles/cinema-home.css'
import './styles/network-browser.css'
import './styles/tooltip.css'
import '@glass-sdk/liquid-glass/styles.css'
import './styles/liquid-glass.css'
import './styles/workspaces.css'
import './styles/notifications.css'
import './styles/tools.css'

defineMpvVideoElement()

// A registered custom element cannot be redefined by a hot module update.
if (import.meta.hot) {
  import.meta.hot.accept('electron-mpv-video/renderer', () => window.location.reload())
}

const container = document.getElementById('root')
if (container) {
  createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}
