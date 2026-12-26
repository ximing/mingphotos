import { sampleImage } from '../core/Sample'
import { Frame, duration, Strip, strips, galleryColumns } from '../core/Library'
import { Library } from '../core/Media'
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
  update(rows: T[]): void {
    this.items = rows
    for (const listener of this.listeners) listener.onDataReloaded()
  }
}

@Component
export struct Thumb {
  library?: Library
  item: Frame = new Frame()
  @Prop ratio: number = 1
  compact: boolean = false
  @State private url: string = ''
  @State private failed: boolean = false

  aboutToAppear(): void { this.load() }

  private async load(): Promise<void> {
    if (!this.library || this.item.sample) return
    if (!this.compact && this.item.video() && this.ratio > 1.5) {
      try {
        this.url = await this.library.picture(this.item, 'm')
        return
      } catch (_) {}
    }
    try { this.url = await this.library.picture(this.item) }
    catch (_) { this.failed = true }
  }

  build() {
    Stack({alignContent: Alignment.BottomStart}) {
      if ((this.url || this.item.sample) && !this.failed) {
        Image(this.item.sample ? sampleImage(this.item.sample) : this.url).width('100%').height('100%').objectFit(ImageFit.Cover)
          .onError(() => { this.failed = true })
      } else {
        Column({space: 5}) {
          Image(this.item.video() ? $r('app.media.ic_film') : $r('app.media.ic_picture'))
            .width(27).fillColor('#97AAA5')
          if (this.failed) {
            Text('暂无预览').fontSize(11).fontColor('#758580')
          }
        }.width('100%').height('100%').justifyContent(FlexAlign.Center)
      }
      if (!this.compact && (this.item.kind === 'live' || this.item.video())) {
        Row({ space: 4 }) {
          Image(this.item.video() ? $r('app.media.ic_play') : $r('app.media.ic_motion')).width(13).height(13)
          Text(this.item.video() ? this.item.seconds ? duration(this.item.seconds) : '视频' : '动态')
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor(Color.White)
        }.height(23).padding({ left: 7, right: 8 }).borderRadius(12).margin(7).backgroundColor('#73051216')
      }
    }.width('100%').aspectRatio(this.ratio).backgroundColor('#E0E8E3').borderRadius(8).clip(true)
      .accessibilityText(this.item.name)
  }
}

@Component
export struct Timeline {
  library?: Library
  @Prop @Watch('reload') frames: Frame[] = []
  @Prop search: boolean = false
  clips: boolean = false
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
  reload(): void { this.source.update(strips(this.frames, this.columns)) }

  build() {
    List() {
      LazyForEach(this.source, (strip: Strip) => {
        ListItem() {
          Column() {
            if (strip.label) {
              Text(strip.label).fontSize(16).fontWeight(FontWeight.Bold).fontColor('#243835')
                .width('100%').padding({ top: 19, bottom: 12, left: 3 })
            }
            Row({space: this.clips ? 10 : 4}) {
              ForEach(strip.cells, (frame: Frame, index: number) => {
                Column() {
                  Thumb({ item: frame, library: this.library, ratio: this.ratio })
                  if (this.clips) {
                    Text(frame.name).fontSize(14).fontWeight(FontWeight.Medium).fontColor('#25443E')
                      .maxLines(1).textOverflow({overflow: TextOverflow.Ellipsis}).width('100%')
                      .padding({top: 8, bottom: 9, left: 3, right: 3})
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
            LoadingProgress().width(32).height(32).color('#297169')
          } else if (this.error) {
            Text(this.error).fontSize(14).fontColor('#A24E38').textAlign(TextAlign.Center)
            Button('重新载入').fontSize(14).backgroundColor('#185C55').onClick(() => this.onMore())
          } else if (this.more) {
            Button(this.search ? '查找下一页' : '加载更多').fontSize(14).fontColor('#206058').backgroundColor('#E1EDE8')
              .onClick(() => this.onMore())
          } else if (!this.frames.length) {
            Image($r('app.media.ic_picture')).width(42).fillColor('#90ABA4')
            Text(this.empty).fontSize(15).fontColor('#6D817E')
          } else {
            Text('共 ' + this.frames.length + ' 项').fontSize(12).fontColor('#82918C')
          }
        }.width('100%').padding({top: this.frames.length ? 21 : 90, bottom: 24})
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
