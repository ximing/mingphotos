import { BACKUP_ROOT } from '../core/Upload'
import { recordRoot } from '../core/Recovery'
import { sizeLabel } from '../core/Discovery'
import { BackupQueue, BackupRow, TransferView } from '../core/Queue'
import type { SavedDevice } from '../core/Recovery'
import type { SyncMode } from '../core/Queue'
import { AssetAlbum } from '../core/Asset'
import { two } from '../core/Library'
import { Feed } from './Feed'

@Component
struct HistoryList {
  queue?: BackupQueue
  @Prop @Watch('reload') count: number = 0
  @Prop @Watch('reload') revision: number = 0
  @Prop currentKey: string = ''
  @Prop activity: string = ''
  @Prop phase: string = ''
  @State tasks: boolean = false
  @State private filter: string = ''
  @State private query: string = ''
  @State private matches: number = 0
  private source: Feed<BackupRow> = new Feed<BackupRow>()
  private scroller: Scroller = new Scroller()
  private readonly pageSize: number = 60
  @State private pageNo: number = 0
  @State private unavailable: boolean = false

  aboutToAppear(): void { this.reload() }

  reload(): void {
    this.unavailable = false
    try {
      if (this.tasks) {
        const page = this.queue?.taskPage(this.query, this.filter, this.pageNo * this.pageSize, this.pageSize)
        this.matches = page?.count ?? 0
        if (this.pageNo && this.pageNo * this.pageSize >= this.matches) {
          this.pageNo = 0
          this.reload()
          return
        }
        this.source.update(page?.rows ?? [])
        return
      }
      this.matches = this.queue?.historyCount(this.query) ?? 0
      this.pageNo = Math.min(this.pageNo, Math.max(0, Math.ceil(this.matches / this.pageSize) - 1))
      const rows = this.queue?.history(this.query, this.pageNo * this.pageSize, this.pageSize) ?? []
      this.source.update(rows)
    } catch (_) {
      this.matches = 0
      this.unavailable = true
      this.source.update([])
    }
  }

  private changePage(page: number): void {
    this.pageNo = page
    this.reload()
    this.scroller.scrollEdge(Edge.Top)
  }

  private status(row: BackupRow): string {
    if (row.status === 'saved') return '已上传并校验'
    if (row.status === 'skipped') return row.verifiedAt ? '曾核验' : '按记录跳过'
    if (row.status === 'missing') return '未找到副本，已跳过'
    if (row.status === 'excluded') return '本次不备份'
    if (row.status === 'failed') return '需重试'
    if (row.key === this.currentKey && this.activity && this.phase !== 'paused') return this.activity
    return this.phase === 'ready' ? '待确认' : '待备份'
  }

  @Builder
  option(label: string, value: string) {
    Text(label).textAlign(TextAlign.Center).layoutWeight(1).fontSize(13).height(34).maxLines(1)
      .borderRadius(17).fontWeight(this.filter === value ? FontWeight.Bold : FontWeight.Normal)
      .fontColor(this.filter === value ? $r('app.color.brand_on_accent') : $r('app.color.brand_text'))
      .backgroundColor(this.filter === value ? $r('app.color.brand_accent') : $r('app.color.bg_chip'))
      .onClick(() => { this.filter = value; this.changePage(0) })
  }

  private checked(row: BackupRow): string {
    if (!row.verifiedAt) return '来自上次手选清单'
    const date = new Date(row.verifiedAt)
    return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) +
      '  ' + two(date.getHours()) + ':' + two(date.getMinutes())
  }

  build() {
    Column({ space: 12 }) {
      Row({ space: 4 }) {
        ForEach(['当前任务', '已核验记录'], (label: string, index: number) => {
          Text(label).height(40).textAlign(TextAlign.Center).layoutWeight(1).fontSize(15).borderRadius(18)
            .fontWeight(FontWeight.Medium).fontColor($r('app.color.brand_text'))
            .backgroundColor(this.tasks === (index === 0) ? $r('app.color.bg_surface') : Color.Transparent)
            .onClick(() => { this.tasks = index === 0; this.filter = ''; this.changePage(0) })
        })
      }.width('100%').padding(4).backgroundColor($r('app.color.bg_chip')).borderRadius(22)
      TextInput({ text: this.query, placeholder: '按文件名查找' })
        .fontSize(15).height(44).backgroundColor($r('app.color.bg_input'))
        .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
        .caretColor($r('app.color.brand_accent')).onChange((text: string) => {
          this.query = text
          this.changePage(0)
        })
      if (this.tasks) {
        Row({ space: 5 }) {
          this.option('全部', '')
          this.option('待备份', 'pending')
          this.option('完成', 'done')
          this.option('失败', 'failed')
          this.option('排除', 'excluded')
        }.width('100%')
      }
      Text(this.tasks ? '当前列表 ' + this.matches + ' 项' :
        (this.query ? '匹配 ' + this.matches : '已核验 ' + this.count) + ' 项。记录显示校验时的结果。')
        .fontSize(13).fontColor($r('app.color.text_muted')).width('100%')
      List({ space: 10, scroller: this.scroller }) {
        LazyForEach(this.source, (row: BackupRow) => {
          ListItem() {
            Column({ space: 6 }) {
              Text(row.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
              Text(this.status(row) + (row.verifiedAt ? '  ·  ' + this.checked(row) : '') + (row.moving ? '  ·  动态照片' : '') + (row.bytes ? '  ·  ' + sizeLabel(row.bytes) : ''))
                .fontSize(13).fontColor($r('app.color.brand_text'))
              if (row.targets.length) {
                Text(row.targets.join('\n')).fontSize(12).lineHeight(18).fontColor($r('app.color.text_secondary'))
              }
            }.width('100%').alignItems(HorizontalAlign.Start).padding(15)
              .borderRadius(15).backgroundColor($r('app.color.bg_surface'))
          }
        }, (row: BackupRow) => row.key + '-' + row.verifiedAt + row.status)
        if (!this.matches) {
          ListItem() {
            Text(this.unavailable ? '备份记录暂时无法读取，请稍后重试' : this.tasks ? '没有符合条件的任务' : this.count ? '没有匹配的备份记录' : '照片或视频通过群晖校验后，会显示在这里。')
              .width('100%').textAlign(TextAlign.Center).padding(30).fontSize(14).fontColor($r('app.color.text_muted'))
          }
        }
      }.width('100%').layoutWeight(1).scrollBar(BarState.Auto)
      if (this.matches > this.pageSize) {
        Row({ space: 10 }) {
          Button('上一页').height(38).fontSize(14).enabled(this.pageNo > 0)
            .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
            .onClick(() => this.changePage(this.pageNo - 1))
          Text((this.pageNo + 1) + ' / ' + Math.ceil(this.matches / this.pageSize))
            .fontSize(14).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center).layoutWeight(1)
          Button('下一页').height(38).fontSize(14).enabled((this.pageNo + 1) * this.pageSize < this.matches)
            .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
            .onClick(() => this.changePage(this.pageNo + 1))
        }.width('100%')
      }
    }.width('100%').height('100%').constraintSize({ maxWidth: 840 }).padding(15)
  }
}

export function backupTitle(state: TransferView, demo: boolean): string {
  switch (state.phase) {
    case 'checking': return '核对群晖已有照片'
    case 'ready': return state.remaining ? '待备份  ·  ' + state.remaining + ' 项' : '按记录无需上传'
    case 'running': return demo ? '正在演练' : '备份中'
    case 'failed': return state.itemFailed ? '有一项需要重试' : '核对未完成'
    case 'paused': return '已暂停'
    case 'done': return demo ? '演练完成' : '已完成检查'
    case 'picking': return '等待选择'
    case 'albums': return '选择一个相册'
    case 'unavailable': return '备份已暂停'
    default: return demo ? '体验手机备份' : '备份到个人空间'
  }
}

@Component
export struct BackupPane {
  private readonly choiceStyle: RadioStyle = {
    checkedBackgroundColor: $r('app.color.icon_accent'),
    uncheckedBorderColor: $r('app.color.icon_muted'),
    indicatorColor: $r('app.color.bg_surface')
  }
  queue?: BackupQueue
  @Link showHistory: boolean
  @Prop state: TransferView = new TransferView()
  @Prop albumsEnabled: boolean = false
  @Prop demo: boolean = false
  @Prop targetHost: string = ''
  @Prop targetUser: string = ''
  @State private expanded: boolean = false
  @State private page: number = 0
  @State private wide: boolean = false
  @State private choice: number = -1
  @State private mode: SyncMode = 'all'
  @State private tasks: boolean = false
  @State private videos: boolean = false
  @State private chosenLog: string = ''
  @State private confirmUnlink: boolean = false

  private free(): boolean {
    return !this.state.logWaiting && !this.state.logBusy && ['idle', 'done', 'cancelled'].includes(this.state.phase)
  }

  private pick(moving: boolean = false, recover: boolean = false): void {
    this.page = 0
    this.expanded = false
    this.queue?.pick(moving, recover)
  }

  private rowLabel(row: BackupRow): string {
    if (row.status === 'saved') return '已校验'
    if (row.status === 'skipped') return row.verifiedAt ? '曾备份' : '按记录跳过'
    if (row.status === 'missing') return '未找到副本，已跳过'
    if (row.status === 'failed') return '需重试'
    if (this.state.prior) return '待核对'
    return this.state.phase === 'ready' ? '待确认' : '待核对'
  }

  private pageRows(): BackupRow[] {
    const rows = this.state.rows
    if (!this.expanded) return []
    const start = this.page * 5 < rows.length ? this.page * 5 : 0
    return rows.slice(start, start + 5)
  }

  private checkedAt(): string {
    const date = new Date(this.state.last)
    return (date.getMonth() + 1) + ' 月 ' + date.getDate() + ' 日   ' + two(date.getHours()) + ':' + two(date.getMinutes())
  }

  // Read live labels inside the builder even if inspection ends in the same frame.
  @Builder
  primary(label: () => string, action: () => void) {
    Button(label()).width('100%').height(46).fontSize(15).fontWeight(FontWeight.Medium)
      .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent')).onClick(action)
  }

  @Builder
  secondary(label: () => string, action: () => void) {
    Button(label()).width('100%').height(43).fontSize(14)
      .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text')).onClick(action)
  }

  @Builder
  hint(label: string | (() => string)) {
    Text(typeof label === 'string' ? label : label()).fontColor($r('app.color.text_muted')).fontSize(13).lineHeight(20).width('100%')
  }

  @Builder
  stat(label: string, position: number) {
    Column({space: 4}) {
      Text(String(position === 0 ? this.state.saved : position === 1 ? this.state.skipped :
        position === 2 ? this.state.failed : this.state.total)).fontSize(22).fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Bold)
      Text(label).fontSize(12).fontColor($r('app.color.text_muted'))
    }.layoutWeight(1)
  }

  private canResume(): boolean {
    return !!this.state.albumUri && this.state.albums[this.choice]?.uri === this.state.albumUri &&
      this.videos === this.state.videos
  }

  private selectAlbum(index: number): void {
    this.choice = index
    this.mode = this.canResume() ? 'resume' : 'all'
  }

  @Builder
  rule(value: SyncMode, title: string, detail: string) {
    Row({ space: 10 }) {
      Column({ space: 3 }) {
        Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
        Text(detail).fontSize(13).lineHeight(18).fontColor($r('app.color.text_muted'))
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      Radio({ value: value, group: 'sync-rule' }).checked(this.mode === value)
        .radioStyle(this.choiceStyle)
        .onChange((on: boolean) => { if (on) this.mode = value })
    }.width('100%').padding(12).borderRadius(14)
      .backgroundColor(this.mode === value ? $r('app.color.bg_chip_active') : $r('app.color.bg_surface_soft'))
      .onClick(() => { this.mode = value })
  }

  @Builder
  albums() {
    this.hint('只扫描你选定的相册。动态照片的主图和短片一起核对。')
    this.hint('系统低于 HarmonyOS 6.0.2 时，请选“全部照片与视频”或自建相册。')
    ForEach(this.state.albums, (album: AssetAlbum, i: number) => {
      Row({space: 10}) {
        SymbolGlyph($r('sys.symbol.picture')).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
        Text(album.name).fontColor($r('app.color.text_primary')).layoutWeight(1).fontSize(15).maxLines(2)
        Text(album.count + ' 项').fontSize(12).fontColor($r('app.color.text_muted'))
        Radio({value: String(i), group: 'mobile-album'}).checked(this.choice === i)
          .radioStyle(this.choiceStyle)
          .onChange((selected: boolean) => { if (selected) this.selectAlbum(i) })
      }.width('100%').padding(10).borderRadius(13)
        .backgroundColor(this.choice === i ? $r('app.color.bg_chip_active') : $r('app.color.bg_surface_soft')).onClick(() => this.selectAlbum(i))
    }, (a: AssetAlbum) => a.uri)
    Row() {
      Text('包含普通视频').fontSize(15).fontColor($r('app.color.text_secondary')).layoutWeight(1)
      Toggle({type: ToggleType.Switch, isOn: this.videos}).selectedColor($r('app.color.brand_accent'))
        .onChange((v: boolean) => {
          this.videos = v
          if (this.mode === 'resume' && !this.canResume()) this.mode = 'all'
        })
    }.width('100%')
    if (this.choice >= 0 && this.choice < this.state.albums.length) {
      Text('备份方式').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
      if (this.canResume()) {
        this.rule('resume', '继续上次任务', '沿用上次进度，继续处理未完成和新增的项目。')
      }
      this.rule('all', '扫描并备份全部', '检查整个相册，只处理没有备份记录的版本。已从群晖删除的照片不会自动补回。')
      this.rule('new', '只备份新增项目', '立即在本机记录现有版本，只备份之后新增或修改的项目。')
      this.primary(() => this.demo ? '开始模拟' : this.mode === 'new' ? '记录起点并开启' : '确认并开启备份',
        () => this.queue?.enable(this.choice, this.videos, this.mode))

    }
    this.secondary(() => '返回', () => this.queue?.cancel())
  }

  @Builder
  receipt() {
    Column({space: 10}) {
      Row() {
        Text(this.state.prior ? '上次手选' : this.state.phase === 'ready' ? '所选文件' : '手选明细')
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).layoutWeight(1)
        Button(this.expanded ? '收起' : '查看 ' + this.state.rows.length + ' 项')
          .height(34).fontSize(13).fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
          .onClick(() => { this.page = 0; this.expanded = !this.expanded })
      }.width('100%')
      if (this.expanded) {
        ForEach(this.pageRows(), (row: BackupRow) => {
          Divider().color($r('app.color.divider'))
          Row({space: 8}) {
            Column({space: 4}) {
              Text(row.name).fontSize(14).fontColor($r('app.color.text_primary')).width('100%')
              Text((row.moving ? '动态照片  ·  ' : '') + sizeLabel(row.bytes))
                .fontSize(12).fontColor($r('app.color.text_muted')).width('100%')
            }.layoutWeight(1)
            Text(this.rowLabel(row)).fontSize(13).fontColor(row.status === 'failed' ? $r('app.color.error_text') : $r('app.color.brand_text'))
          }.width('100%')
          if (row.targets.length > 0) {
            Text(row.targets.join('\n')).fontSize(12).fontColor($r('app.color.text_muted')).width('100%')
          }
        }, (r: BackupRow) => r.key + r.status + r.targets.length + this.state.phase)
        if (this.state.rows.length > 5) {
          Row({space: 6}) {
            Button('上一页').layoutWeight(1).height(34).fontSize(13).enabled(this.page > 0)
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text')).onClick(() => { this.page-- })
            Text((this.page + 1) + ' / ' + Math.ceil(this.state.rows.length / 5))
              .fontSize(12).fontColor($r('app.color.text_muted'))
            Button('下一页').layoutWeight(1).height(34).fontSize(13).enabled((this.page + 1) * 5 < this.state.rows.length)
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text')).onClick(() => { this.page++ })
          }.width('100%')
        }
      }
      if (this.state.prior && this.state.remaining > 0) {
        this.hint(() => '上次还有 ' + this.state.remaining + ' 项未完成。可以重选整批，也可以只选未完成的原件。')
        this.secondary(() => '重选未完成的文件', () => this.pick(false, true))
      }
    }.width('100%').padding(12).backgroundColor($r('app.color.bg_surface_soft')).borderRadius(16)
  }

  @Builder
  task() {
    Column({space: 14}) {
      Row({ space: 10 }) {
        SymbolGlyph($r('sys.symbol.clock')).fontSize('20vp').fontColor([$r('app.color.icon_accent')])
        Text('备份记录').fontSize(15).fontColor($r('app.color.text_primary')).layoutWeight(1)
        Text(this.state.historyCount + ' 项').fontSize(14).fontColor($r('app.color.brand_text'))
        SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('14vp').fontColor([$r('app.color.icon_muted')])
      }.width('100%').padding(13).borderRadius(14).backgroundColor($r('app.color.bg_surface_muted'))
        .onClick(() => { this.tasks = false; this.showHistory = true })
      if (this.state.taskCount > 0) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.picture_on_square')).fontSize('20vp').fontColor([$r('app.color.icon_accent')])
          Text(this.state.prior && !this.state.automatic ? '上次任务明细' : '任务明细').fontSize(15).fontColor($r('app.color.text_primary')).layoutWeight(1)
          Text(this.state.taskCount + ' 项').fontSize(14).fontColor($r('app.color.brand_text'))
          SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('14vp').fontColor([$r('app.color.icon_muted')])
        }.width('100%').padding(13).borderRadius(14).backgroundColor($r('app.color.bg_surface_muted'))
          .onClick(() => { this.tasks = true; this.showHistory = true })
      }
      if (this.demo) {
        Text('演示时不读取图库，也不上传文件').fontSize(13).lineHeight(20).fontColor($r('app.color.warn_text'))
          .padding(10).width('100%').backgroundColor($r('app.color.warn_bg')).borderRadius(11)
      } else {
        Column({space: 4}) {
          Text(this.targetUser + '  ·  个人空间').fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).width('100%')
          this.hint(() => this.targetHost)
          this.hint('查重范围    个人空间')
          this.hint('新增位置    ' + BACKUP_ROOT.slice('/home/Photos/'.length) + '/年/月')
        }.width('100%').padding(12).borderRadius(14).backgroundColor($r('app.color.bg_surface_soft'))
      }
      if (this.state.phase === 'albums') {
        this.albums()
      } else if (this.state.phase === 'picking') {
        LoadingProgress().width(36).height(36).color($r('app.color.icon_accent'))
      } else {
        if (this.state.total && this.state.phase !== 'ready') {
          Row() {
            this.stat('已上传', 0)
            this.stat('已跳过', 1)
            this.stat('需重试', 2)
            this.stat('已发现', 3)
          }.width('100%').padding({top: 14, bottom: 14}).borderRadius(14).backgroundColor($r('app.color.bg_surface_muted'))
        }
        if (this.state.phase === 'ready' && this.state.remaining > 0 && !this.demo) {
          this.hint(() => this.state.selectedBytes > 0 ?
            '预计 ' + sizeLabel(this.state.selectedBytes) + (this.state.unknownSize ? '，部分文件或动态片段大小待导出后核对' : '') :
            '文件大小待导出后核对')
        }
        if (this.state.excluded > 0) { this.hint(() => '本次排除 ' + this.state.excluded + ' 项，不计入已备份。') }
        if (this.state.current) {
          Text(this.state.current).fontSize(15).maxLines(2).textOverflow({overflow: TextOverflow.Ellipsis})
            .fontColor($r('app.color.text_secondary')).width('100%')
        }
        if (this.state.status) {
          Text(this.state.status).fontColor($r('app.color.text_muted')).fontSize(13).lineHeight(20).width('100%')
        }
        if (this.state.phase === 'running') {
          Progress({value: this.state.percent, total: 100, type: ProgressType.Linear}).width('100%')
            .color($r('app.color.brand_accent')).backgroundColor($r('app.color.divider'))
        }
        if (this.state.message) {
          Text(this.state.message).fontSize(14).lineHeight(21)
            .fontColor(this.state.failed ? $r('app.color.error_text') : $r('app.color.brand_text')).width('100%')
        }
        if (this.state.rows.length > 0 && this.state.phase !== 'running' && this.state.phase !== 'checking') { this.receipt() }
        if (this.state.phase === 'ready') {
          this.secondary(() => this.state.known ? '重新核对所选原件' : '先核对群晖，不上传', () => this.queue?.inspect())
          this.hint(() => this.state.inspected && this.state.remaining > 0 ?
            '确认补传会把未找到的原件重新上传，包括你在群晖删除的照片。' :
            '手动核对不会上传。需要恢复已删除的照片时，请核对后再确认补传。')
        }
        if (this.state.logBusy) {
          this.hint(() => this.state.logWaiting ? '正在接续本机去重记录，请保持应用在前台。' : '正在处理群晖记录，请保持应用在前台。')
        } else if (this.state.logWaiting) {
          this.hint('请先在「群晖去重记录」完成接续，避免再次上传已从群晖删除的照片。')
        } else if (this.free()) {
          if (!this.demo && !this.state.logName && !this.state.historyCount) {
            this.hint('如果重装后没有自动接续，可在「群晖去重记录」手动找回旧记录。')
          }
          this.primary(() => this.demo ? '选择 3 项演示素材' : '从图库选择照片和视频', () => this.pick())
          if (!this.demo) { this.secondary(() => '只选动态照片', () => this.pick(true)) }
        } else if (this.state.phase === 'checking') {
          this.secondary(() => '停止核对', () => this.queue?.stopInspection())
        } else if (this.state.phase === 'running') {
          this.secondary(() => '暂停', () => this.queue?.pause())
        } else {
          this.primary(() => this.state.phase === 'ready' ?
            !this.state.remaining ? '完成' : this.demo ? '开始演练' : (this.state.inspected ? '确认补传 ' : '确认备份 ') + this.state.remaining + ' 项' :
            this.state.phase === 'failed' ? '重试并继续' : '继续', () => this.queue?.run())
          if (this.state.itemFailed && this.state.manual && this.state.remaining > 1) {
            this.secondary(() => '仅重试这一项', () => this.queue?.run(true))
          }
          if (this.state.itemFailed && (this.state.remaining > 1 || !this.state.manual)) {
            this.secondary(() => '跳过此项，继续其余文件', () => this.queue?.skipFailed())
          }
          if (this.state.phase !== 'ready' || this.state.remaining > 0) {
            this.secondary(() => !this.state.manual && this.state.automatic && this.state.phase !== 'ready' ? '取消任务并关闭自动备份' : '取消任务',
              () => this.queue?.cancel())
          }
        }
        if (this.state.recent.length && (!this.state.rows.length || this.state.phase === 'running')) {
          Divider().color($r('app.color.divider'))
          ForEach(this.state.recent, (row: string) => {
            Text(row).width('100%').fontSize(13).fontColor($r('app.color.text_secondary')).maxLines(1).textOverflow({overflow: TextOverflow.Ellipsis})
          })
        }
      }
    }.padding(19).borderRadius(22).backgroundColor($r('app.color.bg_surface')).width('100%').alignItems(HorizontalAlign.Start)
  }

  private logTime(time: number): string {
    if (!time) return '暂无同步时间'
    const date = new Date(time)
    return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) +
      '  ' + two(date.getHours()) + ':' + two(date.getMinutes())
  }

  @Builder
  recordSettings() {
    Row() {
      Text('群晖去重记录').fontColor($r('app.color.text_primary')).fontSize(17).fontWeight(FontWeight.Bold).layoutWeight(1)
      Text(this.state.logWaiting ? (this.state.logBusy ? '接续中' : '待接续') :
        this.state.logEnabled ? '已开启' : this.state.logName ? '已暂停' : '未开启')
        .fontColor($r('app.color.brand_text')).fontSize(13)
    }.width('100%')
    if (this.state.logName) {
      this.hint(() => this.state.logFolder ? recordRoot + '/' + this.state.logFolder : this.state.logName)
      if (!this.state.logWaiting) {
        this.hint(() => '本机 ' + this.state.logCount + ' 条  ·  ' +
          (this.state.logUpdated ? '上次同步 ' + this.logTime(this.state.logUpdated) : '尚未同步'))
      }
    } else {
      this.hint('在 ' + recordRoot + ' 下按机型创建目录，同名时自动加序号。开启后会保存文件指纹和内部校验编号。')
      this.hint('同机重装后登录原群晖账号，若系统保留了目录信息，就能找回已同步的记录，无需手机原片。')
    }
    if (this.state.logBusy) {
      LoadingProgress().width(28).height(28).color($r('app.color.icon_accent'))
    } else {
      if (this.state.logMessage) { this.hint(() => this.state.logMessage) }
      if (this.state.bindingWarning) {
        Text(this.state.bindingWarning).fontSize(13).lineHeight(20).width('100%').fontColor($r('app.color.warn_text'))
      }
      if (this.state.logWaiting) {
        if (this.confirmUnlink) {
          this.hint('仅清除本机的接续设置。群晖记录会保留，未找回前备份可能会重新上传已删除的照片。')
          this.secondary(() => '确认取消自动接续', () => {
            this.confirmUnlink = false
            this.queue?.manageLog('abandon')
          })
          this.secondary(() => '返回', () => { this.confirmUnlink = false })
        } else {
          this.primary(() => this.state.logPaused ? '接续并继续保存记录' : '重试接续', () => this.queue?.manageLog('resume'))
          this.secondary(() => '取消自动接续', () => { this.confirmUnlink = true })
        }
      } else if (this.free()) {
        if (this.state.logName) {
          if (this.state.logEnabled) {
            this.secondary(() => '立即同步记录', () => this.queue?.manageLog('save'))
            this.secondary(() => '暂停保存记录', () => this.queue?.manageLog('disable'))
          } else {
            this.secondary(() => '继续保存记录', () => this.queue?.manageLog('enable'))
          }
        } else {
          if (!this.chosenLog) {
            this.primary(() => '为本机新建记录', () => this.queue?.manageLog('enable'))
          }
          this.secondary(() => this.state.devices.length ? '刷新设备列表' : '找回旧设备记录', () => {
            this.chosenLog = ''
            this.queue?.manageLog('list')
          })
          ForEach(this.state.devices, (device: SavedDevice) => {
            Column({space: 6}) {
              Row({space: 6}) {
                Text(device.label).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.brand_text')).layoutWeight(1)
                if (this.chosenLog === device.id) {
                  Text('已选').fontSize(12).fontColor($r('app.color.brand_on_accent')).padding({left: 8, right: 8, top: 3, bottom: 3})
                    .borderRadius(10).backgroundColor($r('app.color.brand_accent'))
                }
              }.width('100%')
              Text(this.logTime(device.updated)).fontSize(13).fontColor($r('app.color.text_muted')).width('100%')
            }.width('100%').padding(12).borderRadius(12)
              .backgroundColor(this.chosenLog === device.id ? $r('app.color.bg_chip_active') : $r('app.color.bg_surface_soft'))
              .onClick(() => { this.chosenLog = device.id })
          }, (device: SavedDevice) => device.id + '-' + device.updated)
          if (this.chosenLog) {
            this.hint('请确认是原设备。接续后会合并跳过记录并继续保存，不会开启相册自动备份。')
            this.primary(() => '确认接续所选目录', () => {
              this.queue?.manageLog('restore', this.chosenLog)
              this.chosenLog = ''
            })
            this.secondary(() => '取消选择', () => { this.chosenLog = '' })
          }
        }
      }
    }
  }

  @Builder
  settings() {
    Column({space: 13}) {
      Row() {
        Text('仅 Wi-Fi').fontColor($r('app.color.text_primary')).fontSize(16).fontWeight(FontWeight.Medium).layoutWeight(1)
        Toggle({type: ToggleType.Switch, isOn: this.state.wifi}).selectedColor($r('app.color.brand_accent'))
          .enabled(this.free() || (this.state.logWaiting && !this.state.logBusy) || this.state.phase === 'paused').onChange((v: boolean) => this.queue?.setWifi(v))
      }.width('100%')
      if (this.state.wifi) { this.hint('开始每个文件前先检查 Wi-Fi。') }
      else { this.hint('允许使用移动数据，视频可能消耗较多流量。') }
      Divider().color($r('app.color.divider'))
      if (!this.demo) {
        this.recordSettings()
        Divider().color($r('app.color.divider'))
      }
      if (!this.albumsEnabled) {
        Text('系统选择器').fontSize(17).fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Bold)
        this.hint('每次最多选 50 项。只读取你选中的内容，动态照片和配套短片会一起备份。')
      } else {
      Text('前台自动备份').fontSize(17).fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Bold)
      if (this.state.automatic) {
        Text(this.state.albumName + (this.state.videos ? '  ·  照片和视频' : '  ·  照片和动态片段'))
          .fontColor($r('app.color.text_muted')).fontSize(13).width('100%')
        this.hint(() => this.state.rule === 'new' ? '仅备份新增和修改的项目' : '继续上次任务，自动检查新增内容')
        if (this.free()) {
          this.primary(() => '检查新增内容', () => this.queue?.startAlbum())
          this.secondary(() => '更改备份方式或相册', () => {
            this.choice = -1
            this.videos = this.state.videos
            this.queue?.chooseAlbum()
          })
        }
        this.secondary(() => '关闭自动备份', () => this.queue?.disable())
      } else {
        this.hint('开启后仅备份你选择的相册。登录后和回到前台时检查新增照片，停留期间每 5 分钟检查一次。')
        if (this.free()) {
          this.secondary(() => this.demo ? '体验选择相册' : '授权并选择相册', () => {
            this.choice = -1
            this.videos = this.state.videos
            this.queue?.chooseAlbum()
          })
        }
      }
      }
      if (this.state.last > 0) { Text('上次完成    ' + this.checkedAt()).fontColor($r('app.color.text_muted')).fontSize(13).width('100%') }
      Divider().color($r('app.color.divider'))
      this.hint('本机已记录的版本会直接跳过。在群晖删除照片后不会自动补回，也不会删除手机原件。')
      this.hint('群晖还在索引时，其他目录的副本可能暂时查不到。请等索引完成再核对。')
      if (!this.demo) {
        this.hint('需要 File Station 写入权限。备份时请保持应用在前台，等群晖完成索引后再查看。')
      }
    }.padding(19).borderRadius(22).backgroundColor($r('app.color.bg_surface')).width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    if (this.state.phase === 'unavailable') {
      Column({ space: 12 }) {
        Text('备份记录暂时无法读取').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
        this.hint('备份已暂停。请检查本机剩余空间后重新打开帧藏。浏览照片不受影响。')
      }.width('100%').padding(24)
    } else if (this.showHistory) {
      HistoryList({ queue: this.queue, count: this.state.historyCount, tasks: this.tasks,
        revision: this.state.revision, phase: this.state.phase, currentKey: this.state.currentKey,
        activity: this.state.activity })
    } else {
      this.controls()
    }
  }

  @Builder
  controls() {
    Scroll() {
      Flex({direction: this.wide ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start}) {
        Column() { this.task() }.width(this.wide ? '57%' : '100%').flexShrink(0)
        Column() { this.settings() }.width(this.wide ? '43%' : '100%').flexShrink(0)
          .padding({left: this.wide ? 16 : 0, top: this.wide ? 0 : 14})
      }.width('100%').constraintSize({maxWidth: 1070}).padding({left: 15, right: 15, top: 8, bottom: 30})
    }.height('100%').width('100%').align(Alignment.Top).scrollBar(BarState.Auto)
      .onAreaChange((_: Area, a: Area) => { this.wide = Number(a.width) >= 700 })
  }
}
