import { common } from '@kit.AbilityKit'
import { Hinge } from '../core/Discovery'
import { MomentApi } from '../core/MomentApi'
import {
  MomentConfig,
  momentErrorText,
  normalizeMomentOrigin,
  validateMomentAppKey,
  writableChains
} from '../core/MomentModel'
import { clearMomentConnection, readMomentAppKey, saveMomentConnection } from '../core/MomentStore'

@Component
export struct MomentConfigSheet {
  @Prop config: MomentConfig | undefined = undefined
  @Prop hinge: Hinge = new Hinge()
  @Prop promptReason: string = ''
  onClose: () => void = () => {}
  onSaved: (config: MomentConfig) => void = () => {}
  onCleared: () => void = () => {}
  @State private origin: string = ''
  @State private appKey: string = ''
  @State private busy: boolean = false
  @State private status: string = ''
  @State private error: string = ''
  @State private chainSummary: string = ''
  private alive: boolean = false
  private ctx: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext

  aboutToAppear(): void {
    this.alive = true
    this.origin = this.config?.origin ?? 'https://moment.aimo.plus'
  }

  aboutToDisappear(): void {
    this.alive = false
  }

  private toast(msg: string): void {
    try { this.getUIContext().getPromptAction().showToast({ message: msg, duration: 2200 }) } catch (_) {}
  }

  private async verifyAndSave(): Promise<void> {
    if (this.busy) return
    this.error = ''
    this.status = ''
    let safeOrigin = ''
    let cleanKey = ''
    try {
      safeOrigin = normalizeMomentOrigin(this.origin)
      const existingKey = !this.appKey.trim() && this.config ? await readMomentAppKey() : ''
      cleanKey = validateMomentAppKey(this.appKey.trim() || existingKey)
    } catch (e) {
      this.error = (e as Error).message || '请检查 Moment 地址和 AppKey'
      return
    }
    this.busy = true
    this.status = '正在验证 Moment 连接…'
    try {
      const api = new MomentApi(safeOrigin, cleanKey)
      const user = await api.me()
      const chains = await api.chains()
      if (!this.alive) return
      const writable = writableChains(chains)
      const saved = await saveMomentConnection(this.ctx, safeOrigin, cleanKey, user)
      if (!this.alive) return
      this.appKey = ''
      this.origin = saved.origin
      this.chainSummary = writable.length > 0 ?
        '可发布到 ' + writable.length + ' 条时光链' : '当前账号暂无可写时光链，可在发布时直接新建'
      this.status = '连接成功：' + user.nickname + '（' + this.chainSummary + '）'
      this.toast('Moment 配置已保存')
      this.onSaved(saved)
    } catch (e) {
      if (this.alive) {
        this.status = ''
        this.error = momentErrorText(e as Error)
      }
    } finally {
      if (this.alive) this.busy = false
    }
  }

  private async testCurrent(): Promise<void> {
    if (this.busy || !this.config) return
    this.error = ''
    this.status = '正在测试连接…'
    this.busy = true
    try {
      const token = await readMomentAppKey()
      if (!token) {
        this.error = '本机未找到已保存的 AppKey，请重新粘贴并保存'
        this.status = ''
        return
      }
      const api = new MomentApi(this.config.origin, token)
      const user = await api.me()
      const chains = await api.chains()
      if (!this.alive) return
      const writable = writableChains(chains)
      const saved = await saveMomentConnection(this.ctx, this.config.origin, token, user, this.config.lastChainId)
      if (!this.alive) return
      this.chainSummary = writable.length > 0 ?
        '可发布到 ' + writable.length + ' 条时光链' : '暂无可写时光链，可在发布时新建'
      this.status = '连接正常：' + user.nickname + ' · ' + this.chainSummary
      this.onSaved(saved)
    } catch (e) {
      if (this.alive) {
        this.status = ''
        this.error = momentErrorText(e as Error)
      }
    } finally {
      if (this.alive) this.busy = false
    }
  }

  private confirmClear(): void {
    if (this.busy || !this.config) return
    this.getUIContext().showAlertDialog({
      title: '清除 Moment 配置？',
      message: '将移除本机保存的 Moment 地址和 AppKey。你在 Moment 服务器上已发布的时刻不会受到影响。',
      primaryButton: {
        value: '取消',
        defaultFocus: true,
        action: () => {},
        backgroundColor: $r('app.color.brand_accent'),
        fontColor: $r('app.color.brand_on_accent')
      },
      secondaryButton: {
        value: '清除配置',
        fontColor: $r('app.color.error_text'),
        action: () => { this.clearNow() }
      }
    })
  }

  private async clearNow(): Promise<void> {
    if (this.busy) return
    this.busy = true
    this.error = ''
    this.status = ''
    try {
      await clearMomentConnection(this.ctx)
      if (!this.alive) return
      this.appKey = ''
      this.chainSummary = ''
      this.toast('已清除 Moment 配置')
      this.onCleared()
    } catch (e) {
      if (this.alive) this.error = (e as Error).message || '清除配置失败，请重试'
    } finally {
      if (this.alive) this.busy = false
    }
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_left')).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
        }.width(40).height(40).backgroundColor($r('app.color.bg_chip')).accessibilityText('返回')
          .enabled(!this.busy).onClick(() => this.onClose())
        Text('连接 Moment').fontSize(21).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary')).layoutWeight(1)
      }.width('100%').padding({ left: 16, right: 16, top: 12, bottom: 10 })

      Scroll() {
        Column({ space: 16 }) {
          if (this.promptReason) {
            Text(this.promptReason).fontSize(14).lineHeight(21).fontColor($r('app.color.warn_text'))
              .width('100%').padding(12).borderRadius(14).backgroundColor($r('app.color.warn_bg'))
          }

          if (this.config) {
            Column({ space: 6 }) {
              Row({ space: 8 }) {
                SymbolGlyph($r('sys.symbol.checkmark_circle_fill')).fontSize('18vp')
                  .fontColor([$r('app.color.icon_accent')])
                Text('已配置 Moment').fontSize(16).fontWeight(FontWeight.Bold)
                  .fontColor($r('app.color.text_primary')).layoutWeight(1)
              }.width('100%')
              Text(this.config.nickname + (this.config.email ? ' · ' + this.config.email : ''))
                .fontSize(14).fontColor($r('app.color.text_primary')).width('100%')
              Text(this.config.origin).fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
              if (this.config.preview) {
                Text('AppKey：' + this.config.preview).fontSize(13).fontColor($r('app.color.text_muted')).width('100%')
              }
              if (this.chainSummary) {
                Text(this.chainSummary).fontSize(13).fontColor($r('app.color.brand_text')).width('100%')
              }
            }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
          }

          Column({ space: 12 }) {
            Text('Moment 服务地址（仅 HTTPS）').fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary')).width('100%')
            TextInput({ text: this.origin, placeholder: 'https://moment.aimo.plus' })
              .type(InputType.URL)
              .enableAutoFill(false)
              .enterKeyType(EnterKeyType.Next)
              .cancelButton({ style: CancelButtonStyle.INPUT })
              .height(46).fontSize(15).fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
              .caretColor($r('app.color.brand_accent')).borderRadius(12)
              .enabled(!this.busy)
              .onChange((v: string) => { this.origin = v; this.error = '' })

            Text(this.config ? 'AppKey（留空保持当前令牌，或粘贴新令牌更新）' : 'AppKey（接口令牌）')
              .fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary')).width('100%').margin({ top: 4 })
            TextInput({ text: this.appKey, placeholder: 'mmt_...' })
              .type(InputType.Password)
              .enableAutoFill(false)
              .enterKeyType(EnterKeyType.Done)
              .height(46).fontSize(15).fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
              .caretColor($r('app.color.brand_accent')).borderRadius(12)
              .enabled(!this.busy)
              .onChange((v: string) => { this.appKey = v; this.error = '' })
              .onSubmit(() => { this.verifyAndSave() })

            Text('在 Moment 网页端「设置 → 接口令牌」中创建令牌，粘贴到此处即可。AppKey 仅保存在本机系统安全凭据库中，不跨设备同步。修改 Moment 密码或吊销令牌后需重新配置。')
              .fontSize(13).lineHeight(20).fontColor($r('app.color.text_muted')).width('100%')
          }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))

          if (this.error) {
            Text(this.error).fontSize(14).lineHeight(21).fontColor($r('app.color.error_text'))
              .width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.bg_surface'))
          }
          if (this.status) {
            Text(this.status).fontSize(14).lineHeight(21).fontColor($r('app.color.brand_text'))
              .width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.bg_chip'))
          }

          Button(this.busy ? '请稍候…' : '验证并保存')
            .width('100%').height(48).fontSize(16).fontWeight(FontWeight.Medium)
            .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
            .enabled(!this.busy).onClick(() => this.verifyAndSave())

          if (this.config) {
            Row({ space: 10 }) {
              Button('测试连接').layoutWeight(1).height(46).fontSize(15)
                .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
                .enabled(!this.busy).onClick(() => this.testCurrent())
              Button('清除配置').layoutWeight(1).height(46).fontSize(15)
                .backgroundColor($r('app.color.bg_surface')).fontColor($r('app.color.error_text'))
                .enabled(!this.busy).onClick(() => this.confirmClear())
            }.width('100%')
          }
        }.width('100%').constraintSize({ maxWidth: 640 }).padding({ left: 16, right: 16, top: 8, bottom: 32 })
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).onClick(() => {
      try { this.getUIContext().getFocusController().clearFocus() } catch (_) {}
    })
  }
}
