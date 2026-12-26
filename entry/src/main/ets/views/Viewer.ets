import { sampleImage } from '../core/Sample'
import { Frame, clock, day, companion, Selection } from '../core/Library'
import { Library } from '../core/Media'
import { Hinge, sizeLabel } from '../core/Discovery'
import { viewerSlots } from '../core/Layout'
import { Feed, Thumb } from './Feed'
import { Player } from './Player'

@Component
struct Still {
  library?: Library
  item: Frame = new Frame()
  @Prop @Watch('refresh') full: boolean = false
  @State private url: string = ''
  @State private error: string = ''
  @State private waiting: boolean = false
  @State private zoom: number = 1
  private base: number = 1
  private step: number = 0

  aboutToAppear(): void { this.refresh() }

  async refresh(): Promise<void> {
    if (!this.library || this.item.sample) return
    const step = ++this.step
    this.waiting = true
    this.error = ''
    try {
      const url = await this.library.picture(this.item, this.full ? 'full' : 'xl')
      if (this.step === step) this.url = url
    } catch (err) {
      if (this.step !== step) return
      if (this.full) {
        this.error = (err as Error).message
      } else {
        try {
          const url = await this.library.picture(this.item, 'm')
          if (this.step === step) this.url = url
        } catch (_) { this.error = '预览不可用，请尝试原图' }
      }
    } finally { if (this.step === step) this.waiting = false }
  }

  build() {
    Stack() {
      if (this.url || this.item.sample) {
        Image(this.item.sample ? sampleImage(this.item.sample) : this.url).objectFit(ImageFit.Contain).width('100%').height('100%')
          .scale({x: this.zoom, y: this.zoom})
          .onError(() => { this.error = '这张图片暂时无法显示' })
          .gesture(GestureGroup(GestureMode.Exclusive,
            PinchGesture().onActionStart(() => {this.base = this.zoom})
              .onActionUpdate((e: GestureEvent) => {this.zoom = Math.min(4, Math.max(1, this.base * e.scale))}),
            TapGesture({count: 2}).onAction(() => {this.zoom = this.zoom > 1 ? 1 : 2})))
      }
      if (this.waiting) {
        LoadingProgress().width(32).height(32).color(Color.White)
      }
      if (this.error) {
        Text(this.error).padding(14).fontColor(Color.White).fontSize(14)
          .backgroundColor('#B8152222').borderRadius(12).onClick(() => this.refresh())
      }
    }.width('100%').height('100%').clip(true)
  }
}

@Component
export struct Viewer {
  library?: Library
  @Prop @Watch('update') frames: Frame[] = []
  @Prop picks: Selection[] = []
  @Prop canLoad: boolean = false
  @Prop continuous: boolean = false
  @Prop hinge: Hinge = new Hinge()
  @Prop screenWidth: number = 360
  @Prop screenHeight: number = 720
  initial: number = 0
  onClose: () => void = () => {}
  onToggle: (item: Frame) => void = () => {}
  onNextPage: () => void = () => {}
  @State private details: boolean = false
  private slots(): number { return viewerSlots(this.screenWidth, this.screenHeight, this.hinge) }

  private nearby(): number[] {
    const count = this.slots()
    const from = Math.max(0, Math.min(this.at - Math.floor(count / 2), this.frames.length - count))
    const indices: number[] = []
    for (let i = from; i < Math.min(this.frames.length, from + count); i++) indices.push(i)
    return indices
  }

  private metadata(): string {
    const f = this.current()
    const kind = f.video() ? '视频' : (f.kind === 'live' ? '动态照片' : '照片')
    return kind + (f.width > 0 && f.height > 0 ? '  ·  ' + f.width + ' × ' + f.height : '') +
      (f.size > 0 ? '  ·  ' + sizeLabel(f.size) : '') + (f.sample ? '  ·  离线演示' : f.team ? '  ·  共享空间' : '  ·  个人空间')
  }

  @State private at: number = 0
  @State private full: boolean = false
  @State private playing: boolean = false
  @State private embedded: boolean = false
  @State private auto: boolean = false
  private feed: Feed<Frame> = new Feed<Frame>()
  private swipe: SwiperController = new SwiperController()
  private waitForNext: boolean = false

  aboutToAppear(): void {
    this.at = Math.min(this.initial, this.frames.length - 1)
    this.auto = this.continuous
    this.playing = this.current().video()
    this.feed.update(this.frames)
    setTimeout(() => this.preload(), 0)
  }

  update(): void {
    this.feed.update(this.frames)
    if (this.waitForNext && this.at + 1 < this.frames.length) {
      this.waitForNext = false
      this.swipe.showNext()
    }
  }

  private preload(): void {
    if (this.canLoad && this.at + 5 >= this.frames.length) this.onNextPage()
  }

  private current(): Frame { return this.frames[this.at] ?? new Frame() }
  private chosen(): boolean {
    return this.picks.some((p: Selection) => p.key === this.current().key())
  }
  private paired(): Frame | undefined { return companion(this.current(), this.frames) }
  private playable(): Frame { return this.paired() ?? this.current() }
  private choose(index: number): void {
    if (this.at === index) return
    this.waitForNext = false
    this.at = index
    this.full = false
    this.playing = this.current().video()
    this.embedded = false
    this.preload()
  }

  private finish(): void {
    if (!this.current().video()) {
      this.playing = false
    } else if (this.auto && this.at + 1 < this.frames.length) {
      this.swipe.showNext()
    } else if (this.auto && this.canLoad) {
      this.waitForNext = true
      this.onNextPage()
    }
  }

  @Builder
  round(icon: Resource, label: string, action: () => void) {
    Button({type: ButtonType.Circle}) {
      Image(icon).width(22).height(22)
    }.width(44).height(44).backgroundColor('#1DF0FFFF').accessibilityText(label)
      .onClick(action)
  }

  private highlight(label: string): boolean {
    return label === 'auto' ? this.auto : label === 'full' ? this.full : label === 'pick' && this.chosen()
  }

  @Builder
  option(label: string, action: () => void) {
    Button(label === 'auto' ? (this.auto ? '连续播放已开' : '连续播放') :
      label === 'full' ? (this.full ? '查看预览' : '查看原图') :
      label === 'pick' ? (this.chosen() ? '已加入桌面精选' : '加入桌面精选') : label)
      .fontColor(this.highlight(label) ? '#96EAD1' : '#EFF6F4').fontSize(13)
      .backgroundColor(this.highlight(label) ? '#19463F' : '#22302E').height(38).onClick(action)
  }

  build() {
    Column() {
      Row() {
        this.round($r('app.media.ic_back'), '返回', this.onClose)
        if (!this.current().video() && (this.hinge.left || this.screenWidth) >= 360) {
          Blank().width(44)
        }
        Column({space: 4}) {
          Text(day(this.current().stamp)).fontSize(16).fontWeight(FontWeight.Medium).fontColor('#FFFFFF')
            .maxLines(1).minFontSize(12).maxFontSize(16)
          Text(clock(this.current().stamp) + '  ·  ' + (this.at + 1) + ' / ' + this.frames.length)
            .fontColor('#A7B7B3').fontSize(12)
        }.layoutWeight(1)
        this.round($r('app.media.ic_info'), '查看详情', () => { this.details = !this.details })
        if (!this.current().video()) {
          if (this.chosen()) { this.round($r('app.media.ic_liked'), '移出桌面精选', () => this.onToggle(this.current())) }
          else { this.round($r('app.media.ic_heart'), '加入桌面精选', () => this.onToggle(this.current())) }
        }
      }.padding({left: 12, right: this.hinge.left ? this.screenWidth - this.hinge.left + 12 : 12})
        .height(this.screenHeight < 480 ? 48 : 62).width('100%')
      Flex({direction: this.hinge.left ? FlexDirection.Row : FlexDirection.Column}) {
      Swiper(this.swipe) {
        LazyForEach(this.feed, (f: Frame, index: number) => {
          Stack() {
            if (this.at === index && this.playing) {
              Player({ library: this.library, item: this.playable(), embedded: this.embedded,
                onEnd: () => this.finish(), onExit: () => { this.playing = false } })
            } else {
              Still({library: this.library, item: f, full: this.at === index && this.full})
              if (f.video() || f.kind === 'live') {
                Button({type: ButtonType.Circle}) {
                  Image($r('app.media.ic_play')).width(25)
                }.height(62).width(62).backgroundColor('#79071616').accessibilityText('播放')
                  .onClick(() => { this.playing = true })
              }
            }
          }.width('100%').height('100%')
        }, (f: Frame, index: number) => f.key() + '_' + index)
      }.loop(false).indicator(false).index(this.at).cachedCount(1).flexGrow(1).flexBasis(0)
        .width(this.hinge.left ? undefined : '100%').height(this.hinge.left ? '100%' : undefined)
      .onChange((i: number) => this.choose(i))
      Column({space: 8}) {
        if (this.details || this.hinge.left || this.hinge.top) {
          Text(this.metadata()).fontSize(13).fontColor('#AAE2D2').maxLines(2).textAlign(TextAlign.Center)
        }
        if (this.slots() >= 2 && this.frames.length > 1) {
          Row({space: 6}) {
            ForEach(this.nearby(), (index: number) => {
              Stack() {
                Thumb({library: this.library, item: this.frames[index], compact: true})
              }.width(46).height(46).opacity(index === this.at ? 1 : 0.62).borderRadius(9)
                .border({width: index === this.at ? 2 : 0, color: '#AFE9D8'}).clip(true)
                .onClick(() => this.swipe.changeIndex(index, false))
            }, (i: number) => this.frames[i].key())
          }.height(48)
        }
        if ((this.hinge.left || (this.hinge.top && this.screenHeight - this.hinge.bottom >= 255)) && this.frames.length > 1) {
          Row({space: 24}) {
            this.round($r('app.media.ic_left'), '上一项', (): void => { this.swipe.showPrevious() })
            Text((this.at + 1) + ' / ' + this.frames.length).fontColor('#DDE8E5').fontSize(14)
            this.round($r('app.media.ic_right'), '下一项', (): void => { this.swipe.showNext() })
          }
        }
        Text(this.current().name).fontSize(13).fontColor('#A7B7B3').maxLines(1)
          .textOverflow({overflow: TextOverflow.Ellipsis})
        Scroll() {
        Row({space: 9}) {
          if (this.current().video()) {
            this.option('auto', () => {
              this.auto = !this.auto
              this.waitForNext = false
            })
            if (!this.playing) {
              this.option('播放', () => { this.playing = true })
            }
          } else if (this.playing) {
            this.option('回到照片', () => {this.playing = false})
          } else {
            if (!this.current().sample) {
              this.option('full', () => { this.full = !this.full })
            }
            if (this.current().kind === 'live' || this.paired()) {
              this.option(this.paired() ? '试播同名短片' : '播放动态', () => {
                this.embedded = false
                this.playing = true
              })
            } else if (!this.current().sample && /\.jpe?g$/i.test(this.current().name)) {
              this.option('查找内嵌动态', () => { this.embedded = true; this.playing = true })
            }
            if (this.current().sample && this.current().kind !== 'live') {
              this.option('pick', () => this.onToggle(this.current()))
            }
          }
        }.height(40)
        }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).height(41).width('100%')
      }.width(this.hinge.left ? this.screenWidth - this.hinge.left : '100%')
        .height(this.hinge.top ? this.screenHeight - this.hinge.top : this.hinge.left ? '100%' : undefined)
        .padding({left: 10 + this.hinge.right - this.hinge.left, right: 10,
          top: 6 + this.hinge.bottom - this.hinge.top, bottom: this.screenHeight < 480 ? 4 : 12})
        .justifyContent(FlexAlign.Center).flexShrink(0)
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%').backgroundColor('#0C1314')
  }
}
