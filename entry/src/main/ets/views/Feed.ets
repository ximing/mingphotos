import { sampleImage, samplePortrait } from '../core/Sample'
import { Frame, duration, Strip, strips, galleryColumns } from '../core/Library'
import { Library } from '../core/Media'
import { RequestCanceledError } from '../core/Wire'
import { videoColumns } from '../core/Layout'

export class Feed<T> implements IDataSource {
  private listeners: DataChangeListener[] = []
  items: T[] = []
  totalCount(): number { return this.items.length }
  getData(index: number): T { return this.items[index] }
  registerDataChangeListener(listener: DataChangeListener): void { this.listeners.push(listener) }
  unregisterDataChangeListener(listener: DataChangeListener): void {
    this.listeners = this.listeners.filter((value: DataChangeListener) => value !== listener)
  }

  private notify(ops: DataOperation[]): void {
    if (!ops.length) return
    for (const listener of this.listeners) {
      listener.onDatasetChange(ops)
    }
  }

  sync(next: T[], keyOf: (item: T) => string): void {
    const old = this.items
    if (old.length > 0 && next.length >= old.length) {
      let prefixMatch = true
      for (let i = 0; i < old.length - 1; i++) {
        if (keyOf(old[i]) !== keyOf(next[i])) {
          prefixMatch = false
          break
        }
      }
      if (prefixMatch) {
        const ops: DataOperation[] = []
        const last = old.length - 1
        if (keyOf(old[last]) !== keyOf(next[last])) {
          ops.push({ type: DataOperationType.CHANGE, index: last })
        }
        if (next.length > old.length) {
          ops.push({ type: DataOperationType.ADD, index: old.length, count: next.length - old.length })
        }
        this.items = next
        this.notify(ops)
        return
      }
    }
    this.items = next
    this.notify([{ type: DataOperationType.RELOAD }])
  }

  update(rows: T[]): void {
    this.items = rows
    this.notify([{ type: DataOperationType.RELOAD }])
  }
}

@Reusable
@Component
export struct Thumb {
  library?: Library
  @State item: Frame = new Frame()
  @Prop ratio: number = 1
  compact: boolean = false
  tile: boolean = false
  @State private url: string = ''
  @State private failed: boolean = false
  private loadGen: number = 0
  private cancelTask?: () => void

  private targetSize(): string {
    return !this.compact && this.item.video() && this.ratio > 1.5 ? 'm' : 'sm'
  }

  private stopLoading(): void {
    ++this.loadGen
    if (this.cancelTask) {
      const cancel = this.cancelTask
      this.cancelTask = undefined
      cancel()
    }
  }

  aboutToAppear(): void {
    if (this.item.sample) return
    const hit = this.library?.peekPicture(this.item, this.targetSize()) ?? ''
    if (hit) {
      this.url = hit
      this.failed = false
      return
    }
    this.load()
  }

  aboutToRecycle(): void {
    this.stopLoading()
  }

  aboutToDisappear(): void {
    this.stopLoading()
  }

  aboutToReuse(params: Record<string, Object | undefined | null>): void {
    this.stopLoading()
    const nextItem = params['item'] as Frame | undefined
    if (nextItem) this.item = nextItem
    const nextLib = params['library'] as Library | undefined
    if (nextLib !== undefined) this.library = nextLib
    if (typeof params['compact'] === 'boolean') this.compact = params['compact'] as boolean
    this.tile = params['tile'] === true
    this.failed = false
    if (this.item.sample) {
      this.url = ''
      return
    }
    const hit = this.library?.peekPicture(this.item, this.targetSize()) ?? ''
    if (hit) {
      this.url = hit
      return
    }
    this.url = ''
    this.load()
  }

  private async load(): Promise<void> {
    if (!this.library || this.item.sample) return
    const gen = ++this.loadGen
    const item = this.item
    const library = this.library
    const preferMedium = !this.compact && item.video() && this.ratio > 1.5
    if (preferMedium) {
      const task = library.acquirePicture(item, 'm')
      this.cancelTask = task.cancel
      try {
        const url = await task.promise
        if (gen === this.loadGen) {
          this.cancelTask = undefined
          this.url = url
          this.failed = false
        }
        return
      } catch (e) {
        if (gen !== this.loadGen || e instanceof RequestCanceledError) return
        this.cancelTask = undefined
      }
    }
    const fallbackHit = library.peekPicture(item, 'sm')
    if (fallbackHit) {
      if (gen === this.loadGen) {
        this.url = fallbackHit
        this.failed = false
      }
      return
    }
    const task = library.acquirePicture(item, 'sm')
    this.cancelTask = task.cancel
    try {
      const url = await task.promise
      if (gen === this.loadGen) {
        this.cancelTask = undefined
        this.url = url
        this.failed = false
      }
    } catch (e) {
      if (gen !== this.loadGen || e instanceof RequestCanceledError) return
      this.cancelTask = undefined
      this.failed = true
    }
  }

  build() {
    Stack({ alignContent: Alignment.BottomStart }) {
      if ((this.url || this.item.sample) && !this.failed) {
        Image(this.item.sample ? (this.item.portrait ? samplePortrait(this.item.sample) :
          sampleImage(this.item.sample)) : this.url)
          .width('100%').height('100%').objectFit(ImageFit.Cover).autoResize(true)
          .onError(() => { this.failed = true })
      } else if (this.item.portrait || this.tile) {
        if (this.failed && this.item.portrait) {
          Text(this.item.name.slice(0, 1)).fontSize(this.tile ? 13 : 24)
            .fontColor($r('app.color.brand_text')).textAlign(TextAlign.Center).width('100%').height('100%')
        } else {
          Blank()
        }
      } else {
        Column({ space: 5 }) {
          SymbolGlyph(this.item.video() ? $r('sys.symbol.play_round_rectangle') : $r('sys.symbol.picture'))
            .fontSize('27vp').fontColor([$r('app.color.text_muted')])
          if (this.failed) {
            Text('暂无预览').fontSize(11).fontColor($r('app.color.text_muted'))
          }
        }.width('100%').height('100%').justifyContent(FlexAlign.Center)
      }
      if (!this.compact && (this.item.kind === 'live' || this.item.video())) {
        Row({ space: 4 }) {
          SymbolGlyph(this.item.video() ? $r('sys.symbol.play_fill') : $r('sys.symbol.livephoto'))
            .fontSize('13vp').fontColor([Color.White])
          Text(this.item.video() ? this.item.seconds ? duration(this.item.seconds) : '视频' : '动态')
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(Color.White)
        }.height(23).padding({ left: 7, right: 8 }).borderRadius(12).margin(7).backgroundColor('#73051216')
      }
    }.width('100%').height(this.tile ? '100%' : undefined).aspectRatio(this.tile ? undefined : this.ratio)
      .backgroundColor($r('app.color.bg_thumb')).borderRadius(this.tile ? 0 : 8).clip(true)
      .accessibilityText(this.item.name)
  }
}

@Component
export struct Timeline {
  library?: Library
  @Prop @Watch('reload') frames: Frame[] = []
  @Prop search: boolean = false
  clips: boolean = false
  recent: boolean = false
  @Prop more: boolean = false
  @Prop loading: boolean = false
  @Prop error: string = ''
  @Prop empty: string = ''
  onOpen: (index: number) => void = () => {}
  onMore: () => void = () => {}
  @State private ratio: number = 1
  private columns: number = 3
  private source: Feed<Strip> = new Feed<Strip>()

  aboutToAppear(): void {
    if (this.clips) {
      this.ratio = 16 / 9
      this.columns = 1
    }
    this.reload()
  }

  reload(): void {
    this.source.sync(strips(this.frames, this.columns, this.recent),
      (s: Strip) => this.columns + ':' + s.first + ':' + s.key())
  }

  build() {
    List() {
      LazyForEach(this.source, (strip: Strip) => {
        ListItem() {
          Column() {
            if (strip.label) {
              Text(strip.label).fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
                .width('100%').padding({ top: 19, bottom: 12, left: 3 })
            }
            Row({ space: this.clips ? 10 : 4 }) {
              ForEach(strip.cells, (frame: Frame, index: number) => {
                Column() {
                  Thumb({ item: frame, library: this.library, ratio: this.ratio })
                    .reuseId(frame.video() || frame.kind === 'live' ? 'thumb_badge' : 'thumb_plain')
                  if (this.clips) {
                    Text(frame.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).width('100%')
                      .padding({ top: 8, bottom: 9, left: 3, right: 3 })
                  }
                }.layoutWeight(1).onClick(() => this.onOpen(strip.first + index))
              }, (frame: Frame) => frame.key())
              ForEach(strip.paddingSlots, (slot: number) => {
                Blank().layoutWeight(1)
              }, (slot: number) => String(slot))
            }.width('100%').margin({ bottom: 4 })
          }.width('100%')
        }
      }, (strip: Strip) => this.columns + ':' + strip.first + ':' + strip.key())
      ListItem() {
        Column({ space: 14 }) {
          if (this.loading) {
            LoadingProgress().width(32).height(32).color($r('app.color.brand_accent'))
          } else if (this.error) {
            Text(this.error).fontSize(14).fontColor($r('app.color.error_text')).textAlign(TextAlign.Center)
            Button('重新载入').fontSize(14).fontColor($r('app.color.brand_on_accent'))
              .backgroundColor($r('app.color.brand_accent')).onClick(() => this.onMore())
          } else if (this.more) {
            Button(this.search ? '查找下一页' : '加载更多').fontSize(14)
              .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
              .onClick(() => this.onMore())
          } else if (!this.frames.length) {
            SymbolGlyph($r('sys.symbol.picture')).fontSize('42vp').fontColor([$r('app.color.text_muted')])
            Text(this.empty).fontSize(15).fontColor($r('app.color.text_muted'))
          } else {
            Text('共 ' + this.frames.length + ' 项').fontSize(12).fontColor($r('app.color.text_muted'))
          }
        }.width('100%').padding({ top: this.frames.length ? 21 : 90, bottom: 24 })
      }
    }.padding({ left: 13, right: 13 }).width('100%').height('100%').cachedCount(2)
      .scrollBar(BarState.Off)
      .onAreaChange((_: Area, area: Area) => {
        const width = Number(area.width)
        const next = this.clips ? videoColumns(width) : this.library?.demo ? 3 : galleryColumns(width)
        if (!this.clips && this.library?.demo) this.ratio = width >= 620 ? 1.48 : 1
        if (next !== this.columns) {
          this.columns = next
          this.reload()
        }
      })
      .onReachEnd(() => {
        if (!this.search && this.more && this.frames.length && !this.loading && !this.error) this.onMore()
      })
  }
}
