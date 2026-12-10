import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import { MANUAL_UPDATE_INSTRUCTIONS } from '../../src/types/manual-update'

interface ApplicationMenuOptions {
  /** Opens vizmaster.app so the member downloads and replaces VizApp by hand. */
  getLatest(): void
  closeWindow(): void
  /** Chrome only: opens the People & Rooms pane (loopback webview window). */
  openPeople?(): void
  platform?: NodeJS.Platform
  appName?: string
}

export function buildApplicationMenuTemplate(options: ApplicationMenuOptions): MenuItemConstructorOptions[] {
  const platform = options.platform ?? process.platform
  const appName = options.appName ?? app.name
  const peopleMenu: MenuItemConstructorOptions = {
    label: 'People',
    submenu: [{
      label: 'People & Rooms',
      accelerator: 'CommandOrControl+Shift+O',
      enabled: options.openPeople !== undefined,
      click: () => options.openPeople?.(),
    }],
  }
  const standardMenus: MenuItemConstructorOptions[] = [
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    peopleMenu,
    { role: 'windowMenu' },
  ]

  if (platform === 'darwin') {
    return [{
      label: appName,
      submenu: [
        { role: 'about' },
        {
          label: 'Get the Latest VizApp…',
          toolTip: MANUAL_UPDATE_INSTRUCTIONS,
          click: () => options.getLatest(),
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { label: `Quit ${appName}`, accelerator: 'CommandOrControl+Q', click: () => options.closeWindow() },
      ],
    }, ...standardMenus]
  }

  return [...standardMenus, {
    role: 'help',
    submenu: [{
      label: 'Get the Latest VizApp…',
      toolTip: MANUAL_UPDATE_INSTRUCTIONS,
      click: () => options.getLatest(),
    }],
  }]
}

export function installApplicationMenu(options: ApplicationMenuOptions): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildApplicationMenuTemplate(options)))
}
