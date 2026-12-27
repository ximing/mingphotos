import { PhotoAlbum, isSessionExpired } from '../core/Library'
import { Library } from '../core/Media'
import { Feed, Thumb } from './Feed'
import { SmartShelf } from './SmartAlbums'
import { SmartView } from '../core/Smart'

@Component
export struct Albums {
  library?: Library
  team: boolean = false
  smart: (view: SmartView) => void = () => {}
  @State private compact: boolean = false
  @Prop @Watch('refresh') revision: number = 0
  @Prop visible: boolean = true
  open: (album: PhotoAlbum) => void = () => {}
  expired: () => void = () => {}
  @State private shared: boolean = true
  @State private loading: boolean = false
  @State private more: boolean = true
  @State private error: string = ''
  @State private count: number = 0
  @State private columns: number = 1
  private source: Feed<PhotoAlbum> = new Feed<PhotoAlbum>()
  private seen: Set<number> = new Set<number>()
  private cursor: number = 0
  private generation: number = 0

  aboutToAppear(): void { this.load() }
  aboutToDisappear(): void { ++this.generation }

  refresh(): void {
    ++this.generation
    this.seen.clear()
    this.source.update([])
    this.cursor = 0
    this.count = 0
    this.loading = false
    this.more = true
    this.load()
  }

  private async load(): Promise<void> {
    if (!this.library || !this.more || this.loading) return
    const generation = this.generation
    this.loading = true
    this.error = ''
    try {
      const page = await this.library.albums(this.shared, this.cursor)
      if (generation !== this.generation) return
      const fresh = page.albums.filter((album: PhotoAlbum) => {
        if (this.seen.has(album.id)) return false
        this.seen.add(album.id)
        return true
      })
      this.cursor += page.count
      this.more = page.more && fresh.length > 0
      this.count = this.seen.size
      this.source.sync(this.source.items.concat(fresh), (album: PhotoAlbum) => String(album.id))
    } catch (e) {
      if (generation !== this.generation) return
      this.error = (e as Error).message || '无法读取相册'
      if (isSessionExpired(e)) this.expired()
    } finally {
      if (generation === this.generation) this.loading = false
    }
  }

  @Builder
  filter(label: string, shared: boolean) {
    Button(label).layoutWeight(1).height(39).fontSize(14)
      .backgroundColor(this.shared === shared ? $r('app.color.brand_accent') : $r('app.color.bg_chip'))
      .fontColor(this.shared === shared ? $r('app.color.brand_on_accent') : $r('app.color.brand_text'))
      .onClick(() => {
        if (this.shared === shared) return
        this.shared = shared
        this.refresh()
      })
  }

  @Builder
  albumRow(album: PhotoAlbum) {
    Row({ space: 14 }) {
      Stack() {
        if (album.cover) {
          Thumb({ library: this.library, item: album.cover, compact: true })
        } else {
          SymbolGlyph(this.shared ? $r('sys.symbol.person_2') : $r('sys.symbol.picture_on_square'))
            .fontSize('29vp').fontColor([$r('app.color.brand_text')])
        }
      }.width(74).height(74).borderRadius(12).clip(true).backgroundColor($r('app.color.bg_surface_soft'))
      Column({ space: 6 }) {
        Text(album.name).fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
          .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
        Row({ space: 5 }) {
          if (album.count >= 0) {
            Text(album.count + ' 项').fontSize(13).fontColor($r('app.color.text_muted')).maxLines(1)
            Text('·').fontSize(13).fontColor($r('app.color.text_muted'))
          }
          if (album.shared) {
            SymbolGlyph($r('sys.symbol.person_2')).fontSize('14vp').fontColor([$r('app.color.brand_text')])
          }
          Text(album.sharingLabel()).fontSize(13).layoutWeight(1)
            .fontColor(album.shared ? $r('app.color.brand_text') : $r('app.color.text_muted'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.width('100%')
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('16vp').fontColor([$r('app.color.text_muted')])
    }.width('100%').padding({ top: 10, bottom: 10, left: 10, right: 16 }).borderRadius(18)
      .backgroundColor($r('app.color.bg_surface')).onClick(() => this.open(album))
  }

  build() {
    Column({ space: this.compact ? 7 : 14 }) {
      SmartShelf({ library: this.library, team: this.team, revision: this.revision,
        compact: this.compact, select: this.smart })
      Row({ space: 8 }) {
        this.filter('共享给我', true)
        this.filter('我的相册', false)
      }.width('100%').constraintSize({ maxWidth: 500 })
      List({ space: 10 }) {
        LazyForEach(this.source, (album: PhotoAlbum) => {
          ListItem() { this.albumRow(album) }
        }, (album: PhotoAlbum) => String(this.generation) + '-' + album.id)
        ListItem() {
          Column({ space: 14 }) {
            if (this.loading) {
              LoadingProgress().width(32).height(32).color($r('app.color.brand_accent'))
            } else if (this.error) {
              Text(this.error).fontSize(14).fontColor($r('app.color.error_text')).textAlign(TextAlign.Center)
              Button('重新载入').fontSize(14).backgroundColor($r('app.color.brand_accent'))
                .fontColor($r('app.color.brand_on_accent')).onClick(() => this.load())
            } else if (this.more) {
              Button('加载更多相册').fontSize(14).backgroundColor($r('app.color.bg_chip'))
                .fontColor($r('app.color.brand_text')).onClick(() => this.load())
            } else if (!this.count) {
              SymbolGlyph($r('sys.symbol.picture_on_square')).fontSize('42vp').fontColor([$r('app.color.text_muted')])
              Text(this.shared ? '还没有人向你共享相册' : '还没有创建相册')
                .fontColor($r('app.color.text_secondary')).fontSize(15)
              if (this.shared) {
                Text('共享空间的照片仍可在「照片」页切换空间查看。').textAlign(TextAlign.Center)
                  .fontSize(13).fontColor($r('app.color.text_muted'))
              }
            }
          }.width('100%').padding({ top: this.count ? 8 : 64, bottom: 24 })
        }
      }.width('100%').layoutWeight(1).lanes(this.count ? this.columns : 1, 12).scrollBar(BarState.Auto)
        .onReachEnd(() => {
          if (this.visible && this.count && !this.error) this.load()
        })
    }.width('100%').height('100%').padding({ left: 15, right: 15, top: 6 })
      .visibility(this.visible ? Visibility.Visible : Visibility.None)
      .onAreaChange((_: Area, area: Area) => {
        if (Number(area.height) <= 0) return
        this.columns = Number(area.width) >= 690 ? 2 : 1
        this.compact = Number(area.height) < 365
      })
  }
}
