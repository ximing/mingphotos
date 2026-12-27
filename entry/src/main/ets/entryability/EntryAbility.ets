import { UIAbility, Want, AbilityConstant, Configuration, ConfigurationConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'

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
      this.mainWindow.setWindowSystemBarProperties({
        statusBarContentColor: isDark ? '#FFFFFF' : '#173834'
      }).catch(() => {})
    } catch (_) {}
  }

  onForeground(): void { AppStorage.setOrCreate('foreground', true) }

  onBackground(): void { AppStorage.setOrCreate('foreground', false) }

  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      stage.getMainWindow().then((win: window.Window) => {
        this.mainWindow = win
        this.applySystemBar(this.context.config.colorMode)
      }).catch(() => {})
    } catch (_) {}
    try { stage.loadContent('pages/Index') } catch (_) {}
  }

  onWindowStageDestroy(): void {
    this.mainWindow = undefined
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    this.applySystemBar(newConfig.colorMode)
  }
}
