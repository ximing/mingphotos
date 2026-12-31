import { EmptyPhotos } from './BrandArt'
import { Frame, isAccessDenied, isSessionExpired } from '../core/Library'
import { Library } from '../core/Media'
import { SmartGroup, SmartView, smartTitle } from '../core/Smart'
import type { SmartKind } from '../core/Smart'
import { Feed, Thumb, Mosaic } from './Feed'

function symbolFor(kind: SmartKind): Resource {
  if (kind === 'recent') return $r('sys.symbol.calendar_badge_clock')
  if (kind === 'people') return $r('sys.symbol.person_2')
  return kind === 'places' ? $r('sys.symbol.mappin_and_rectangle') : $r('sys.symbol.label')
}

@Component
struct SmartTile {
  library?: Library
  kind: SmartKind = ''
  @Prop @Watch('reload') team: boolean = false
  @Prop @Watch('reload') revision: number = 0
  @Prop compact: boolean = false
  select: (view: SmartView) => void = () => {}
  @State private covers: Frame[] = []
  private generation: number = 0

  aboutToAppear(): void { this.reload() }
  aboutToDisappear(): void { ++this.generation }

  async reload(): Promise<void> {
    const id = ++this.generation
    this.covers = []
    if (!this.library) return
    try {
      const images = await this.library.smart.covers(new SmartView(this.kind, this.team),
        () => id === this.generation)
      if (id === this.generation) this.covers = images
    } catch (_) {
      // The shortcut stays usable. Opening it provides the full error and retry.
    }
  }

  build() {
    Column({ space: this.compact ? 3 : 7 }) {
      Stack() {
        if (this.covers.length) {
          Mosaic({ library: this.library, covers: this.covers })
        } else {
          SymbolGlyph(symbolFor(this.kind)).fontSize(this.compact ? '20vp' : '28vp')
            .fontColor([$r('app.color.icon_accent')])
        }
      }.width('100%').aspectRatio(1).constraintSize({ maxHeight: this.compact ? 44 : 132 })
        .borderRadius(this.compact ? 9 : 15).clip(true)
        .backgroundColor(this.covers.length ? $r('app.color.bg_page') : $r('app.color.bg_chip'))
      Text(smartTitle(this.kind)).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
        .minFontSize(10).maxFontSize(this.compact ? 12 : 14).maxLines(1)
    }.width('100%').accessibilityGroup(true).accessibilityText(smartTitle(this.kind))
      .onClick(() => this.select(new SmartView(this.kind, this.team)))
  }
}

@Component
export struct SmartShelf {
  library?: Library
  @Prop team: boolean = false
  @Prop revision: number = 0
  @Prop compact: boolean = false
  select: (view: SmartView) => void = () => {}

  @Builder
  shortcut(kind: SmartKind) {
    Column() {
      SmartTile({ library: this.library, kind: kind, team: this.team, compact: this.compact,
        revision: this.revision, select: this.select })
    }.layoutWeight(1)
  }

  build() {
    Row({ space: 10 }) {
      this.shortcut('recent')
      this.shortcut('people')
      this.shortcut('places')
      this.shortcut('tags')
    }.width('100%')
  }
}

@Component
export struct SmartGroups {
  library?: Library
  view: SmartView = new SmartView()
  @Prop @Watch('refresh') revision: number = 0
  @Prop visible: boolean = true
  select: (group: SmartGroup) => void = () => {}
  expired: () => void = () => {}
  onSwitchPersonal?: () => void = undefined
  @State private loading: boolean = false
  @State private more: boolean = true
  @State private error: string = ''
  @State private spaceDenied: boolean = false
  @State private count: number = 0
  @State private columns: number = 1
  private source: Feed<SmartGroup> = new Feed<SmartGroup>()
  private seen: Set<number> = new Set<number>()
  private cursor: number = 0
  private generation: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { ++this.generation }

  refresh(): void {
    ++this.generation
    this.source.update([])
    this.seen.clear()
    this.cursor = 0
    this.count = 0
    this.loading = false
    this.spaceDenied = false
    this.more = true
    this.load()
  }

  private async load(): Promise<void> {
    if (!this.library || this.loading || !this.more) return
    const generation = this.generation
    this.error = ''
    this.spaceDenied = false
    this.loading = true
    try {
      const page = await this.library.smart.groups(this.view, this.cursor)
      if (generation !== this.generation) return
      const next = page.groups.filter((group: SmartGroup) => {
        if (this.seen.has(group.id)) return false
        this.seen.add(group.id)
        return true
      })
      this.cursor += page.count
      this.count = this.seen.size
      this.more = page.more && (next.length > 0 || !page.groups.length)
      this.source.sync(this.source.items.concat(next), (group: SmartGroup) => String(group.id))
    } catch (e) {
      if (generation !== this.generation) return
      if (this.view.team && !this.library.demo && isAccessDenied(e)) {
        this.spaceDenied = true
        this.error = ''
      } else {
        this.spaceDenied = false
        this.error = (e as Error).message || '暂时无法读取此分类'
      }
      if (isSessionExpired(e)) this.expired()
    } finally {
      if (generation === this.generation) this.loading = false
    }
  }

  private hint(): string {
    if (this.view.kind === 'people') return '请在群晖 Photos 中确认已启用人物识别，并等待识别完成。'
    if (this.view.kind === 'places') return '群晖整理好带有拍摄地点的照片后，这里会按位置显示。'
    return '在群晖 Photos 里给照片添加标签后，就能在这里按标签浏览。'
  }

  @Builder
  cover(group: SmartGroup, side: number) {
    Stack() {
      if (group.cover) {
        Thumb({ library: this.library, item: group.cover, compact: true })
      } else if (this.view.kind === 'people') {
        Text(group.name.slice(0, 1)).fontSize(24).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.brand_text'))
      } else {
        SymbolGlyph(symbolFor(this.view.kind)).fontSize('23vp')
          .fontColor([$r('app.color.icon_accent')])
      }
    }.width(side).height(side).borderRadius(this.view.kind === 'people' ? side / 2 : 12)
      .clip(true).backgroundColor($r('app.color.bg_chip'))
  }

  @Builder
  card(group: SmartGroup) {
    if (this.view.kind === 'people') {
      Column({ space: 6 }) {
        this.cover(group, 74)
        Text(group.name).fontSize(15).fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Medium)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (group.count >= 0) {
          Text(group.count + ' 项').fontSize(12).fontColor($r('app.color.text_muted'))
        }
      }.width('100%').padding(6).onClick(() => this.select(group))
    } else {
      Row({ space: 12 }) {
        this.cover(group, this.view.kind === 'places' ? 56 : 42)
        Column({ space: 4 }) {
          Text(group.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
            .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          if (group.region) {
            Text(group.region).fontSize(12).fontColor($r('app.color.text_muted'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
          }
        }.layoutWeight(1).alignItems(HorizontalAlign.Start)
        if (group.count >= 0) {
          Text(group.count + ' 项').fontSize(13).fontColor($r('app.color.text_muted'))
        }
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('14vp').fontColor([$r('app.color.icon_muted')])
      }.width('100%').padding(12).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
        .onClick(() => this.select(group))
    }
  }

  @Builder
  status() {
    Column({ space: 12 }) {
      if (this.loading) {
        LoadingProgress().width(30).height(30).color($r('app.color.icon_accent'))
      } else if (this.spaceDenied) {
        EmptyPhotos()
        Text('当前账号暂未开通共享空间').fontSize(16).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
        Text('该群晖账号尚未开启共享空间或缺少读取权限。如需浏览，请由管理员在群晖 Synology Photos「设置 → 共享空间」中开启访问权限。')
          .fontSize(14).lineHeight(22).fontColor($r('app.color.text_muted')).textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 320 })
        Row({ space: 10 }) {
          if (this.onSwitchPersonal) {
            Button('切回个人空间').fontSize(14).backgroundColor($r('app.color.brand_accent'))
              .fontColor($r('app.color.brand_on_accent')).onClick(() => this.onSwitchPersonal?.())
          }
          Button('重新检查').fontSize(14).backgroundColor($r('app.color.bg_chip'))
            .fontColor($r('app.color.brand_text')).onClick(() => this.load())
        }
      } else if (this.error || this.more) {
        if (this.error) {
          Text(this.error).fontSize(14).fontColor($r('app.color.error_text')).textAlign(TextAlign.Center)
        }
        Button(this.error ? '重新载入' : '加载更多').fontSize(14).backgroundColor($r('app.color.bg_chip'))
          .fontColor($r('app.color.brand_text')).onClick(() => this.load())
      } else if (!this.count) {
        EmptyPhotos()
        Text('暂无' + smartTitle(this.view.kind)).fontSize(16).fontColor($r('app.color.text_secondary'))
        Text(this.hint()).fontSize(14).lineHeight(22).textAlign(TextAlign.Center)
          .constraintSize({ maxWidth: 310 }).fontColor($r('app.color.text_muted'))
      }
    }.width('100%').padding({ top: this.count ? 8 : 44, bottom: 18 })
  }

  build() {
    List({ space: 10 }) {
      LazyForEach(this.source, (group: SmartGroup) => {
        ListItem() { this.card(group) }
      }, (group: SmartGroup) => this.generation + '-' + group.id)
      ListItem() { this.status() }
    }.width('100%').height('100%').lanes(this.count ? this.columns : 1, 10)
      .padding({ left: 15, right: 15, top: 10 }).scrollBar(BarState.Auto)
      .visibility(this.visible ? Visibility.Visible : Visibility.None)
      .onReachEnd(() => {
        if (this.visible && this.count && !this.error && !this.spaceDenied) this.load()
      })
      .onAreaChange((_: Area, area: Area) => {
        const w = Number(area.width)
        if (w > 0) this.columns = this.view.kind === 'people' ?
          Math.max(1, Math.min(8, Math.floor((w - 20) / 98))) : w >= 690 ? 2 : 1
      })
  }
}
