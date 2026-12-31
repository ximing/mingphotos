import { sampleImage } from '../core/Sample'
import { Frame, clock, day, companion, Selection, frameIndex, canDeletePhoto } from '../core/Library'
import { Library } from '../core/Media'
import { RequestCanceledError } from '../core/Wire'
import { Hinge, sizeLabel } from '../core/Discovery'
import { viewerSlots } from '../core/Layout'
import { Feed, Thumb } from './Feed'
import { SymbolGlyphModifier } from '@kit.ArkUI'
import { DetailAction, Player, PlayerMenu } from './Player'

class StillDecodeModifier implements AttributeModifier<ImageAttribute> {
  private full: boolean
  private size: ImageSourceSize

  constructor(full: boolean, size: ImageSourceSize) {
    this.full = full
    this.size = size
  }

  applyNormalAttribute(instance: ImageAttribute): void {
    if (this.full) {
      instance.sourceSize(this.size)
    }
  }
}

@Component
struct Still {
  library?: Library
  item: Frame = new Frame()
  @Prop @Watch('refresh') full: boolean = false
  @Prop @Watch('onActiveChange') active: boolean = false
  @Prop screenWidth: number = 360
  @Prop screenHeight: number = 720
  @State private url: string = ''
  @State private error: string = ''
  @State private waiting: boolean = false
  @State private zoom: number = 1
  @State private offsetX: number = 0
  @State private offsetY: number = 0
  private base: number = 1
  private step: number = 0
  private startOffsetX: number = 0
  private startOffsetY: number = 0
  private viewW: number = 0
  private viewH: number = 0
  private imgW: number = 0
  private imgH: number = 0
  private fitW: number = 0
  private fitH: number = 0
  private cancelTask?: () => void
  private local: boolean = false
  private localFailed: boolean = false

  aboutToAppear(): void { this.refresh() }

  aboutToDisappear(): void {
    ++this.step
    this.abortPending()
  }

  private abortPending(): void {
    if (this.cancelTask) {
      const cancel = this.cancelTask
      this.cancelTask = undefined
      cancel()
    }
  }

  onActiveChange(): void {
    if (!this.active) {
      this.zoom = 1
      this.base = 1
      this.offsetX = 0
      this.offsetY = 0
    }
  }

  private recomputeFit(): void {
    const vw = this.viewW > 0 ? this.viewW : this.screenWidth
    const vh = this.viewH > 0 ? this.viewH : this.screenHeight
    const nw = this.imgW > 0 ? this.imgW : this.item.width
    const nh = this.imgH > 0 ? this.imgH : this.item.height
    if (nw > 0 && nh > 0 && vw > 0 && vh > 0) {
      const scale = Math.min(vw / nw, vh / nh)
      this.fitW = nw * scale
      this.fitH = nh * scale
    } else {
      this.fitW = vw
      this.fitH = vh
    }
  }

  private maxOffsetX(): number {
    const vw = this.viewW > 0 ? this.viewW : this.screenWidth
    const fw = this.fitW > 0 ? this.fitW : vw
    return Math.max(0, (fw * this.zoom - vw) / 2)
  }

  private maxOffsetY(): number {
    const vh = this.viewH > 0 ? this.viewH : this.screenHeight
    const fh = this.fitH > 0 ? this.fitH : vh
    return Math.max(0, (fh * this.zoom - vh) / 2)
  }

  private clampOffset(): void {
    if (this.zoom <= 1) {
      this.offsetX = 0
      this.offsetY = 0
      return
    }
    const mx = this.maxOffsetX()
    const my = this.maxOffsetY()
    this.offsetX = Math.max(-mx, Math.min(mx, this.offsetX))
    this.offsetY = Math.max(-my, Math.min(my, this.offsetY))
  }

  private decodeSize(): ImageSourceSize {
    const maxSide = Math.max(360, Math.round(Math.max(this.screenWidth, this.screenHeight) * 2))
    const iw = this.item.width
    const ih = this.item.height
    if (iw > 0 && ih > 0) {
      if (iw >= ih) {
        return { width: maxSide, height: Math.max(1, Math.round(maxSide * ih / iw)) }
      }
      return { width: Math.max(1, Math.round(maxSide * iw / ih)), height: maxSide }
    }
    return { width: maxSide, height: maxSide }
  }

  async refresh(): Promise<void> {
    if (!this.library || this.item.sample) return
    this.abortPending()
    const step = ++this.step
    const size = this.full ? 'full' : 'xl'
    this.local = false
    if (!this.localFailed && !this.item.video()) {
      this.waiting = true
      const uri = await this.library.local.original(this.item)
      if (this.step !== step) return
      if (uri) {
        this.local = true
        this.url = uri
        this.error = ''
        this.waiting = false
        return
      }
    }
    const cached = this.library.peekPicture(this.item, size)
    if (cached) {
      this.url = cached
      this.error = ''
      this.waiting = false
      return
    }
    this.waiting = true
    this.error = ''
    try {
      const task = this.library.acquirePicture(this.item, size)
      this.cancelTask = task.cancel
      const url = await task.promise
      if (this.step === step) {
        this.cancelTask = undefined
        this.url = url
      }
    } catch (err) {
      if (this.step !== step || err instanceof RequestCanceledError) return
      this.cancelTask = undefined
      if (this.full) {
        this.error = (err as Error).message
      } else {
        try {
          const fallback = this.library.acquirePicture(this.item, 'm')
          this.cancelTask = fallback.cancel
          const url = await fallback.promise
          if (this.step === step) {
            this.cancelTask = undefined
            this.url = url
          }
        } catch (fallbackErr) {
          if (this.step !== step || fallbackErr instanceof RequestCanceledError) return
          this.cancelTask = undefined
          this.error = '预览不可用，请尝试原图'
        }
      }
    } finally {
      if (this.step === step) this.waiting = false
    }
  }

  build() {
    Stack() {
      if (this.url || this.item.sample) {
        Image(this.item.sample ? sampleImage(this.item.sample) : this.url)
          .objectFit(ImageFit.Contain)
          .autoResize(true)
          .attributeModifier(new StillDecodeModifier(this.full, this.decodeSize()))
          .width('100%').height('100%')
          .translate({ x: this.offsetX, y: this.offsetY })
          .scale({ x: this.zoom, y: this.zoom })
          .onComplete((e) => {
            if (!e || e.loadingStatus !== 1) return
            if (e.width > 0 && e.height > 0) {
              this.imgW = e.width
              this.imgH = e.height
            }
            if (e.contentWidth > 0 && e.contentHeight > 0) {
              try {
                const ui = this.getUIContext()
                this.fitW = ui.px2vp(e.contentWidth)
                this.fitH = ui.px2vp(e.contentHeight)
              } catch (_) {
                this.recomputeFit()
              }
            } else {
              this.recomputeFit()
            }
            this.clampOffset()
          })
          .onError(() => {
            if (this.local) {
              this.localFailed = true
              this.url = ''
              this.refresh()
            } else this.error = '这张图片暂时无法显示'
          })
          .gesture(GestureGroup(GestureMode.Exclusive,
            PinchGesture({ fingers: 2, distance: 1 })
              .onActionStart(() => { this.base = this.zoom })
              .onActionUpdate((e: GestureEvent) => {
                this.zoom = Math.min(4, Math.max(1, this.base * e.scale))
                this.clampOffset()
              })
              .onActionEnd(() => {
                if (this.zoom <= 1.02) this.zoom = 1
                this.clampOffset()
              }),
            TapGesture({ count: 2 }).onAction(() => {
              if (this.zoom > 1) {
                this.zoom = 1
                this.base = 1
                this.offsetX = 0
                this.offsetY = 0
              } else {
                this.zoom = 2
                this.base = 2
                this.clampOffset()
              }
            }),
            PanGesture({ fingers: 1, distance: 3 }).tag('still_pan')
              .onActionStart(() => {
                this.startOffsetX = this.offsetX
                this.startOffsetY = this.offsetY
              })
              .onActionUpdate((e: GestureEvent) => {
                if (this.zoom <= 1) return
                this.offsetX = this.startOffsetX + e.offsetX
                this.offsetY = this.startOffsetY + e.offsetY
                this.clampOffset()
              })))
          .onGestureRecognizerJudgeBegin((event: BaseGestureEvent, current: GestureRecognizer): GestureJudgeResult => {
            if (current.getTag() !== 'still_pan') return GestureJudgeResult.CONTINUE
            if (this.zoom <= 1) return GestureJudgeResult.REJECT
            const pan = event as PanGestureEvent
            const dx = pan.offsetX ?? 0
            const dy = pan.offsetY ?? 0
            const horizontal = Math.abs(dx) > Math.abs(dy)
            const maxX = this.maxOffsetX()
            if (maxX <= 1 && horizontal) return GestureJudgeResult.REJECT
            if (horizontal && dx > 0 && this.offsetX >= maxX - 1) return GestureJudgeResult.REJECT
            if (horizontal && dx < 0 && this.offsetX <= -maxX + 1) return GestureJudgeResult.REJECT
            return GestureJudgeResult.CONTINUE
          })
      }
      if (this.waiting) {
        LoadingProgress().width(32).height(32).color($r('app.color.icon_accent'))
      }
      if (this.error) {
        Text(this.error).padding(14).fontColor($r('app.color.error_text')).fontSize(14)
          .backgroundColor($r('app.color.bg_surface')).borderRadius(12).onClick(() => this.refresh())
      }
    }.width('100%').height('100%').clip(true)
      .onAreaChange((_: Area, area: Area) => {
        const w = Number(area.width)
        const h = Number(area.height)
        if (w > 0 && h > 0) {
          this.viewW = w
          this.viewH = h
          this.recomputeFit()
          this.clampOffset()
        }
      })
  }
}

// Keep drag feedback local to the thumbnails. Only a tap or a settled
// selection may move the Swiper and start a photo or video request.
@Component
struct Filmstrip {
  feed: Feed<Frame> = new Feed<Frame>()
  library?: Library
  @Prop @Watch('follow') selected: number = 0
  @Prop @Watch('follow') slots: number = 0
  pick: (index: number) => void = () => {}
  private scroller: Scroller = new Scroller()
  private dragging: boolean = false
  @State private center: number = 0

  aboutToAppear(): void { this.center = this.selected }

  follow(): void {
    this.dragging = false
    this.center = this.selected
    if (this.selected < this.feed.totalCount()) {
      this.scroller.scrollToIndex(this.selected, false, ScrollAlign.CENTER)
    }
  }

  private settle(): void {
    if (!this.dragging) return
    this.dragging = false
    if (this.center !== this.selected) this.pick(this.center)
  }

  build() {
    List({ scroller: this.scroller, initialIndex: this.selected, space: 6 }) {
      LazyForEach(this.feed, (f: Frame, index: number) => {
        ListItem() {
          Stack() {
            Thumb({ library: this.library, item: f, compact: true }).reuseId('viewer_thumb')
          }.width(46).height(46).borderRadius(9).clip(true)
            .opacity(this.center === index ? 1 : 0.62)
            .border({ width: this.center === index ? 2 : 0, color: $r('app.color.brand_accent') })
        }.width(46).height(46).accessibilityText('查看第 ' + (index + 1) + ' 项')
          .onClick(() => {
            this.dragging = false
            if (index === this.selected) this.follow()
            else this.pick(index)
          })
      }, (f: Frame) => f.selectionKey())
    }.listDirection(Axis.Horizontal).height(48).width(this.slots * 52 - 6)
      .scrollBar(BarState.Off).cachedCount(2).scrollSnapAlign(ScrollSnapAlign.CENTER)
      .onScrollStart(() => { this.dragging = true })
      .onScrollIndex((_first: number, _last: number, center: number) => {
        if (this.dragging && center >= 0 && center < this.feed.totalCount()) this.center = center
      })
      .onScrollStop(() => this.settle())
  }
}

@Component
export struct Viewer {
  library?: Library
  @Prop @Watch('update') frames: Frame[] = []
  @Prop picks: Selection[] = []
  @Prop canLoad: boolean = false
  @Prop loading: boolean = false
  @Prop continuous: boolean = false
  @Prop hinge: Hinge = new Hinge()
  @Prop screenWidth: number = 360
  @Prop screenHeight: number = 720
  initial: number = 0
  onClose: () => void = () => {}
  onViewed: (key: string) => void = () => {}
  @Prop deleting: boolean = false
  @Prop allowMoment: boolean = false
  onDelete: (item: Frame) => void = () => {}
  onPublishMoment: (item: Frame) => void = () => {}
  onToggle: (item: Frame) => void = () => {}
  onNextPage: () => void = () => {}
  @State private details: boolean = false
  @State private menuOpen: boolean = false
  @State private menuItems: DetailAction[] = []
  private menuKey: string = ''
  private playerMenu: PlayerMenu = new PlayerMenu()
  private slots(): number { return viewerSlots(this.screenWidth, this.screenHeight, this.hinge) }

  private metadata(): string {
    const f = this.current()
    const kind = f.video() ? '视频' : (f.kind === 'live' ? '动态照片' : '照片')
    return kind + (f.width > 0 && f.height > 0 ? '  ·  ' + f.width + ' × ' + f.height : '') +
      (f.size > 0 ? '  ·  ' + sizeLabel(f.size) : '') + (f.sample ? '  ·  离线演示' : f.sharedAlbum ? '  ·  共享给我' : f.team ? '  ·  共享空间' : '  ·  个人空间')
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
    this.at = Math.max(0, Math.min(this.initial, this.frames.length - 1))
    this.auto = this.continuous
    this.details = this.hinge.left > 0 || this.hinge.top > 0
    this.playing = this.current().video()
    this.feed.update(this.frames)
    setTimeout(() => this.preload(), 0)
  }

  update(): void {
    const key = this.feed.items[this.at]?.selectionKey() ?? ''
    const next = frameIndex(this.frames, key, this.at)
    this.feed.sync(this.frames, (f: Frame) => f.selectionKey())
    if (next >= 0 && next !== this.at) {
      this.at = next
      this.swipe.changeIndex(next, false)
    }
    if (this.waitForNext && this.at + 1 < this.frames.length) {
      this.waitForNext = false
      this.swipe.showNext()
    }
  }

  private preload(): void {
    if (this.canLoad && !this.loading && this.at + 5 >= this.frames.length) this.onNextPage()
  }

  private current(): Frame { return this.frames[this.at] ?? new Frame() }
  private chosen(): boolean {
    return this.picks.some((p: Selection) => p.key === this.current().selectionKey())
  }
  private paired(): Frame | undefined { return companion(this.current(), this.frames) }
  private playable(): Frame { return this.paired() ?? this.current() }
  private jump(index: number): void {
    if (index === this.at || !this.frames[index]) return
    this.choose(index)
    this.swipe.changeIndex(index, false)
  }

  private choose(index: number): void {
    if (this.at === index || !this.frames[index]) return
    this.menuOpen = false
    this.waitForNext = false
    this.at = index
    this.onViewed(this.current().selectionKey())
    this.full = false
    this.playing = this.current().video()
    this.embedded = false
    this.preload()
  }

  private finish(): void {
    if (!this.current().video()) {
      this.menuOpen = false
      this.playing = false
    } else if (this.auto && this.at + 1 < this.frames.length) {
      this.swipe.showNext()
    } else if (this.auto && this.canLoad) {
      this.waitForNext = true
      this.onNextPage()
    }
  }

  @Builder
  round(icon: Resource, label: string, action: () => void, liked: boolean = false) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon).fontSize('22vp').fontColor([$r('app.color.icon_accent')])
    }.width(44).height(44).backgroundColor(liked ? $r('app.color.bg_chip_active') : $r('app.color.bg_chip'))
      .accessibilityText(label)
      .onClick(action)
  }

  private openMore(): void {
    const item = this.current()
    if (this.deleting || !item.id) return
    this.menuKey = item.selectionKey()
    this.menuItems = this.actionsFor(item)
    this.menuOpen = true
  }

  private perform(action: DetailAction): void {
    // Continuous playback can advance while the menu is visible.
    this.menuOpen = false
    if (this.deleting || this.menuKey !== this.current().selectionKey()) return
    this.menuKey = ''
    action.run()
  }

  private actionsFor(item: Frame): DetailAction[] {
    const items: DetailAction[] = []
    items.push({
      title: this.details ? '收起详情' : '查看详情', icon: $r('sys.symbol.info_circle'),
      run: () => { this.details = !this.details }
    })
    if (this.playing) {
      const playback = this.playerMenu.read?.() ?? []
      for (const action of playback) items.push(action)
    }
    if (item.video()) {
      items.push({
        title: this.auto ? '关闭连续播放' : '开启连续播放', icon: $r('sys.symbol.repeat'),
        run: () => { this.auto = !this.auto; this.waitForNext = false }
      })
    } else if (!this.playing) {
      if (!item.sample) {
        items.push({
          title: this.full ? '查看预览' : '查看原图', icon: $r('sys.symbol.picture'),
          run: () => { this.full = !this.full }
        })
      }
      const companionClip = this.paired()
      if (item.kind === 'live' || companionClip) {
        items.push({
          title: companionClip ? '试播同名短片' : '播放动态', icon: $r('sys.symbol.livephoto'),
          run: () => { this.embedded = false; this.playing = true }
        })
      } else if (!item.sample && /\.jpe?g$/i.test(item.name)) {
        items.push({
          title: '查找内嵌动态', icon: $r('sys.symbol.livephoto'),
          run: () => { this.embedded = true; this.playing = true }
        })
      }
    }
    // A sparse search can scan a page without adding another match.
    if (this.canLoad && !this.loading && this.at + 1 === this.frames.length) {
      items.push({ title: '加载下一页', icon: $r('sys.symbol.chevron_right'), run: () => this.onNextPage() })
    }
    if (!this.library?.demo && this.allowMoment && item.id > 0) {
      items.push({
        title: '发布到 Moment', icon: $r('sys.symbol.paperplane'),
        run: () => this.onPublishMoment(item)
      })
    }
    if (!this.library?.demo && !this.playing && canDeletePhoto(item)) {
      items.push({
        title: '删除群晖原片', icon: $r('sys.symbol.trash'), destructive: true,
        run: () => this.onDelete(item)
      })
    }
    return items
  }

  @Builder
  moreMenu() {
    Menu() {
      ForEach(this.menuItems, (item: DetailAction) => {
        MenuItem({
          content: item.title,
          symbolStartIcon: new SymbolGlyphModifier(item.icon)
            .fontColor([item.destructive ? $r('app.color.error_text') : $r('app.color.icon_accent')])
        })
          .contentFontColor(item.destructive ? $r('app.color.error_text') : $r('app.color.text_primary'))
          .onClick(() => this.perform(item))
      }, (item: DetailAction) => item.title)
    }
  }

  build() {
    Column() {
      Row() {
        this.round($r('sys.symbol.arrow_left'), '返回', this.onClose)
        Column({ space: 4 }) {
          Text(day(this.current().stamp)).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
            .maxLines(1).minFontSize(12).maxFontSize(16)
          Text(clock(this.current().stamp) + '  ·  ' + (this.at + 1) + ' / ' + this.frames.length)
            .fontColor($r('app.color.text_secondary')).fontSize(12)
        }.layoutWeight(1)
        Button({ type: ButtonType.Circle }) {
          if (this.deleting) {
            LoadingProgress().width(22).height(22).color($r('app.color.icon_accent'))
          } else {
            Row({ space: 3 }) {
              Circle().width(4).height(4).fill($r('app.color.icon_accent'))
              Circle().width(4).height(4).fill($r('app.color.icon_accent'))
              Circle().width(4).height(4).fill($r('app.color.icon_accent'))
            }
          }
        }.width(44).height(44).backgroundColor($r('app.color.bg_chip'))
          .accessibilityText(this.deleting ? '正在删除' : '更多')
          .onClick(() => this.openMore())
          .bindMenu(this.menuOpen, this.moreMenu, {
            placement: Placement.BottomRight,
            onDisappear: () => { this.menuOpen = false; this.menuItems = [] }
          })
      }.padding({ left: 12, right: this.hinge.left ? this.screenWidth - this.hinge.left + 12 : 12 })
        .height(this.screenHeight < 480 ? 48 : 62).width('100%')
      Flex({ direction: this.hinge.left ? FlexDirection.Row : FlexDirection.Column }) {
        Swiper(this.swipe) {
          LazyForEach(this.feed, (f: Frame, index: number) => {
            Stack() {
              if (this.at === index && this.playing) {
                Player({ library: this.library, item: this.playable(), embedded: this.embedded, menu: this.playerMenu,
                  onEnd: () => this.finish(), onExit: () => { this.playing = false } })
              } else {
                Still({
                  library: this.library,
                  item: f,
                  full: this.at === index && this.full,
                  active: this.at === index,
                  screenWidth: this.screenWidth,
                  screenHeight: this.screenHeight
                })
                if (f.video()) {
                  Button({ type: ButtonType.Circle }) {
                    SymbolGlyph($r('sys.symbol.play_fill')).fontSize('25vp').fontColor([$r('app.color.brand_on_accent')])
                  }.height(62).width(62).backgroundColor($r('app.color.brand_accent')).accessibilityText('播放')
                    .onClick(() => { this.playing = true })
                }
              }
            }.width('100%').height('100%')
          }, (f: Frame, index: number) => f.key() + '_' + index)
        }.loop(false).indicator(false).index(this.at).cachedCount(1).flexGrow(1).flexBasis(0)
          .width(this.hinge.left ? undefined : '100%').height(this.hinge.left ? '100%' : undefined)
          .onChange((i: number) => this.choose(i))
        Column({ space: 8 }) {
          if (this.details) {
            Text(this.metadata()).fontSize(13).fontColor($r('app.color.brand_text')).maxLines(2).textAlign(TextAlign.Center)
          }
          if (this.slots() >= 2 && this.frames.length > 1) {
            Filmstrip({ library: this.library, feed: this.feed, selected: this.at, slots: this.slots(),
              pick: (index: number) => this.jump(index) })
          }
          if ((this.hinge.left || (this.hinge.top && this.screenHeight - this.hinge.bottom >= 255)) && this.frames.length > 1) {
            Row({ space: 24 }) {
              this.round($r('sys.symbol.chevron_left'), '上一项', (): void => { this.swipe.showPrevious() })
              Text((this.at + 1) + ' / ' + this.frames.length).fontColor($r('app.color.text_secondary')).fontSize(14)
              this.round($r('sys.symbol.chevron_right'), '下一项', (): void => { this.swipe.showNext() })
            }
          }
          Row({ space: 10 }) {
            Text(this.current().name).fontSize(13).fontColor($r('app.color.text_secondary'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
              .textAlign(this.current().video() ? TextAlign.Center : TextAlign.Start)
            if (this.canLoad && this.loading && this.at + 1 === this.frames.length) {
              LoadingProgress().width(22).height(22).color($r('app.color.icon_accent'))
            }
            if (!this.current().video()) {
              if (this.chosen()) {
                this.round($r('sys.symbol.heart_fill'), '移出精选', () => this.onToggle(this.current()), true)
              } else {
                this.round($r('sys.symbol.heart'), '加入精选', () => this.onToggle(this.current()))
              }
            }
          }.width('100%').padding({ left: 6, right: 2 })
        }.width(this.hinge.left ? this.screenWidth - this.hinge.left : '100%')
          .height(this.hinge.top ? this.screenHeight - this.hinge.top : this.hinge.left ? '100%' : undefined)
          .padding({
            left: 10 + this.hinge.right - this.hinge.left,
            right: 10,
            top: 6 + this.hinge.bottom - this.hinge.top,
            bottom: this.screenHeight < 480 ? 4 : 12
          })
          .justifyContent(FlexAlign.Center).flexShrink(0)
      }.layoutWeight(1).width('100%')
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).enabled(!this.deleting)
  }
}
