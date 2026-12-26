import { sampleImage } from '../core/Sample'
import { fileUri } from '@kit.CoreFileKit'
import { formProvider } from '@kit.FormKit'
import { day, Frame, galleryColumns, Selection } from '../core/Library'
import { calendarDay, canAddPair, cardQueue, memories, yearsAgo } from '../core/Memories'
import { Library } from '../core/Media'
import { storyHeight } from '../core/Layout'

@Component
export struct MemoryCover {
  library?: Library
  frame: Frame = new Frame()
  @State private url: string = ''
  @State private failed: boolean = false

  aboutToAppear(): void { this.load() }

  private async load(): Promise<void> {
    if (!this.library || this.frame.sample) return
    try {
      this.url = await this.library.picture(this.frame, 'm')
    } catch (_) {
      try { this.url = await this.library.picture(this.frame, 'sm') }
      catch (_) { this.failed = true }
    }
  }

  build() {
    Stack() {
      if ((this.url || this.frame.sample) && !this.failed) {
        Image(this.frame.sample ? sampleImage(this.frame.sample) : this.url).objectFit(ImageFit.Cover).width('100%').height('100%')
          .onError(() => { this.failed = true })
      } else if (this.failed) {
        Text('暂无预览，点开查看').fontSize(13).fontColor('#DDEDE7')
      } else {
        LoadingProgress().width(29).height(29).color('#DEF0E7')
      }
    }.width('100%').height('100%').backgroundColor('#31584F')
  }
}

@Component
export struct Desk {
  library?: Library
  @Prop @Watch('refreshCatalog') frames: Frame[] = []
  @Prop @Watch('reload') team: boolean = false
  @Prop isolated: boolean = false
  @Prop picks: Selection[] = []
  pathFor: (p: Selection) => string = () => ''
  open: (p: Selection) => void = () => {}
  remove: (p: Selection) => void = () => {}
  openFrame: (f: Frame) => void = () => {}
  onToggle: (f: Frame, quiet?: boolean) => Promise<void> = async () => {}
  @StorageProp('foreground') @Watch('resume') private visible: boolean = true
  @State private paneWidth: number = 360
  @State private paneHeight: number = 640
  @State private today: Frame[] = []
  @State private history: Frame[] = []
  @State private current: number = 0
  @State private past: number = 0
  @State private loading: boolean = true
  @State private adding: boolean = false
  @State private warning: string = ''
  private recent: Frame[] = []
  private matches: Frame[] = []
  @State private now: Date = new Date()
  private timer: number = -1
  private sequence: number = 0

  aboutToAppear(): void { this.reload() }

  aboutToDisappear(): void {
    ++this.sequence
    clearTimeout(this.timer)
  }

  resume(): void {
    if (this.visible && calendarDay(new Date()) !== calendarDay(this.now)) this.reload()
  }

  reload(): void {
    this.now = new Date()
    clearTimeout(this.timer)
    const midnight = new Date(this.now.getFullYear(), this.now.getMonth(), this.now.getDate() + 1)
    this.timer = setTimeout(() => this.resume(), midnight.getTime() - this.now.getTime() + 1000)
    this.recent = []
    this.matches = []
    this.rebuild(false)
    this.warning = ''
    this.loading = true
    this.load(++this.sequence)
  }

  private async load(sequence: number): Promise<void> {
    const library = this.library
    if (!library) { this.loading = false; return }
    if (!this.frames.some((f: Frame) => f.team === this.team && !f.video())) {
      try {
        const page = await library.page(this.team, false, 0)
        if (sequence !== this.sequence) return
        this.recent = page.frames
        this.rebuild()
      } catch (_) {
        if (sequence !== this.sequence) return
        this.warning = '暂时无法读取近期照片'
      }
    }
    try {
      const matches = await library.history(this.team)
      if (sequence !== this.sequence) return
      this.matches = matches
      this.rebuild()
    } catch (_) {
      if (sequence !== this.sequence) return
      this.warning = '往年查询暂不可用，仅从已加载的照片中回顾'
    } finally {
      if (sequence === this.sequence) this.loading = false
    }
  }

  refreshCatalog(): void { this.rebuild() }

  private rebuild(keepPlace: boolean = true): void {
    const todayKey = keepPlace ? this.candidate(false)?.key() : ''
    const pastKey = keepPlace ? this.candidate(true)?.key() : ''
    const result = memories(this.frames.concat(this.recent), this.matches, this.team, this.now)
    this.today = result.today
    this.history = result.history
    this.current = Math.max(0, result.today.findIndex((f: Frame) => f.key() === todayKey))
    this.past = Math.max(0, result.history.findIndex((f: Frame) => f.key() === pastKey))
  }

  private candidate(history: boolean): Frame | undefined {
    return history ? this.history[this.past] : this.today[this.current]
  }

  private options(history: boolean): number {
    return history ? this.history.length : this.today.length
  }

  private next(history: boolean): void {
    if (this.options(history) < 2) return
    if (history) this.past = (this.past + 1) % this.history.length
    else this.current = (this.current + 1) % this.today.length
  }

  private toggleCandidate(history: boolean): void {
    const frame = this.candidate(history)
    if (frame && !frame.video() && !this.adding) this.onToggle(frame)
  }

  private showCandidate(history: boolean): void {
    const frame = this.candidate(history)
    if (frame) this.openFrame(frame)
  }

  private picked(f: Frame): boolean {
    return this.picks.some((p: Selection) => p.key === f.key())
  }

  private notify(message: string): void {
    try { this.getUIContext().getPromptAction().showToast({message: message, duration: 2400}) } catch (_) {}
  }

  private async addBoth(): Promise<void> {
    const a = this.candidate(false)
    const b = this.candidate(true)
    if (this.adding || !a || !b || !canAddPair(a, b, this.picks)) return
    this.adding = true
    const sequence = this.sequence
    let count = 0
    for (const frame of [a, b]) {
      if (sequence !== this.sequence) break
      try {
        await this.onToggle(frame, true)
        count++
      } catch (_) {}
    }
    this.adding = false
    if (sequence === this.sequence) this.notify(count === 2 ? '两张照片已加入桌面精选' :
      count ? '已加入一张，另一张请稍后重试' : '未能保存预览，请重试')
  }

  private preview(history: boolean): Selection | undefined {
    return cardQueue(this.picks, this.now, history)[0]
  }

  private manage(history: boolean): void {
    if (this.isolated) return
    try {
      formProvider.openFormManager({
        bundleName: 'plus.aimo.mingphotos', abilityName: 'MomentForm',
        parameters: {
          'ohos.extra.param.key.form_dimension': this.paneWidth >= 620 ? 3 : 2,
          'ohos.extra.param.key.form_name': history ? 'HistoryCard' : 'MemoryCard',
          'ohos.extra.param.key.module_name': 'entry'
        }
      })
    } catch (_) {
      this.notify('请在桌面长按映日图标，选择服务卡片')
    }
  }

  @Builder
  story(history: boolean) {
    Stack({alignContent: Alignment.TopStart}) {
      if (this.candidate(history)) {
        ForEach([this.candidate(history)!], (f: Frame) => {
          Stack({alignContent: Alignment.BottomStart}) {
            MemoryCover({library: this.library, frame: f})
            Column().width('100%').height('100%')
              .linearGradient({angle: 180, colors: [['#85051B1D', 0], ['#00051B1D', 0.4], ['#13051B1D', 0.6], ['#BA051B1D', 1]]})
            Column({space: 4}) {
              if (history) {
                Text(yearsAgo(f.stamp, this.now) + ' 年前').fontColor(Color.White).fontSize(23).fontWeight(FontWeight.Bold)
              }
              Row({space: 5}) {
                if (f.video() || f.kind === 'live') {
                  Image(f.video() ? $r('app.media.ic_play') : $r('app.media.ic_motion')).width(15).height(15)
                }
                Text(day(f.stamp)).fontColor(Color.White).fontSize(14).fontWeight(FontWeight.Medium)
              }
            }.alignItems(HorizontalAlign.Start).margin({left: 16, bottom: 17})
          }.width('100%').height('100%')
            .accessibilityText((history ? '历史上的今天 ' : '今日推荐 ') + day(f.stamp) + ' ' + f.name)
        }, (f: Frame) => this.sequence + ':' + f.key() + ':' + f.cache)
        Column() {
          Row() {
            Text(history ? '历史上的今天' : '今日推荐').fontSize(19).fontColor(Color.White)
              .fontWeight(FontWeight.Bold).layoutWeight(1)
            if (!this.candidate(history)!.video()) {
              Button({type: ButtonType.Circle}) {
                Image(this.picked(this.candidate(history)!) ? $r('app.media.ic_liked') : $r('app.media.ic_heart'))
                  .width(21).height(21)
              }.width(42).height(42).backgroundColor('#85062221').enabled(!this.adding)
                .accessibilityText(this.picked(this.candidate(history)!) ? '移出桌面精选' : '加入桌面精选')
                .onClick(() => this.toggleCandidate(history))
            }
          }.width('100%')
          Blank()
          if (this.options(history) > 1) {
            Button({type: ButtonType.Capsule}) {
              Row({space: 5}) {
                Image($r('app.media.ic_reload')).width(15).height(15)
                Text('换一张').fontSize(13).fontColor(Color.White)
              }
            }.height(38).padding({left: 12, right: 12}).backgroundColor('#95082222').enabled(!this.adding)
              .accessibilityText(history ? '换一张往年回忆' : '换一张今日推荐')
              .onClick(() => this.next(history))
          }
        }.width('100%').height('100%').padding({left: 16, right: 12, top: 10, bottom: 10})
          .alignItems(HorizontalAlign.End)
          .onClick(() => this.showCandidate(history))
      } else {
        Column({space: 11}) {
          Text(history ? '历史上的今天' : '今日推荐').fontWeight(FontWeight.Bold).fontSize(19).fontColor('#204D46')
          if (this.loading) {
            LoadingProgress().width(27).height(27).color('#2C7666')
          } else {
            Text(history ? '暂时没找到往年同日的照片或视频' : '暂无其他照片可推荐')
              .fontColor('#55756E').fontSize(14).textAlign(TextAlign.Center)
          }
        }.width('100%').height('100%').padding(14).justifyContent(FlexAlign.Center)
      }
    }.width('100%').height(storyHeight(this.paneWidth, this.paneHeight))
      .backgroundColor('#E1EBE6').clip(true).borderRadius(20)
  }

  @Builder
  card(history: boolean) {
    Row({space: 11}) {
      if (this.preview(history)) {
        Image(fileUri.getUriFromPath(this.pathFor(this.preview(history)!))).width(this.paneWidth < 620 ? 46 : 62).height(this.paneWidth < 620 ? 46 : 62).borderRadius(13)
          .objectFit(ImageFit.Cover)
      } else {
        Column() {
          Image(history ? $r('app.media.ic_picture') : $r('app.media.ic_heart')).width(23).height(23).fillColor('#287469')
        }.width(this.paneWidth < 620 ? 46 : 62).height(this.paneWidth < 620 ? 46 : 62).backgroundColor('#E3EEE9').borderRadius(13).justifyContent(FlexAlign.Center)
      }
      Column({space: 5}) {
        Text(history ? '历史上的今天' : '今日推荐').fontSize(16).fontWeight(FontWeight.Bold).fontColor('#1C3F37')
        Text(history ? this.preview(history) ? yearsAgo(this.preview(history)!.stamp, this.now) + ' 年前的今天' :
          '暂无往年同日精选' : '每日轮播精选照片').fontSize(12).fontColor('#61766F')
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (!this.isolated) {
        Button('添加').fontSize(13).height(38).fontColor('#225D54').backgroundColor('#E8F0EB')
          .padding({left: 12, right: 12}).accessibilityText(history ? '添加历史上的今天卡片' : '添加今日推荐卡片')
          .onClick(() => this.manage(history))
      }
    }.width('100%').padding(this.paneWidth < 620 ? 10 : 12).borderRadius(18).backgroundColor('#FFFFFF')
  }

  @Builder
  choices() {
    Flex({wrap: FlexWrap.Wrap}) {
      ForEach(this.picks, (p: Selection) => {
        Stack({alignContent: Alignment.TopEnd}) {
          Image(fileUri.getUriFromPath(this.pathFor(p))).objectFit(ImageFit.Cover)
            .width('100%').height('100%').borderRadius(12).onClick(() => this.open(p))
          Button({type: ButtonType.Circle}) {
            Image($r('app.media.ic_close')).width(16).height(16)
          }.width(33).height(33).backgroundColor('#880B2022').margin(5)
            .accessibilityText('移出桌面精选').enabled(!this.adding).onClick(() => this.remove(p))
        }.width((99.99 / galleryColumns(this.paneWidth)) + '%').aspectRatio(1).padding(2)
      }, (p: Selection) => p.file)
    }.width('100%')
  }

  build() {
    Scroll() {
      Column({space: 13}) {
        if (this.paneWidth >= 620) {
          Row({space: 14}) {
            Column() { this.story(false) }.layoutWeight(1)
            Column() { this.story(true) }.layoutWeight(1)
          }.width('100%')
        } else {
          this.story(false)
          this.story(true)
        }
        if (this.warning) {
          Row({space: 10}) {
            Text(this.warning).fontSize(13).fontColor('#795A3F').layoutWeight(1)
            Button('重试').fontSize(13).height(36).fontColor('#1E645B').backgroundColor('#E6EEE9')
              .enabled(!this.loading).onClick(() => this.reload())
          }.width('100%')
        }
        Row({space: 8}) {
          Text('桌面精选').fontSize(19).fontWeight(FontWeight.Bold).fontColor('#173D37')
          Text(this.picks.length + ' / 24').fontSize(13).fontColor('#647F76').layoutWeight(1)
          if (this.adding || canAddPair(this.candidate(false), this.candidate(true), this.picks)) {
            Button(this.adding ? '正在加入' : '加入上面两张').fontSize(13).height(38).padding({left: 12, right: 12})
              .fontColor(Color.White).backgroundColor('#1D635A').enabled(!this.adding).onClick(() => this.addBoth())
          }
        }.width('100%').constraintSize({minHeight: 38}).margin({top: 5})
        Text(this.isolated ? '仅供演示，不更换你的桌面照片。' :
          '卡片只展示你选中的照片，预计每天 08:30 更新。点卡片右上角可换图。')
          .fontSize(13).fontColor('#577268').width('100%').lineHeight(21)
        if (this.paneWidth >= 620) {
          Row({space: 14}) {
            Column() { this.card(false) }.layoutWeight(1)
            Column() { this.card(true) }.layoutWeight(1)
          }.width('100%')
        } else {
          this.card(false)
          this.card(true)
        }
        if (this.picks.length) {
          this.choices()
        }
      }.padding({left: 16, right: 16, top: 10, bottom: 25}).width('100%')
    }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Off)
      .onAreaChange((_: Area, area: Area) => {
        const next = Number(area.width)
        if (next > 0) this.paneWidth = next
        if (Number(area.height) > 0) this.paneHeight = Number(area.height)
      })
  }
}
