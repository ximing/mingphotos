import { UIAbility, Want, AbilityConstant, Configuration, ConfigurationConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { SafeInsets } from '../core/Layout'

export default class EntryAbility extends UIAbility {
  private mainWindow?: window.Window

  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    AppStorage.setOrCreate('openPick', '')
    this.route(want)
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.route(want)
  }

  private route(want: Want): void {
    const key = want.parameters?.['pick']
    if (typeof key === 'string' && /^[a-z0-9_-]{1,90}$/i.test(key)) {
      AppStorage.setOrCreate('openPick', key)
    }
  }

  private applySystemBar(colorMode?: ConfigurationConstant.ColorMode): void {
    if (!this.mainWindow) return
    const isDark = colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK
    try {
      const content = isDark ? '#F8F3EF' : '#2C231E'
      this.mainWindow.setWindowSystemBarProperties({
        statusBarColor: '#00000000',
        navigationBarColor: '#00000000',
        statusBarContentColor: content,
        navigationBarContentColor: content
      }).catch(() => {})
    } catch (_) {}
  }

  private updateInsets = (): void => {
    const win = this.mainWindow
    if (!win) return
    const insets = new SafeInsets()
    try {
      const ui = win.getUIContext()
      for (const type of [window.AvoidAreaType.TYPE_SYSTEM, window.AvoidAreaType.TYPE_CUTOUT,
        window.AvoidAreaType.TYPE_NAVIGATION_INDICATOR]) {
        try {
          const area = win.getWindowAvoidArea(type)
          insets.include(ui.px2vp(area.topRect.height), ui.px2vp(area.bottomRect.height),
            ui.px2vp(area.leftRect.width), ui.px2vp(area.rightRect.width))
        } catch (_) {}
      }
      AppStorage.setOrCreate('safeInsets', insets)
    } catch (_) {}
  }

  onForeground(): void {
    this.updateInsets()
    this.applySystemBar(this.context.config.colorMode)
    AppStorage.setOrCreate('foreground', true)
  }

  onBackground(): void { AppStorage.setOrCreate('foreground', false) }

  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      this.mainWindow = stage.getMainWindowSync()
      this.mainWindow.setWindowLayoutFullScreen(true).then(this.updateInsets).catch(() => {})
      this.mainWindow.on('avoidAreaChange', this.updateInsets)
      this.mainWindow.on('windowSizeChange', this.updateInsets)
      this.applySystemBar(this.context.config.colorMode)
    } catch (_) {}
    try { stage.loadContent('pages/Index').then(this.updateInsets).catch(() => {}) } catch (_) {}
  }

  onWindowStageDestroy(): void {
    try { this.mainWindow?.off('avoidAreaChange', this.updateInsets) } catch (_) {}
    try { this.mainWindow?.off('windowSizeChange', this.updateInsets) } catch (_) {}
    this.mainWindow = undefined
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    this.updateInsets()
    this.applySystemBar(newConfig.colorMode ?? this.context.config.colorMode)
  }
}
