import { albumCapable } from '../core/Backup'
import { Hinge } from '../core/Discovery'
import { policySections, policyTitle, PolicySection } from '../core/Privacy'

@Component
export struct PrivacyGate {
  @Prop hinge: Hinge = new Hinge()
  onOpen: () => void = () => {}
  onAccept: () => void = () => {}
  onDecline: () => void = () => {}

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column().width('100%').height('100%').backgroundColor('#99000000')
      Column({ space: 14 }) {
        Text('隐私政策').width('100%').fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).fontSize(22)
        Text('帧藏相册在你选择同意前，不会连接群晖，也不会读取系统图库。登录时，账号、密码和验证码只发给你填写的服务器。同意后也可以浏览内置样片。请先阅读《隐私政策》。')
          .fontSize(16).lineHeight(25).fontColor($r('app.color.text_secondary')).width('100%')
        Button('查看《隐私政策》').fontSize(16).height(44).width('100%')
          .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
          .onClick(() => this.onOpen())
        Row({ space: 12 }) {
          Button('不同意').fontSize(16).height(46).layoutWeight(1)
            .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
            .onClick(() => this.onDecline())
          Button('同意并继续').fontSize(16).height(46).layoutWeight(1.5)
            .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
            .onClick(() => this.onAccept())
        }.width('100%')
      }.width('88%').constraintSize({ maxWidth: 440 }).padding(20).borderRadius(20)
        .backgroundColor($r('app.color.bg_surface'))
    }.width('100%').height('100%')
      .padding({ left: this.hinge.right, top: this.hinge.bottom })
  }
}

@Component
export struct PrivacySheet {
  @Prop consent: boolean = false
  @Prop hinge: Hinge = new Hinge()
  onAnswer: (accept: boolean) => void = () => {}
  private sections: PolicySection[] = policySections(albumCapable())

  @Builder
  body() {
    Scroll() {
      Column({ space: 16 }) {
        if (this.consent) {
          Text('同意后，帧藏将通过 HTTPS 向你指定的群晖发送账号、密码和所填验证码，用于登录和浏览相册。密码、设备令牌和会话保存在本机系统凭据库。下次打开优先复用会话，失效时尝试自动登录。退出登录会清除这些凭据。请先核对服务器地址。取消不会发起连接，你仍可浏览离线演示。')
            .fontSize(16).lineHeight(25).fontColor($r('app.color.brand_text')).width('100%').padding(14)
            .backgroundColor($r('app.color.bg_surface_soft')).borderRadius(14)
        }
        ForEach(this.sections, (section: PolicySection) => {
          Column({ space: 12 }) {
            Text(section.title).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary')).fontSize(18)
            ForEach(section.paragraphs, (paragraph: string) => {
              Text(paragraph).fontSize(16).lineHeight(26).fontColor($r('app.color.text_secondary')).width('100%')
            }, (paragraph: string) => paragraph)
          }.alignItems(HorizontalAlign.Start).width('100%')
        }, (section: PolicySection) => section.title)
      }.width('100%').padding({ top: 8, bottom: 16 })
    }.layoutWeight(1).width('100%').scrollBar(BarState.Auto)
  }

  build() {
    Stack() {
      Column({ space: 12 }) {
        Text(policyTitle).width('100%').fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).fontSize(22)
        this.body()
        Row({ space: 12 }) {
          Button(this.consent ? '取消' : '返回').fontSize(16).height(46).layoutWeight(1)
            .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
            .onClick(() => this.onAnswer(false))
          if (this.consent) {
            Button('同意并连接').fontSize(16).height(46).layoutWeight(1.5)
              .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
              .onClick(() => this.onAnswer(true))
          }
        }.width('100%').constraintSize({ maxWidth: 440 })
      }.width('100%').constraintSize({ maxWidth: 750 }).height('100%').padding(16)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
      .padding({ left: this.hinge.right, top: this.hinge.bottom })
  }
}
