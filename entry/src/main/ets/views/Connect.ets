import { PrivacySheet } from './PrivacySheet'
import { Hinge } from '../core/Discovery'
import { LoginLayout } from '../core/Layout'

@Component
struct LoginField {
  @Link value: string
  label: string = ''
  hint: string = ''
  kind: InputType = InputType.Normal
  @Prop busy: boolean = false
  @Prop layout: LoginLayout = new LoginLayout()

  build() {
    Column({ space: this.layout.compact ? 4 : 6 }) {
      Text(this.label).fontSize(this.layout.spacious ? 14 : 13).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.text_secondary'))
      TextInput({ text: this.value, placeholder: this.hint }).width('100%').height(this.layout.spacious ? 50 : 46)
        .type(this.kind).backgroundColor($r('app.color.bg_surface')).caretColor($r('app.color.brand_accent'))
        .fontSize(this.layout.spacious ? 16 : 15).fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_muted')).borderRadius(13)
        .padding({ left: 13, right: 12 }).enableAutoFill(false).enabled(!this.busy)
        .onChange((input: string) => { this.value = input })
    }.alignItems(HorizontalAlign.Start).width('100%')
  }
}

@Component
export struct Connect {
  @Link policyMode: string
  @Prop hinge: Hinge = new Hinge()
  @Link host: string
  @Link ip: string
  @Link account: string
  @Prop layout: LoginLayout = new LoginLayout()
  @Prop busy: boolean = false
  @Prop error: string = ''
  @Prop fromCard: boolean = false
  @Prop remembered: boolean = false
  onSignIn: (password: string, code: string, demo: boolean) => Promise<void> = async () => {}
  @State private password: string = ''
  @State private code: string = ''

  private async submit(demo: boolean): Promise<void> {
    if (this.busy) return
    const pending = this.onSignIn(demo ? '' : this.password, demo ? '' : this.code, demo)
    this.code = ''
    this.password = ''
    await pending
  }

  @Builder
  artwork() {
    Stack({ alignContent: Alignment.TopStart }) {
      Image(this.layout.tallArt ? $rawfile('scene3.jpg') : $rawfile('scene1.jpg'))
        .objectFit(ImageFit.Cover).width('100%').height('100%')
      Column().width('100%').height('100%')
        .linearGradient({ angle: 155, colors: [['#80112F38', 0], ['#00112F38', 0.55]] })
      Column({ space: 6 }) {
        Text('帧藏').fontSize(this.layout.side || this.layout.spacious ? 42 : this.layout.compact ? 27 : 33)
          .fontWeight(FontWeight.Bold).fontColor('#FFFFFF').letterSpacing(3)
        Text('ZHENCANG').fontSize(this.layout.side || this.layout.spacious ? 12 : 10)
          .letterSpacing(2.5).fontColor('#FFFFFF').fontWeight(FontWeight.Bold)
      }.alignItems(HorizontalAlign.Start)
        .padding(this.layout.side || this.layout.spacious ? 30 : this.layout.compact ? 16 : 21)
    }.width('100%').height(this.layout.banner || '100%').clip(true).borderRadius(this.layout.compact ? 18 : 24)
  }

  @Builder
  credentials() {
    Flex({ direction: this.layout.narrow ? FlexDirection.Column : FlexDirection.Row, alignItems: ItemAlign.Start }) {
      Column() {
        LoginField({ label: '密码', hint: this.remembered ? '已保存，可留空' : '登录后会记住', value: $password,
          kind: InputType.Password, layout: this.layout, busy: this.busy })
      }.width(this.layout.narrow ? '100%' : '59%').flexShrink(0)
      Column() {
        LoginField({ label: '两步验证码', hint: '选填', value: $code, kind: InputType.Number,
          layout: this.layout, busy: this.busy })
      }.width(this.layout.narrow ? '100%' : '41%').flexShrink(0)
        .padding({ left: this.layout.narrow ? 0 : 10, top: this.layout.narrow ? 10 : 0 })
    }.width('100%')
  }

  @Builder
  fields() {
    Flex({ direction: this.layout.paired ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
      Column({ space: this.layout.spacing }) {
        LoginField({ label: 'HTTPS 地址', hint: 'nas.example.com:5001', value: $host,
          layout: this.layout, busy: this.busy })
        LoginField({ label: '局域网 IP（可选）', hint: '用证书域名直连家庭 IP', value: $ip,
          layout: this.layout, busy: this.busy })
      }.width(this.layout.paired ? '50%' : '100%').padding({ right: this.layout.paired ? 8 : 0 }).flexShrink(0)
      Column({ space: this.layout.spacing }) {
        LoginField({ label: '群晖账号', hint: '有相册访问权限的账号', value: $account,
          layout: this.layout, busy: this.busy })
        this.credentials()
      }.width(this.layout.paired ? '50%' : '100%').flexShrink(0)
        .padding({ left: this.layout.paired ? 8 : 0, top: this.layout.paired ? 0 :
          this.layout.spacing })
    }.width('100%')
  }

  private answerPolicy(accept: boolean): void {
    const connect = accept && this.policyMode === 'consent'
    this.policyMode = ''
    if (connect) this.submit(false)
  }

  build() {
    if (this.policyMode) {
      PrivacySheet({ hinge: this.hinge, consent: this.policyMode === 'consent',
        onAnswer: (accept: boolean) => this.answerPolicy(accept) })
    } else {
      this.form()
    }
  }

  @Builder
  form() {
    // The same scroll container and inputs survive window and fold transitions.
    Flex({ direction: this.layout.side ? FlexDirection.Row : FlexDirection.Column }) {
      if (this.layout.side || this.layout.top) {
        Column() { this.artwork() }
          .width(this.layout.side || '100%').height(this.layout.top || '100%')
          .padding(this.layout.compact ? 12 : 20).flexShrink(0)
          .margin({ right: this.layout.side ? this.layout.gap : 0, bottom: this.layout.top ? this.layout.gap : 0 })
      }
      Scroll() {
        Column() {
          if (this.layout.banner) { this.artwork() }
          Row({ space: 12 }) {
            if (this.layout.paired && !this.layout.top) {
              Image($r('app.media.logo')).width(34).height(34).borderRadius(10)
            }
            Text(this.fromCard ? '登录后查看精选原片' : '连接群晖相册')
              .fontSize(this.layout.spacious ? 30 : this.layout.compact ? 22 : 24)
              .fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary')).layoutWeight(1)
            Button('隐私政策').fontSize(14).fontColor($r('app.color.brand_text')).backgroundColor(Color.Transparent)
              .height(40).padding({ left: 6, right: 6 }).enabled(!this.busy)
              .onClick(() => { this.policyMode = 'view' })
          }.width('100%').margin({ top: this.layout.banner ? this.layout.compact ? 14 : 24 : 0,
            bottom: this.layout.spacious ? 24 : this.layout.compact ? 12 : 16 })
          this.fields()
          if (this.error) {
            Text(this.error).fontColor($r('app.color.error_text')).fontSize(14).lineHeight(21)
              .width('100%').margin({ top: 12 })
          }
          Flex({ direction: this.layout.paired ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Center }) {
            Button(this.busy ? '正在连接…' : '打开相册').fontColor($r('app.color.brand_on_accent'))
              .backgroundColor($r('app.color.brand_accent')).fontSize(16).fontWeight(FontWeight.Medium)
              .height(this.layout.spacious ? 54 : 50).width(this.layout.paired ? '60%' : '100%').flexShrink(0)
              .enabled(!this.busy).onClick(() => { this.policyMode = 'consent' })
            Button('浏览离线演示').fontSize(15).fontColor($r('app.color.brand_text')).backgroundColor(Color.Transparent)
              .height(46).margin({ top: this.layout.compact ? 0 : 5 }).flexShrink(0)
              .width(this.layout.paired ? '40%' : '100%').enabled(!this.busy).onClick(() => this.submit(true))
          }.width('100%').margin({ top: this.layout.compact ? 14 : 22, bottom: this.layout.paired ? 7 : 0 })
          Text('浏览时只读。可在备份页选择要上传的照片。')
            .fontSize(12).lineHeight(19).fontColor($r('app.color.text_muted')).textAlign(TextAlign.Center)
        }.width('100%').constraintSize({ maxWidth: this.layout.side ? 650 : 810 })
          .padding({ top: this.layout.compact ? 12 : 20, left: this.layout.inset, right: this.layout.inset,
            bottom: this.layout.compact ? 12 : 20 })
      }.flexGrow(1).flexBasis(0).width(this.layout.side ? undefined : '100%')
        .height(this.layout.side ? '100%' : undefined).scrollBar(BarState.Auto)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
  }
}

@Component
export struct ConfirmConnection {
  @Prop step: string = ''
  @Prop fromIp: string = ''
  @Prop toIp: string = ''
  answer: (choice: string) => void = () => {}

  private title(): string {
    if (this.step === 'route') return '还是同一台群晖吗？'
    if (this.step === 'replace') return '切换并清除本机记录？'
    if (this.step === 'demo') return '退出并清除演示精选？'
    return '退出并清除本机记录？'
  }

  private description(): string {
    if (this.step === 'route') {
      return '局域网 IP 已从「' + (this.fromIp || '自动解析') + '」改为「' + (this.toIp || '自动解析') +
        '」。只有确认是同一台群晖，才可沿用桌面精选、视频标记和备份设置。已开启的自动备份可能继续上传。'
    }
    if (this.step === 'demo') return '演示精选将被清除。群晖账号的本机记录会保留。'
    return '将清除原连接的桌面精选、视频标记、备份设置、备份记录和手选清单、已保存的登录凭据和进度，无法恢复。手机和群晖中的原件都会保留。' +
      (this.step === 'logout' ? '正在发送的文件可能已写入群晖。' : '')
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Text(this.title()).fontSize(23).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).width('100%')
        Text(this.description()).fontSize(15).lineHeight(24)
          .fontColor($r('app.color.text_secondary')).width('100%').margin({ bottom: 8 })
        if (this.step === 'route') {
          Button('同一台，沿用本机记录').width('100%').height(48).fontSize(16)
            .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
            .onClick(() => this.answer('keep'))
          Button('另一台群晖').width('100%').height(48).fontSize(16)
            .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
            .onClick(() => this.answer('different'))
        } else {
          Button(this.step === 'replace' ? '清除并切换' : '清除并退出').width('100%').height(48).fontSize(16)
            .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.error_text'))
            .onClick(() => this.answer('clear'))
        }
        Button('取消').width('100%').height(48).fontSize(16).backgroundColor(Color.Transparent)
          .fontColor($r('app.color.brand_text')).onClick(() => this.answer('cancel'))
      }.width('100%').constraintSize({ maxWidth: 480 }).padding(24)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
  }
}

@Component
export struct ReauthSheet {
  @Prop host: string = ''
  @Prop account: string = ''
  @Prop busy: boolean = false
  @Prop error: string = ''
  @Prop remembered: boolean = false
  onSubmit: (password: string, code: string) => Promise<void> = async () => {}
  onCancel: () => void = () => {}
  @State private password: string = ''
  @State private code: string = ''
  private layout: LoginLayout = new LoginLayout()

  private async submit(): Promise<void> {
    if (this.busy) return
    const pass = this.password
    const otp = this.code
    this.password = ''
    this.code = ''
    await this.onSubmit(pass, otp)
  }

  build() {
    Scroll() {
      Column({ space: 14 }) {
        Text('会话已失效，请重新登录').fontSize(23).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).width('100%')
        Text(this.remembered ? '将使用已保存的密码重新登录。桌面精选、视频标记与备份记录都会保留。' :
          '重新登录后会记住密码。桌面精选、视频标记与备份记录都会保留。')
          .fontSize(14).lineHeight(22).fontColor($r('app.color.text_secondary')).width('100%')
        Column({ space: 6 }) {
          Text(this.account).fontSize(16).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).width('100%')
          Text(this.host).fontSize(13).fontColor($r('app.color.text_muted')).width('100%')
        }.width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.bg_surface_muted'))
        LoginField({ label: '密码', hint: this.remembered ? '已保存，可留空' : '登录后会记住', value: $password,
          kind: InputType.Password, layout: this.layout, busy: this.busy })
        LoginField({ label: '两步验证码', hint: '选填', value: $code, kind: InputType.Number,
          layout: this.layout, busy: this.busy })
        if (this.error) {
          Text(this.error).fontColor($r('app.color.error_text')).fontSize(14).lineHeight(21).width('100%')
        }
        Button(this.busy ? '正在登录…' : '重新登录').width('100%').height(48).fontSize(16)
          .fontWeight(FontWeight.Medium).fontColor($r('app.color.brand_on_accent'))
          .backgroundColor($r('app.color.brand_accent')).enabled(!this.busy)
          .onClick(() => this.submit())
        Button('稍后再说').width('100%').height(46).fontSize(15).backgroundColor(Color.Transparent)
          .fontColor($r('app.color.brand_text')).enabled(!this.busy)
          .onClick(() => this.onCancel())
      }.width('100%').constraintSize({ maxWidth: 480 }).padding(24)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
  }
}
