// Lay out the live wordmark separately so neither text nor ears get cropped.
@Component
export struct BrandBanner {
  @Prop tall: boolean = false
  @Prop compact: boolean = false
  @Prop large: boolean = false

  build() {
    Flex({ direction: this.tall ? FlexDirection.Column : FlexDirection.Row,
      justifyContent: FlexAlign.Center, alignItems: ItemAlign.Center }) {
      Column({ space: this.compact ? 3 : 6 }) {
        Text('帧藏相册').fontWeight(FontWeight.Bold).letterSpacing(0)
          .minFontSize(18).maxFontSize(this.large ? 36 : this.compact ? 24 : 30).maxLines(1)
          .fontColor($r('app.color.banner_ink'))
        Text('ZHENCANG').fontWeight(FontWeight.Medium).letterSpacing(this.compact ? 1.5 : 2.5)
          .minFontSize(8).maxFontSize(this.large ? 13 : this.compact ? 10 : 11).maxLines(1)
          .fontColor($r('app.color.banner_ink'))
      }.width(this.tall ? '100%' : '42%').flexShrink(0)
      Image($r('app.media.cat_camera')).objectFit(ImageFit.Contain)
        .width(this.tall ? '96%' : '56%').height(this.tall ? '58%' : '92%')
        .margin({ top: this.tall ? 18 : 0 }).accessibilityLevel('no')
    }.width('100%').height('100%')
      .linearGradient({ angle: 120, colors: [[$r('app.color.banner_start'), 0], [$r('app.color.banner_end'), 1]] })
  }
}

@Component
export struct EmptyPhotos {
  build() {
    Image($r('app.media.paw_photos')).objectFit(ImageFit.Contain)
      .width(98).height(78).accessibilityLevel('no')
  }
}
