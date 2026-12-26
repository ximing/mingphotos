import { albumCapable } from '../core/Backup'
import { Hinge } from '../core/Discovery'
import { policySections, policyTitle, PolicySection } from '../core/Privacy'

@Component
export struct PrivacySheet {
  @Prop consent: boolean = false
  @Prop hinge: Hinge = new Hinge()
  onAnswer: (accept: boolean) => void = () => {}
  private sections: PolicySection[] = policySections(albumCapable())

  @Builder
  body() {
    Scroll() {
      Column({space: 16}) {
        if (this.consent) {
          Text('同意后，映日将通过 HTTPS 向你指定的群晖发送账号、密码和所填验证码，用于登录和浏览相册。请先核对服务器地址。取消不会发起连接，你仍可浏览离线演示。')
            .fontSize(16).lineHeight(25).fontColor('#174E46').width('100%').padding(14)
            .backgroundColor('#E3EAE4').borderRadius(14)
        }
        ForEach(this.sections, (section: PolicySection) => {
          Column({space: 12}) {
            Text(section.title).fontWeight(FontWeight.Bold).fontColor('#173A37').fontSize(18)
            ForEach(section.paragraphs, (paragraph: string) => {
              Text(paragraph).fontSize(16).lineHeight(26).fontColor('#324F49').width('100%')
            }, (paragraph: string) => paragraph)
          }.alignItems(HorizontalAlign.Start).width('100%')
        }, (section: PolicySection) => section.title)
      }.width('100%').padding({top: 8, bottom: 16})
    }.layoutWeight(1).width('100%').scrollBar(BarState.Auto)
  }

  build() {
    Stack() {
      Column({space: 12}) {
        Text(policyTitle).width('100%').fontWeight(FontWeight.Bold).fontColor('#173A37').fontSize(22)
        this.body()
        Row({space: 12}) {
          Button(this.consent ? '取消' : '返回').fontSize(16).height(46).layoutWeight(1)
            .fontColor('#185D54').backgroundColor('#E3EAE4').onClick(() => this.onAnswer(false))
          if (this.consent) {
            Button('同意并连接').fontSize(16).height(46).layoutWeight(1.5)
              .fontColor('#FFFFFF').backgroundColor('#185D54').onClick(() => this.onAnswer(true))
          }
        }.width('100%').constraintSize({maxWidth: 440})
      }.width('100%').constraintSize({maxWidth: 750}).height('100%').padding(16)
    }.width('100%').height('100%').backgroundColor('#F5F5EF')
      .padding({left: this.hinge.right, top: this.hinge.bottom})
  }
}
