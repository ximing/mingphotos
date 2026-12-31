import { SymbolGlyphModifier } from '@kit.ArkUI'
import { EmptyPhotos } from './BrandArt'
import { Frame, PhotoAlbum, isAccessDenied, isSessionExpired, merge, two, withoutPhoto } from '../core/Library'
import { Library } from '../core/Media'
import { SmartView, smartTitle } from '../core/Smart'
import { NameHit, SearchQuery, searchMedia, searchNames } from '../core/Search'
import type { SearchScope } from '../core/Search'
import { Thumb, Timeline } from './Feed'

@Component
export struct PhotoSearch {
  library?: Library
  team: boolean = false
  albums: boolean = false
  received: boolean = false
  videos: boolean = false
  album: PhotoAlbum = new PhotoAlbum()
  smart: SmartView = new SmartView()
  folder: number = -1
  @Prop @Watch('retry') revision: number = 0
  back: () => void = () => {}
  expired: () => void = () => {}
  onSwitchPersonal?: () => void = undefined
  @Prop returnKey: string = ''
  @Prop @Watch('forgetResult') removed: Frame = new Frame()
  @Prop picking: boolean = false
  @Prop pickedKeys: string[] = []
  onTogglePick: (frame: Frame) => void = () => {}
  onStartPick: (frame?: Frame) => void = () => {}
  onCancelPick: () => void = () => {}
  open: (frames: Frame[], index: number, more: boolean, next: () => void) => void = () => {}
  results: (frames: Frame[], more: boolean) => void = () => {}
  select: (hit: NameHit) => void = () => {}
  @State private scope: SearchScope = 'media'
  @State private kind: string = ''
  @State private draft: string = ''
  @State private recent: string[] = []
  @State private frames: Frame[] = []
  @State private hits: NameHit[] = []
  @State private started: boolean = false
  @State private loading: boolean = false
  @State private more: boolean = false
  @State private error: string = ''
  @State private spaceDenied: boolean = false
  private generation: number = 0
  private cursor: number = 0
  private query: SearchQuery = new SearchQuery('', '')
  private input: TextInputController = new TextInputController()

  aboutToAppear(): void {
    this.recent = this.library?.searches ?? []
    this.kind = this.videos ? 'video' : ''
    if (this.albums && !this.scoped()) {
      const category = this.smart.kind
      this.scope = category === 'people' || category === 'places' || category === 'tags' ?
        category : this.received ? 'received' : 'mine'
    }
  }

  aboutToDisappear(): void { ++this.generation }

  private scoped(): boolean { return this.folder >= 0 || this.album.id > 0 || this.smart.items() }

  private contextLabel(): string {
    if (this.folder >= 0) return '当前文件夹'
    if (this.album.id) return '当前相册'
    if (this.smart.items()) return smartTitle(this.smart.kind) || '当前分组'
    if (this.scope === 'mine') return '我的相册'
    if (this.scope === 'received') return '共享给我'
    return this.library?.demo ? '离线演示' : this.team ? '共享空间' : '个人空间'
  }

  private placeholder(): string {
    if (this.scope === 'mine' || this.scope === 'received') return '输入相册名称'
    if (this.scope !== 'media') return '输入' + smartTitle(this.scope) + '名称'
    return this.scoped() || this.library?.demo ? '文件名或日期' : '关键词或日期'
  }

  forgetResult(): void {
    if (!this.removed.id) return
    const remaining = withoutPhoto(this.frames, this.removed)
    if (remaining.length === this.frames.length) return
    ++this.generation
    this.loading = false
    this.cursor = Math.max(0, this.cursor - 1)
    this.frames = remaining
  }

  private resetResults(): void {
    ++this.generation
    this.cursor = 0
    this.frames = []
    this.hits = []
    this.started = false
    this.loading = false
    this.more = false
    this.error = ''
    this.spaceDenied = false
  }

  private choose(scope: SearchScope): void {
    if (this.scope === scope) return
    const repeat = this.started && !!this.draft.trim()
    this.scope = scope
    this.resetResults()
    if (repeat) this.submit()
  }

  private submit(): void {
    this.input.stopEditing()
    this.resetResults()
    this.query = new SearchQuery(this.draft, this.kind)
    if (!this.query.text && !this.kind && this.scope === 'media') return
    this.library?.rememberSearch(this.query.text)
    this.recent = this.library?.searches ?? []
    this.started = true
    this.more = true
    this.load()
  }

  private retry(): void {
    if (this.started && this.error) this.load()
  }

  private async load(): Promise<void> {
    const lib = this.library
    if (!lib || this.loading || !this.more) return
    const id = this.generation
    this.loading = true
    this.error = ''
    this.spaceDenied = false
    try {
      // Keep sparse results discoverable without scanning a large NAS forever.
      for (let i = 0; i < 4 && this.more; i++) {
        if (this.scope === 'media') {
          const page = await searchMedia(lib, this.team, this.album, this.smart, this.folder, this.query, this.cursor)
          if (id !== this.generation) return
          this.cursor += page.count
          const next = merge(this.frames, page.frames, true)
          const added = next.length > this.frames.length
          this.more = page.more && page.count > 0 && (added || !page.frames.length)
          if (added) { this.frames = next; break }
        } else {
          const page = await searchNames(lib, this.scope, this.team, this.query.text, this.cursor)
          if (id !== this.generation) return
          this.cursor += page.count
          const seen = new Set<string>(this.hits.map((hit: NameHit) => hit.key))
          const fresh = page.hits.filter((hit: NameHit) => {
            if (seen.has(hit.key)) return false
            seen.add(hit.key)
            return true
          })
          this.more = page.more && page.count > 0 && (!!fresh.length || !page.hits.length)
          if (fresh.length) { this.hits = this.hits.concat(fresh); break }
        }
      }
    } catch (e) {
      if (id !== this.generation) return
      const inSharedSpace = this.team && !lib.demo && !this.album.id &&
        this.scope !== 'mine' && this.scope !== 'received'
      if (inSharedSpace && isAccessDenied(e)) {
        this.spaceDenied = true
        this.error = ''
      } else {
        this.spaceDenied = false
        this.error = (e as Error).message || '暂时无法完成搜索'
      }
      if (isSessionExpired(e)) this.expired()
    } finally {
      if (id === this.generation) {
        this.loading = false
        if (this.scope === 'media') this.results(this.frames, this.more)
      }
    }
  }

  @Builder
  field() {
    Row({ space: 8 }) {
      Button({ type: ButtonType.Circle }) {
        SymbolGlyph($r('sys.symbol.arrow_left')).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
      }.width(40).height(40).backgroundColor(Color.Transparent).accessibilityText('返回')
        .onClick(() => { this.input.stopEditing(); this.back() })
      TextInput({ text: this.draft, placeholder: this.placeholder(), controller: this.input })
        .layoutWeight(1).height(44).fontSize(16).maxLength(120)
        .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
        .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent'))
        .enterKeyType(EnterKeyType.Search)
        .cancelButton({ style: CancelButtonStyle.INPUT, icon: new SymbolGlyphModifier().fontColor([$r('app.color.icon_accent')]) })
        .onChange((value: string) => {
          if (value !== this.draft) {
            this.draft = value
            if (this.started) this.resetResults()
          }
        }).onSubmit(() => this.submit())
      Text('搜索').fontWeight(FontWeight.Medium).height(44).fontSize(16).fontColor($r('app.color.brand_text'))
        .padding({ left: 4, right: 5 }).onClick(() => this.submit())
    }.width('100%').padding({ left: 6, right: 14, top: 12, bottom: 9 })
  }

  @Builder
  category(label: string, value: SearchScope) {
    Text(label).layoutWeight(1).fontSize(15).maxLines(1).height(38).textAlign(TextAlign.Center)
      .fontWeight(this.scope === value || (value === 'mine' && this.scope === 'received') ?
        FontWeight.Bold : FontWeight.Regular)
      .fontColor(this.scope === value || (value === 'mine' && this.scope === 'received') ?
        $r('app.color.brand_text') : $r('app.color.text_muted'))
      .border({ width: { bottom: 2 }, color: this.scope === value || (value === 'mine' && this.scope === 'received') ?
        $r('app.color.brand_accent') : Color.Transparent })
      .accessibilityText((this.scope === value || (value === 'mine' && this.scope === 'received')) ?
        label + '，已选中' : label)
      .onClick(() => this.choose(value === 'mine' && this.scope === 'received' ? 'received' : value))
  }

  @Builder
  chip(label: string, action: () => void) {
    Text(label).fontSize(14).maxLines(1).textAlign(TextAlign.Center).height(34).borderRadius(18)
      .fontColor($r('app.color.brand_text'))
      .backgroundColor($r('app.color.bg_chip'))
      .padding({ left: 14, right: 14 }).onClick(() => action())
  }

  // Read reactive @State directly through `this` inside each @Builder rather
  // than passing a boolean by value, so ArkUI refreshes highlights immediately.
  @Builder
  filter(label: string, value: string) {
    Text(label).fontSize(14).maxLines(1).textAlign(TextAlign.Center).height(34).borderRadius(18)
      .fontWeight(this.kind === value ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.kind === value ? $r('app.color.brand_on_accent') : $r('app.color.brand_text'))
      .backgroundColor(this.kind === value ? $r('app.color.brand_accent') : $r('app.color.bg_chip'))
      .padding({ left: 14, right: 14 })
      .accessibilityText(this.kind === value ? label + '，已选中' : label)
      .onClick(() => {
        this.kind = value
        this.submit()
      })
  }

  @Builder
  albumChip(label: string, value: SearchScope) {
    Text(label).fontSize(14).maxLines(1).textAlign(TextAlign.Center).height(34).borderRadius(18)
      .fontWeight(this.scope === value ? FontWeight.Medium : FontWeight.Regular)
      .fontColor(this.scope === value ? $r('app.color.brand_on_accent') : $r('app.color.brand_text'))
      .backgroundColor(this.scope === value ? $r('app.color.brand_accent') : $r('app.color.bg_chip'))
      .padding({ left: 14, right: 14 })
      .accessibilityText(this.scope === value ? label + '，已选中' : label)
      .onClick(() => this.choose(value))
  }

  @Builder
  filters() {
    if (!this.scoped()) {
      Row() {
        this.category('影像', 'media')
        this.category('人物', 'people')
        this.category('位置', 'places')
        this.category('标签', 'tags')
        this.category('相册', 'mine')
      }.width('100%').padding({ left: 16, right: 16 })
    }
    if (this.scope === 'media' || this.scope === 'mine' || this.scope === 'received') {
      Scroll() {
        Row({ space: 7 }) {
          if (this.scope === 'media') {
            this.filter('全部', '')
            this.filter('照片', 'photo')
            this.filter('动态', 'live')
            this.filter('视频', 'video')
            this.filter('DJI', 'dji')
          } else {
            this.albumChip('我的相册', 'mine')
            this.albumChip('共享给我', 'received')
          }
        }.padding({ left: 18, right: 18 })
      }.width('100%').height(52).align(Alignment.Start).scrollable(ScrollDirection.Horizontal)
        .scrollBar(BarState.Off)
    }
  }

  private shortcut(n: number): void {
    const today = new Date()
    const year = String(today.getFullYear() - (n === 3 ? 1 : 0))
    const month = year + '-' + two(today.getMonth() + 1)
    this.draft = n === 0 ? month + '-' + two(today.getDate()) : n === 1 ? month : year
    this.submit()
  }

  @Builder
  suggestions() {
    Scroll() {
      Column({ space: 14 }) {
        Text(this.contextLabel()).fontSize(20).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        Text(this.scope !== 'media' ? '按名称查找，留空搜索可浏览全部。' : this.scoped() || this.library?.demo ?
          '按文件名或拍摄日期查找，可用空格组合，例如「IMG 2025-08」。' :
          '在群晖中搜索文件名、标签等关键词。加上拍摄日期可缩小范围，例如「海边 2025-08」。')
          .fontSize(14).lineHeight(22).fontColor($r('app.color.text_muted'))
        if (this.scope === 'media') {
          Text('拍摄时间').fontSize(16).fontWeight(FontWeight.Medium).margin({ top: 10 })
            .fontColor($r('app.color.text_primary'))
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(['今天', '本月', '今年', '去年'], (label: string, index: number) => {
              Column() {
                this.chip(label, () => this.shortcut(index))
              }.margin({ right: 8, bottom: 8 })
            })
          }.width('100%')
        }
        if (this.recent.length) {
          Row() {
            Text('最近搜索').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
            Blank()
            Text('清空').fontSize(14).fontColor($r('app.color.brand_text')).height(36)
              .onClick(() => {
                if (this.library) this.library.searches = []
                this.recent = []
              })
          }.width('100%')
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(this.recent, (word: string) => {
              Column() {
                this.chip(word, () => { this.draft = word; this.submit() })
              }.constraintSize({ maxWidth: '100%' }).margin({ right: 8, bottom: 8 })
            }, (word: string) => word)
          }.width('100%')
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 21, right: 21, top: 26, bottom: 24 })
    }.layoutWeight(1).width('100%').align(Alignment.TopStart)
  }

  @Builder
  names() {
    List({ space: 12 }) {
      ForEach(this.hits, (hit: NameHit) => {
        ListItem() {
          Row({ space: 14 }) {
            Stack() {
              if (hit.cover) {
                Thumb({ library: this.library, item: hit.cover, compact: true })
              } else {
                SymbolGlyph($r('sys.symbol.picture_on_square')).fontSize('24vp')
                  .fontColor([$r('app.color.icon_accent')])
              }
            }.width(64).height(64).borderRadius(this.scope === 'people' ? 32 : 10).clip(true)
              .backgroundColor($r('app.color.bg_thumb'))
            Column({ space: 5 }) {
              Text(hit.title).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              Text(hit.subtitle).fontSize(13).fontColor($r('app.color.text_muted'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
            }.layoutWeight(1).alignItems(HorizontalAlign.Start)
            SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('16vp').fontColor([$r('app.color.icon_muted')])
          }.width('100%').onClick(() => this.select(hit))
        }
      }, (hit: NameHit) => hit.key)
      ListItem() {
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
            if (this.error) { Text(this.error).fontSize(14).fontColor($r('app.color.error_text')) }
            Button(this.error ? '重试' : '查找下一页').fontSize(14).onClick(() => this.load())
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
          } else if (!this.hits.length) {
            EmptyPhotos()
            Text('没有匹配项，试试其他名称').fontSize(15).fontColor($r('app.color.text_muted'))
          }
        }.width('100%').padding(24)
      }
    }.layoutWeight(1).width('100%').padding({ left: 19, right: 19 })
  }

  build() {
    Column() {
      this.field()
      this.filters()
      if (!this.started) {
        this.suggestions()
      } else {
        Row() {
          Text(this.contextLabel() + '  ·  ' + (this.loading ? '正在搜索' : this.spaceDenied ? '暂未开通共享空间' :
            this.error ? '搜索未完成' :
            (this.more ? '已找到 ' : '共 ') + (this.scope === 'media' ? this.frames.length : this.hits.length) + ' 项'))
            .fontSize(13).fontColor($r('app.color.text_muted')).layoutWeight(1)
          if (this.scope === 'media' && !this.library?.demo && this.frames.length > 0) {
            Text(this.picking ? '取消选择' : '选择').fontSize(13).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.brand_text')).padding({ left: 10, right: 4, top: 4, bottom: 4 })
              .onClick(() => {
                if (this.picking) this.onCancelPick()
                else this.onStartPick()
              })
          }
        }.width('100%').padding({ left: 20, right: 16, top: 8, bottom: 10 })
        if (this.scope === 'media') {
          Column() {
            Timeline({ library: this.library, frames: this.frames, returnKey: this.returnKey, search: true, more: this.more,
              loading: this.loading, error: this.error, spaceDenied: this.spaceDenied,
              onSwitchPersonal: this.onSwitchPersonal, empty: '没有匹配项，试试其他关键词或日期',
              picking: this.picking, pickedKeys: this.pickedKeys, canPick: !this.library?.demo,
              onTogglePick: (frame: Frame) => this.onTogglePick(frame),
              onStartPick: (frame: Frame) => this.onStartPick(frame),
              onMore: () => this.load(),
              onOpen: (index: number) => this.open(this.frames, index, this.more, () => this.load()) })
          }.width('100%').layoutWeight(1)
        } else {
          this.names()
        }
      }
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
  }
}
