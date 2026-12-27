let cardStorage = new LocalStorage()

@Entry(cardStorage)
@Component
struct Card {
  @LocalStorageProp('title') title: string = '今日推荐'
  @LocalStorageProp('caption') caption: string = ''
  @LocalStorageProp('hint') hint: string = '在映日点亮爱心'
  @LocalStorageProp('photo') photo: string = ''
  @LocalStorageProp('pick') pick: string = ''
  @LocalStorageProp('canSkip') canSkip: string = ''

  build() {
    Stack({alignContent: Alignment.TopEnd}) {
      if (this.photo.length > 0) {
        Stack({alignContent: Alignment.BottomStart}) {
          Image('memory://' + this.photo).objectFit(ImageFit.Cover).width('100%').height('100%')
          Column().linearGradient({angle: 180, colors: [['#00152928', 0], ['#D90C2526', 1]]})
            .width('100%').height('67%')
          Column({space: 4}) {
            Text(this.title).fontSize(15).fontWeight(FontWeight.Bold).fontColor('#FFFFFF').maxLines(1)
            Text(this.caption).fontSize(12).fontColor('#F0FFFFFF').maxLines(1)
          }.alignItems(HorizontalAlign.Start).margin({left: 14, bottom: 14})
        }.width('100%').height('100%')
          .onClick(() => {
            postCardAction(this, {action: 'router', abilityName: 'EntryAbility', params: {pick: this.pick}})
          })
        if (this.canSkip === 'yes') {
          Row() {
            Image($r('app.media.ic_reload')).width(18).height(18)
          }.backgroundColor('#950A2623').borderRadius(20).width(36).height(36).justifyContent(FlexAlign.Center)
            .margin({top: 9, right: 9}).accessibilityText('换一张')
            .onClick(() => {
              postCardAction(this, {action: 'message', params: {action: 'next', current: this.pick}})
            })
        }
      } else {
        Column({space: 8}) {
          Image($r('app.media.logo')).width(42).height(42).borderRadius(11)
          Text(this.title).fontSize(15).fontWeight(FontWeight.Bold).fontColor($r('app.color.card_empty_title'))
          Text(this.hint).fontSize(12).fontColor($r('app.color.card_empty_hint')).textAlign(TextAlign.Center)
        }.width('100%').height('100%').padding(10).justifyContent(FlexAlign.Center)
          .onClick(() => {
            postCardAction(this, {action: 'router', abilityName: 'EntryAbility', params: {pick: 'memories'}})
          })
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.card_empty_bg'))
  }
}
