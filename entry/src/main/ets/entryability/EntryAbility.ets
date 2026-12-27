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
      const content = isDark ? '#E7F0ED' : '#173834'
      this.mainWindow.setWindowSystemBarProperties({
        statusBarColor: '#00000000',
        navigationBarColor: '#00000000',
        statusBarContentColor: content,
        navigationBarContentColor: content
      }).catch(() => {})
    } catch (_) {}
  }

  onForeground(): void {
    this.applySystemBar(this.context.config.colorMode)
    AppStorage.setOrCreate('foreground', true)
  }

  onBackground(): void { AppStorage.setOrCreate('foreground', false) }

  onWindowStageCreate(stage: window.WindowStage): void {
    try {
      this.mainWindow = stage.getMainWindowSync()
      this.mainWindow.setWindowLayoutFullScreen(true).catch(() => {})
      this.applySystemBar(this.context.config.colorMode)
    } catch (_) {}
    try { stage.loadContent('pages/Index') } catch (_) {}
  }

  onWindowStageDestroy(): void {
    this.mainWindow = undefined
  }

  onConfigurationUpdate(newConfig: Configuration): void {
    this.applySystemBar(newConfig.colorMode ?? this.context.config.colorMode)
  }
}
