import { UIAbility, Want, AbilityConstant } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'

export default class EntryAbility extends UIAbility {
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

  onForeground(): void { AppStorage.setOrCreate('foreground', true) }

  onBackground(): void { AppStorage.setOrCreate('foreground', false) }

  onWindowStageCreate(stage: window.WindowStage): void {
    try { stage.loadContent('pages/Index') } catch (_) {}
  }
}
