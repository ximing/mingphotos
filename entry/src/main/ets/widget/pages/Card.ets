interface CardCrop {
  width: number
  height: number
  x: number
  y: number
  pivotX: number
  pivotY: number
  zoom: number
}

interface CardSlide {
  crop?: CardCrop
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

  @LocalStorageProp('crop') crop: CardCrop = {
    width: 100, height: 100, x: 0, y: 0, pivotX: 50, pivotY: 50, zoom: 1.04
  }
  @LocalStorageProp('more') more: string = ''
  @LocalStorageProp('previous') previous: string = ''
  @LocalStorageProp('startIndex') startIndex: number = 0
  @LocalStorageProp('slides') slides: string = ''

  @State private focusedPhoto: string = ''
  private shownBatch: string = ''

  // Only the first visible slide starts on decode. Swiper can preload both
  // neighbors, and a late decode must not steal focus after a swipe.
  private loaded(photo: string): void {
    if (photo !== this.photo || (this.slides.length > 0 && this.shownBatch === this.slides)) return
    this.shownBatch = this.slides
    this.focusedPhoto = photo
  }

  private settled(batch: string, index: number): void {
    if (batch !== this.slides) return
    const slide = (JSON.parse(batch) as CardSlide[])[index]
    if (!slide) return
    this.shownBatch = batch
    this.focusedPhoto = slide.photo
  }

  @Builder
  picture(photo: string, pick: string, title: string, caption: string, crop?: CardCrop) {
    Stack({alignContent: Alignment.BottomStart}) {
      if (crop && (crop.width < 100 || crop.height < 100)) {
        // A wide group can need more space than a centered cover crop.
        Image('memory://' + photo).objectFit(ImageFit.Cover).width('100%').height('100%').opacity(0.25)
      }
      Image('memory://' + photo).objectFit(ImageFit.Cover)
        .width((crop?.width ?? 100) + '%').height((crop?.height ?? 100) + '%')
        .position({x: (crop?.x ?? 0) + '%', y: (crop?.y ?? 0) + '%'})
        .scale({x: this.focusedPhoto === photo ? (crop?.zoom ?? 1.04) : 1,
          y: this.focusedPhoto === photo ? (crop?.zoom ?? 1.04) : 1,
          centerX: (crop?.pivotX ?? 50) + '%', centerY: (crop?.pivotY ?? 50) + '%'})
        .animation({duration: this.focusedPhoto === photo ? 1000 : 0, curve: Curve.EaseOut})
        .onComplete(() => this.loaded(photo))
      Column().linearGradient({angle: 180, colors: [['#00171717', 0], ['#D9171717', 1]]})
        .width('100%').height('67%')
      Column({space: 4}) {
        Text(title).fontSize(15).fontWeight(FontWeight.Bold).fontColor('#FFFFFF').maxLines(1)
        Text(caption).fontSize(12).fontColor('#F0FFFFFF').maxLines(1)
      }.alignItems(HorizontalAlign.Start).margin({left: 14, bottom: 14})
    }.width('100%').height('100%').clip(true)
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
              this.picture(slide.photo, slide.pick, slide.title, slide.caption, slide.crop)
            }, (slide: CardSlide) => slide.photo)
          }.width('100%').height('100%').indicator(false)
            .vertical(true).disableSwipe(false).index(this.startIndex)
            .loop(true).autoPlay(true).interval(8000)
            .onAnimationEnd((index: number) => {
              if (batch !== this.slides) return
              // Re-anchor on the visible photo only after the drag settles.
              // Automatic cards and short selections have no boundary actions.
              if (index === 4 && this.more) {
                postCardAction(this, {action:'message', params:{action:'batch', current:this.more}})
              } else if (index === 0 && this.previous) {
                postCardAction(this, {action:'message', params:{action:'previous', current:this.previous}})
              } else {
                this.settled(batch, index)
              }
            })
        }, (batch: string) => batch)
      } else if (this.photo.length > 0) {
        this.picture(this.photo, this.pick, this.title, this.caption, this.crop)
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
