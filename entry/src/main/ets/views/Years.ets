import { Frame, isSessionExpired } from '../core/Library'
import { PhotoYear } from '../core/Gallery'
import type { PhotoMode } from '../core/Gallery'
import { Library } from '../core/Media'
import { Feed, Thumb } from './Feed'

@Component
export struct PhotoModes {
  @Prop mode: PhotoMode = 'day'
  select: (mode: PhotoMode) => void = () => {}

  @Builder
  button(value: PhotoMode, label: string) {
    Text(label).fontSize(14).maxLines(1).fontWeight(this.mode === value ? FontWeight.Bold : FontWeight.Medium)
      .fontColor(this.mode === value ? $r('app.color.brand_on_accent') : $r('app.color.text_primary'))
      .backgroundColor(this.mode === value ? $r('app.color.brand_accent') : Color.Transparent)
      .borderRadius(18).height(35).textAlign(TextAlign.Center).layoutWeight(1)
      .accessibilityText(this.mode === value ? label + '，已选中' : label)
      .onClick(() => this.select(value))
  }

  build() {
    Row() {
      this.button('year', '年')
      this.button('month', '月')
      this.button('day', '日')
      this.button('folder', '文件夹')
    }.width('88%').constraintSize({ maxWidth: 380 }).padding(3).borderRadius(23)
      .backgroundColor($r('app.color.bg_chip')).margin({ top: 4, bottom: 6 })
  }
}

class YearLine {
  frames: Frame[] = []
  blanks: number[] = []
  key(): string { return this.frames.map((f: Frame) => f.key()).join('-') + ':' + this.blanks.length }
}

@Component
struct YearCard {
  library?: Library
  year: PhotoYear = new PhotoYear(0)
  team: boolean = false
  @Prop columns: number = 8
  select: (stamp: number) => void = () => {}
  expired: () => void = () => {}
  @State private frames: Frame[] = []
  @State private loading: boolean = false
  @State private failed: boolean = false
  private generation: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { ++this.generation }

  // Only visible years fetch previews. Read months in order, capped at four
  // items each, so that a burst of photos cannot hide the rest of the year.
  async load(): Promise<void> {
    if (!this.library) return
    const id = ++this.generation
    this.loading = true
    this.failed = false
    this.frames = []
    for (const month of this.year.months) {
      try {
        const page = await this.library.dates(this.team,
          [{ start_time: month.start_time, end_time: month.end_time }], 0, 4)
        if (id !== this.generation) return
        this.frames = this.frames.concat(page.frames.slice(0, 4))
      } catch (e) {
        if (id !== this.generation) return
        this.failed = true
        if (isSessionExpired(e)) { this.expired(); break }
      }
    }
    this.loading = false
  }

  private lines(): YearLine[] {
    const rows: YearLine[] = []
    for (let i = 0; i < this.frames.length; i += this.columns) {
      const line = new YearLine()
      line.frames = this.frames.slice(i, i + this.columns)
      for (let slot = line.frames.length; slot < this.columns; slot++) line.blanks.push(slot)
      rows.push(line)
    }
    return rows
  }

  build() {
    Column({ space: 2 }) {
      Row({ space: 8 }) {
        Text(this.year.year + '年').fontSize(19).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        Text(this.year.count + ' 项').fontSize(13).fontColor($r('app.color.text_muted'))
        Blank()
        if (this.loading) {
          LoadingProgress().height(18).width(18).color($r('app.color.brand_accent'))
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('15vp').fontColor([$r('app.color.text_muted')])
      }.width('100%').padding({ left: 4, right: 4, top: 15, bottom: 9 })
        .onClick(() => this.select(this.year.months[0].start_time))
      ForEach(this.lines(), (line: YearLine) => {
        Row({ space: 2 }) {
          ForEach(line.frames, (frame: Frame) => {
            Stack() {
              Thumb({ library: this.library, item: frame, compact: true, tile: true }).reuseId('year')
            }.layoutWeight(1).aspectRatio(1).borderRadius(4).clip(true)
              .accessibilityText('查看' + (new Date(frame.stamp * 1000).getUTCMonth() + 1) + '月')
              .onClick(() => this.select(frame.stamp))
          }, (frame: Frame) => frame.key())
          ForEach(line.blanks, (slot: number) => { Blank().layoutWeight(1) }, (slot: number) => String(slot))
        }.width('100%')
      }, (line: YearLine) => line.key())
      if (!this.loading && (this.failed || !this.frames.length)) {
        Button('重新加载代表图').fontSize(14).fontColor($r('app.color.brand_text'))
          .backgroundColor($r('app.color.bg_chip')).onClick(() => this.load())
      }
    }.width('100%').padding({ bottom: 8 })
  }
}

@Component
export struct Years {
  library?: Library
  team: boolean = false
  select: (stamp: number) => void = () => {}
  expired: () => void = () => {}
  @State private columns: number = 8
  @State private loading: boolean = false
  @State private error: string = ''
  @State private count: number = 0
  private source: Feed<PhotoYear> = new Feed<PhotoYear>()
  private generation: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { ++this.generation }

  async load(): Promise<void> {
    if (!this.library || this.loading) return
    const id = ++this.generation
    this.loading = true
    this.error = ''
    try {
      const years = await this.library.gallery.years(this.team)
      if (id !== this.generation) return
      this.count = years.length
      this.source.update(years)
    } catch (e) {
      if (id !== this.generation) return
      this.error = (e as Error).message || '暂时无法读取日期索引'
      if (isSessionExpired(e)) this.expired()
    } finally {
      if (id === this.generation) this.loading = false
    }
  }

  build() {
    List() {
      LazyForEach(this.source, (year: PhotoYear) => {
        ListItem() {
          YearCard({ library: this.library, year: year, team: this.team, columns: this.columns,
            select: this.select, expired: this.expired })
        }
      }, (year: PhotoYear) => String(year.year))
      if (!this.count) {
        ListItem() {
          Column({ space: 14 }) {
            if (this.loading) {
              LoadingProgress().width(30).height(30).color($r('app.color.brand_accent'))
            } else if (this.error) {
              Text(this.error).fontSize(14).fontColor($r('app.color.error_text')).textAlign(TextAlign.Center)
              Button('重新载入').fontSize(14).backgroundColor($r('app.color.brand_accent')).onClick(() => this.load())
            } else {
              Text('这个空间还没有可按年浏览的照片或视频').fontSize(15).fontColor($r('app.color.text_muted'))
            }
          }.width('100%').padding({ top: 70 })
        }
      }
    }.padding({ left: 12, right: 12 }).width('100%').height('100%').cachedCount(0)
      .onAreaChange((_: Area, area: Area) => {
        this.columns = Math.max(8, Math.min(16, Math.floor(Number(area.width) / 54)))
      })
  }
}
