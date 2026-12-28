interface CardSlide {
  pick: string
  photo: string
  title: string
  caption: string
}

let cardStorage = new LocalStorage()

@Entry(cardStorage)
@Component
struct Card {
  @LocalStorageProp('title') title: string = '精彩时刻'
  @LocalStorageProp('caption') caption: string = ''
  @LocalStorageProp('hint') hint: string = '登录帧藏后自动选片'
  @LocalStorageProp('photo') photo: string = ''
  @LocalStorageProp('pick') pick: string = ''

  @LocalStorageProp('more') more: string = ''
  @LocalStorageProp('previous') previous: string = ''
  @LocalStorageProp('startIndex') startIndex: number = 0
  @LocalStorageProp('slides') slides: string = ''

  @Builder
  picture(photo: string, pick: string, title: string, caption: string) {
    Stack({alignContent: Alignment.BottomStart}) {
      Image('memory://' + photo).objectFit(ImageFit.Cover).width('100%').height('100%')
      Column().linearGradient({angle: 180, colors: [['#000D192A', 0], ['#D90D192A', 1]]})
        .width('100%').height('67%')
      Column({space: 4}) {
        Text(title).fontSize(15).fontWeight(FontWeight.Bold).fontColor('#FFFFFF').maxLines(1)
        Text(caption).fontSize(12).fontColor('#F0FFFFFF').maxLines(1)
      }.alignItems(HorizontalAlign.Start).margin({left: 14, bottom: 14})
    }.width('100%').height('100%')
      .accessibilityText(title + ' ' + caption + '，点按查看照片')
      .onClick(() => {
        postCardAction(this, {action: 'router', abilityName: 'EntryAbility', params: {pick: pick}})
      })
  }

  build() {
    Stack() {
      if (this.slides.length > 0) {
        // The launcher owns horizontal paging. Swipe vertically in this card.
        ForEach([this.slides], (batch: string) => {
          Swiper() {
            ForEach(JSON.parse(batch) as CardSlide[], (slide: CardSlide) => {
              this.picture(slide.photo, slide.pick, slide.title, slide.caption)
            }, (slide: CardSlide) => slide.photo)
          }.width('100%').height('100%').indicator(false)
            .vertical(true).disableSwipe(false).index(this.startIndex)
            .loop(true).autoPlay(true).interval(8000)
            .onAnimationEnd((index: number) => {
              // Re-anchor on the visible photo only after the drag settles.
              // Automatic cards and short selections have no boundary actions.
              if (index === 4 && this.more) {
                postCardAction(this, {action:'message', params:{action:'batch', current:this.more}})
              } else if (index === 0 && this.previous) {
                postCardAction(this, {action:'message', params:{action:'previous', current:this.previous}})
              }
            })
        }, (batch: string) => batch)
      } else if (this.photo.length > 0) {
        this.picture(this.photo, this.pick, this.title, this.caption)
      } else {
        Column({space: 8}) {
          Image($r('app.media.paw_photos')).objectFit(ImageFit.Contain).width(60).height(48)
          Text(this.title).fontSize(15).fontWeight(FontWeight.Bold).fontColor($r('app.color.card_empty_title'))
          Text(this.hint).fontSize(12).fontColor($r('app.color.card_empty_hint')).textAlign(TextAlign.Center)
        }.width('100%').height('100%').padding(10).justifyContent(FlexAlign.Center)
          .onClick(() => {
            postCardAction(this, {action: 'router', abilityName: 'EntryAbility', params: {pick: this.pick === 'curate' ? 'curate' : 'memories'}})
          })
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.card_empty_bg'))
  }
}
