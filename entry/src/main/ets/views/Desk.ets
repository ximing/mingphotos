import { sampleImage } from '../core/Sample'
import { fileUri } from '@kit.CoreFileKit'
import { day, Frame, galleryColumns, isAccessDenied, isSessionExpired, merge, Selection } from '../core/Library'
import { batchSize, moments, momentQueue, momentSlot, nextMoment, yearsAgo } from '../core/Memories'
import { Library } from '../core/Media'
import { storyHeight } from '../core/Layout'
import { Feed, Thumb } from './Feed'

@Component
export struct MemoryCover {
  library?: Library
  frame: Frame = new Frame()
  cached: string = ''
  @State private url: string = ''
  @State private failed: boolean = false

  aboutToAppear(): void { this.load() }

  private async load(): Promise<void> {
    if (!this.library || this.frame.sample) return
    this.url = this.cached || this.library.peekPicture(this.frame, 'sm')
    if (this.url) return
    try { this.url = await this.library.picture(this.frame, 'sm') }
    catch (_) { this.failed = true }
  }

  build() {
    Stack() {
      if ((this.url || this.frame.sample) && !this.failed) {
        Image(this.frame.sample ? sampleImage(this.frame.sample) : this.url)
          .objectFit(ImageFit.Cover).autoResize(true).width('100%').height('100%')
          .onError(() => { this.failed = true })
      } else if (this.failed) {
        Text('暂无预览，点开查看').fontSize(13).fontColor(Color.White)
      } else {
        LoadingProgress().width(29).height(29).color(Color.White)
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.photo_loading'))
  }
}

@Component
export struct Desk {
  library?: Library
  @Prop @Watch('refreshCatalog') frames: Frame[] = []
  @Prop @Watch('reload') team: boolean = false
  @Prop @Watch('onRetry') retrySeq: number = 0
  @Prop isolated: boolean = false
  @Prop paused: boolean = false
  @Prop picks: Selection[] = []
  @Link @Watch('selectionChanged') selecting: boolean
  @Prop @Watch('refreshCatalog') recommendations: Selection[] = []
  reread: () => void = () => {}
  pathFor: (p: Selection) => string = () => ''
  open: (p: Selection) => void = () => {}
  remove: (p: Selection) => void = () => {}
  openFrame: (f: Frame) => void = () => {}
  onToggle: (f: Frame) => Promise<void> = async () => {}
  onSessionExpired: () => void = () => {}
  onSwitchPersonal?: () => void = undefined
  @StorageProp('foreground') @Watch('resume') private visible: boolean = true
  @State private paneWidth: number = 360
  @State private paneHeight: number = 640
  @State private photos: Frame[] = []
  @State private current: number = 0
  @State private loading: boolean = false
  @State private warning: string = ''
  @State private spaceDenied: boolean = false
  @State private now: Date = new Date()
  private storyFeed: Feed<Frame> = new Feed<Frame>()
  private recent: Frame[] = []
  private timer: number = -1
  private sequence: number = 0
  private picker: Feed<Frame> = new Feed<Frame>()
  private pageOffset: number = 0
  @State private more: boolean = true
  @State private pickerCount: number = 0

  aboutToAppear(): void { this.reload() }

  aboutToDisappear(): void {
    ++this.sequence
    clearTimeout(this.timer)
  }

  onRetry(): void {
    if (this.retrySeq > 0) this.reload()
  }

  resume(): void {
    if (!this.visible) return
    const now = new Date()
    if (momentSlot(now) !== momentSlot(this.now)) {
      this.now = now
      this.reread()
      this.rebuild(false)
    }
    this.schedule()
  }

  private schedule(): void {
    clearTimeout(this.timer)
    const now = new Date()
    this.timer = setTimeout(() => this.resume(), nextMoment(now) - now.getTime() + 500)
  }

  reload(): void {
    ++this.sequence
    this.now = new Date()
    this.schedule()
    this.warning = ''
    this.spaceDenied = false
    this.loading = false
    this.more = true
    this.pageOffset = 0
    this.recent = []
    this.picker.update([])
    this.pickerCount = 0
    this.rebuild(false)
    if (this.selecting || !this.photos.length) this.load()
  }

  private async load(): Promise<void> {
    const library = this.library
    const sequence = this.sequence
    if (!library || this.loading || !this.more) return
    this.loading = true
    this.warning = ''
    this.spaceDenied = false
    try {
      const page = await library.page(this.team, false, this.pageOffset)
      if (sequence !== this.sequence) return
      this.pageOffset += page.count
      this.more = page.more && page.count > 0
      this.recent = merge(this.recent, page.frames.filter((f: Frame) => !f.video()), true)
      this.picker.sync(this.recent, (f: Frame) => f.key())
      this.pickerCount = this.recent.length
      if (!this.selecting || !this.photos.length) this.rebuild()
    } catch (e) {
      if (sequence !== this.sequence) return
      if (this.team && !library.demo && isAccessDenied(e)) {
        this.spaceDenied = true
        this.warning = ''
      } else {
        this.spaceDenied = false
        this.warning = '暂时无法读取照片'
      }
      if (!library.demo && isSessionExpired(e)) this.onSessionExpired()
    } finally {
      if (sequence === this.sequence) this.loading = false
    }
  }

  refreshCatalog(): void { this.rebuild() }

  private rebuild(keepPlace: boolean = true): void {
    const previous = keepPlace ? this.candidate()?.selectionKey() : ''
    const cached = this.team ? this.recommendations.filter((p: Selection) => p.team && !p.sharedAlbum) : this.recommendations
    const pool = momentQueue(cached, this.now).slice(0, batchSize)
    if (pool.length) {
      // Distant dates and received albums may never have been browsed on
      // this device. Show the bound preview and resolve metadata on tap.
      this.photos = pool.map((p: Selection) => {
        const f = new Frame()
        f.id = p.id
        f.team = p.team
        f.stamp = p.stamp
        f.sharedAlbum = p.sharedAlbum ?? 0
        f.albumOffset = p.albumOffset ?? 0
        f.itemOffset = p.itemOffset ?? 0
        return f
      })
    } else {
      this.photos = moments(this.frames.concat(this.recent), this.team, this.now).slice(0, 10)
    }
    this.current = Math.max(0, this.photos.findIndex((f: Frame) => f.selectionKey() === previous))
    this.storyFeed.update(this.photos)
  }

  private saved(f: Frame): string {
    const hit = this.recommendations.find((p: Selection) => p.key === f.selectionKey() && p.stamp === f.stamp)
    return hit ? fileUri.getUriFromPath(this.pathFor(hit)) : ''
  }

  private candidate(): Frame | undefined {
    return this.photos[this.current]
  }

  private displayed(index: number): void {
    if (index >= 0 && index < this.photos.length) this.current = index
  }

  private toggleCandidate(): void {
    const frame = this.candidate()
    if (frame && !this.paused) this.onToggle(frame)
  }

  private showCandidate(): void {
    const frame = this.candidate()
    if (!frame) return
    const p = this.recommendations.find((item: Selection) => item.key === frame.selectionKey() && item.stamp === frame.stamp)
    if (p) this.open(p)
    else this.openFrame(frame)
  }

  private picked(f: Frame): boolean {
    return this.picks.some((p: Selection) => p.key === f.selectionKey())
  }

  private choose(): void {
    this.selecting = true
  }

  selectionChanged(): void {
    if (this.selecting && !this.pageOffset) this.load()
  }

  @Builder
  story() {
    Stack({ alignContent: Alignment.TopEnd }) {
      if (this.candidate()) {
        Swiper() {
          LazyForEach(this.storyFeed, (f: Frame) => {
            Stack({ alignContent: Alignment.BottomStart }) {
              MemoryCover({ library: this.library, frame: f, cached: this.saved(f) })
              Column().width('100%').height('100%')
                .linearGradient({ angle: 180, colors: [['#85171717', 0], ['#00171717', 0.4], ['#13171717', 0.6], ['#BA171717', 1]] })
              Column({ space: 4 }) {
                Text('精彩时刻').fontSize(19).fontColor(Color.White).fontWeight(FontWeight.Bold)
                  .height(42).margin({ right: 50 }).maxLines(1)
                Blank()
                if (yearsAgo(f.stamp, this.now)) {
                  Text(yearsAgo(f.stamp, this.now) + ' 年前').fontColor(Color.White).fontSize(23).fontWeight(FontWeight.Bold)
                }
                Row({ space: 5 }) {
                  if (f.video() || f.kind === 'live') {
                    SymbolGlyph(f.video() ? $r('sys.symbol.play_fill') : $r('sys.symbol.livephoto'))
                      .fontSize('15vp').fontColor([Color.White])
                  }
                  Text((f.sharedAlbum ? '共享给我 · ' : f.team ? '共享空间 · ' : '') + day(f.stamp)).fontColor(Color.White).fontSize(14).fontWeight(FontWeight.Medium)
                }
              }.alignItems(HorizontalAlign.Start).width('100%').height('100%')
                .padding({ left: 16, top: 10, right: 12, bottom: 17 })
            }.width('100%').height('100%')
              .accessibilityText('精彩时刻 ' + day(f.stamp) + ' ' + f.name)
              .onClick(() => this.showCandidate())
          }, (f: Frame) => this.sequence + ':' + f.selectionKey() + ':' + this.saved(f) + ':' + f.cache)
        }.width('100%').height('100%').indicator(false).cachedCount(1)
          .vertical(false).disableSwipe(this.paused || this.photos.length < 2)
          .loop(this.photos.length > 1).index(this.current)
          .autoPlay(this.visible && !this.paused && this.photos.length > 1).interval(8000)
          .onChange((index: number) => this.displayed(index))
        if (!this.candidate()!.video()) {
          Button({ type: ButtonType.Circle }) {
            if (this.picked(this.candidate()!)) {
              SymbolGlyph($r('sys.symbol.heart_fill')).fontSize('21vp').fontColor([$r('app.color.favorite_over_photo')])
            } else {
              SymbolGlyph($r('sys.symbol.heart')).fontSize('21vp').fontColor([Color.White])
            }
          }.width(42).height(42).margin({ right: 12, top: 10 })
            .backgroundColor($r('app.color.photo_button')).enabled(!this.paused)
            .accessibilityText(this.picked(this.candidate()!) ? '移出精选' : '加入精选')
            .onClick(() => this.toggleCandidate())
        }
      } else {
        Column({ space: 11 }) {
          Text('精彩时刻').fontWeight(FontWeight.Bold).fontSize(19)
            .fontColor($r('app.color.text_primary'))
          if (this.loading) {
            LoadingProgress().width(27).height(27).color($r('app.color.icon_accent'))
          } else if (this.spaceDenied) {
            Text('当前账号暂未开通共享空间，可在顶部切回个人空间')
              .fontColor($r('app.color.text_secondary')).fontSize(14).textAlign(TextAlign.Center)
            if (this.onSwitchPersonal) {
              Button('切回个人空间').height(34).fontSize(13)
                .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
                .onClick(() => this.onSwitchPersonal?.())
            }
          } else {
            Text('暂无可推荐的照片')
              .fontColor($r('app.color.text_secondary')).fontSize(14).textAlign(TextAlign.Center)
          }
        }.width('100%').height('100%').padding(14).justifyContent(FlexAlign.Center)
      }
    }.width('100%').height(storyHeight(this.paneWidth, this.paneHeight))
      .backgroundColor($r('app.color.bg_surface_soft')).clip(true).borderRadius(20)
  }

  @Builder
  choices() {
    Flex({ wrap: FlexWrap.Wrap }) {
      ForEach(this.picks, (p: Selection) => {
        Stack({ alignContent: Alignment.TopEnd }) {
          Image(fileUri.getUriFromPath(this.pathFor(p))).objectFit(ImageFit.Cover)
            .width('100%').height('100%').borderRadius(12).onClick(() => this.open(p))
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.xmark')).fontSize('16vp').fontColor([Color.White])
          }.width(33).height(33).backgroundColor($r('app.color.photo_button')).margin(5)
            .accessibilityText('移出精选').enabled(!this.paused).onClick(() => this.remove(p))
        }.width((99.99 / galleryColumns(this.paneWidth)) + '%').aspectRatio(1).padding(2)
      }, (p: Selection) => p.file)
    }.width('100%')
  }

  @Builder
  pickerPane() {
    Column({ space: 12 }) {
      Row({ space: 8 }) {
        Text('选择照片').fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        Text(this.picks.length + ' / 24').fontSize(13).fontColor($r('app.color.text_muted')).layoutWeight(1)
        Button('完成').fontSize(14).height(36).enabled(!this.paused).onClick(() => { this.selecting = false })
          .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
      }.width('100%')
      Text('点照片加入或移出「精选」，桌面会同步更新。').width('100%')
        .fontSize(13).fontColor($r('app.color.text_secondary'))
      List({ space: 4 }) {
        LazyForEach(this.picker, (f: Frame) => {
          ListItem() {
            Stack({ alignContent: Alignment.TopEnd }) {
              Thumb({ library: this.library, item: f, compact: true })
              Column() {
                SymbolGlyph(this.picked(f) ? $r('sys.symbol.heart_fill') : $r('sys.symbol.heart'))
                  .fontSize('17vp').fontColor([this.picked(f) ? $r('app.color.favorite_over_photo') : Color.White])
              }.width(32).height(32).justifyContent(FlexAlign.Center)
                .backgroundColor($r('app.color.photo_button')).borderRadius(16).margin(5)
            }.width('100%').aspectRatio(1).clip(true).borderRadius(9)
              .accessibilityText((this.picked(f) ? '移出精选 ' : '加入精选 ') + day(f.stamp))
              .enabled(!this.paused).onClick(() => this.onToggle(f))
          }
        }, (f: Frame) => f.key())
      }.lanes(galleryColumns(this.paneWidth), 4).layoutWeight(1).width('100%')
        .onReachEnd(() => {
          if (this.selecting && this.pickerCount && !this.warning) this.load()
        })
      if (this.loading) {
        LoadingProgress().width(26).height(26).color($r('app.color.icon_accent'))
      } else if (this.spaceDenied) {
        Text('当前账号暂未开通共享空间').fontSize(14).fontColor($r('app.color.text_secondary'))
        if (this.onSwitchPersonal) {
          Button('切回个人空间').height(36).onClick(() => this.onSwitchPersonal?.())
            .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
        }
      } else if (this.warning || (!this.pickerCount && this.more)) {
        Button(this.warning ? '重试' : '继续查找照片').height(36).onClick(() => this.load())
          .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
      } else if (!this.pickerCount) {
        Text('此空间暂无照片').fontSize(14).fontColor($r('app.color.text_secondary'))
      }
    }.height('100%').width('100%').padding({ top: 10, bottom: 12, left: 12, right: 12 })
  }

  build() {
    Column() {
      if (this.selecting) {
        this.pickerPane()
      } else {
        Scroll() {
          Column({ space: 13 }) {
            this.story()
            if (this.warning) {
              Button('重新加载').height(36).enabled(!this.loading).onClick(() => this.load())
                .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
            }
            Row({ space: 8 }) {
              SymbolGlyph($r('sys.symbol.heart_fill')).fontSize('18vp').fontColor([$r('app.color.icon_accent')])
              Text('精选').fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
              Text(this.picks.length + ' / 24').fontSize(13).fontColor($r('app.color.text_muted')).layoutWeight(1)
              Button('选择照片').fontSize(13).height(38).padding({ left: 14, right: 14 })
                .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
                .onClick(() => this.choose())
            }.width('100%').margin({ top: 6 })
            Text(this.isolated ? '仅供演示，不更换你的桌面照片。' :
              '「精选」卡片只轮播你选择的照片。也可以在看大图时点爱心。')
              .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%').lineHeight(21)
            if (this.picks.length) { this.choices() }
            if (!this.isolated) {
              Text('长按帧藏图标添加卡片。「精彩时刻」从个人空间、共享空间和「共享给我」自动选片，每天分早、中、晚换组。桌面照片旁人也能看到。')
                .fontSize(13).fontColor($r('app.color.text_muted')).width('100%').lineHeight(21)
            }
          }.padding({ left: 16, right: 16, top: 10, bottom: 25 }).width('100%')
        }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
      }
    }.width('100%').height('100%')
      .onAreaChange((_: Area, area: Area) => {
        if (Number(area.width) > 0) this.paneWidth = Number(area.width)
        if (Number(area.height) > 0) this.paneHeight = Number(area.height)
      })
  }
}
