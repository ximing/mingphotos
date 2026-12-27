import { PrivacySheet } from '../views/PrivacySheet'
import { display } from '@kit.ArkUI'
import { albumCapable, backupFor, forgetBackup } from '../core/Backup'
import { BackupQueue, TransferView } from '../core/Queue'
import { browse, dateQuery, TimeWindow, hingeFor, Hinge, navigationSize } from '../core/Discovery'
import { loginLayout, SafeInsets } from '../core/Layout'
import { BackupPane } from '../views/BackupPane'
import { common } from '@kit.AbilityKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { Frame, PhotoAlbum, Selection, merge, isSessionExpired } from '../core/Library'
import { Library, saveFile, discard } from '../core/Media'
import { readDiag, clearDiag, recordDiag } from '../core/Diag'
import { Picks } from '../widget/Picks'
import { addressFor, readAddress, selectAddress } from '../core/Identity'
import type { Address } from '../core/Identity'
import { Connect, ConfirmConnection, ReauthSheet } from '../views/Connect'
import { Desk, MemoryCover } from '../views/Desk'
import { Albums } from '../views/Albums'
import { PhotoModes, Years } from '../views/Years'
import { PhotoView, PhotoFolder } from '../core/Gallery'
import type { PhotoMode } from '../core/Gallery'
import { SmartGroups } from '../views/SmartAlbums'
import { SmartView, SmartGroup } from '../core/Smart'
import { Timeline } from '../views/Feed'
import { Viewer } from '../views/Viewer'

const ALBUMS = 4

interface LocalRecord { owner: string; items?: Selection[] }

@Entry
@Component
struct Index {
  @State private policyMode: string = ''
  @State private connected: boolean = false
  @State private signing: boolean = false
  @State private decision: string = ''
  private resolveDecision?: (answer: string) => void
  private previous?: Address
  @State private host: string = ''
  @State private ip: string = ''
  @State private account: string = ''
  @State private loginError: string = ''
  @State private reauth: boolean = false
  @State private reauthBusy: boolean = false
  @State private reauthError: string = ''
  @State private diagOpen: boolean = false
  @State private diagLines: string[] = []
  @State private deskRetrySeq: number = 0
  private pendingRetry: string = ''
  private pendingSelection?: Selection
  @State private tab: number = 0
  @State private album: PhotoAlbum = new PhotoAlbum()
  @State private smart: SmartView = new SmartView()
  @State private smartRevision: number = 0
  @State private albumRevision: number = 0
  @State private team: boolean = false
  @State private photoView: PhotoView = new PhotoView()
  @State private folders: PhotoFolder[] = []
  private folderId: number = 0
  private folderCursor: number = 0
  private moreFolders: boolean = true
  @State private frames: Frame[] = []
  @State private catalog: Frame[] = []
  @State private filtered: Frame[] = []
  @State private search: boolean = false
  @State private query: string = ''
  @State private kind: string = ''
  @State private narrowed: boolean = false
  @StorageProp('safeInsets') private insets: SafeInsets = new SafeInsets()
  @State private widthVp: number = 360
  @State private heightVp: number = 720
  @State private hinge: Hinge = new Hinge()
  @State private showHistory: boolean = false
  @State private transfer: TransferView = new TransferView()
  @StorageProp('foreground') @Watch('focusChanged') private foreground: boolean = true
  private supportsAlbums: boolean = false
  private queue?: BackupQueue
  private checkTimer: number = -1
  private periods: TimeWindow[] = []
  private top: number = 0
  private left: number = 0
  private fold: (status: display.FoldStatus) => void = () => this.checkFold()
  @State private single: Frame[] = []
  @State private loading: boolean = false
  @State private more: boolean = true
  @State private error: string = ''
  @State private active: number = -1
  @State private selected: Selection[] = []
  @State private choosing: boolean = false
  @State private settings: boolean = false
  @State private generation: number = 0
  @StorageLink('openPick') @Watch('incoming') private openPick: string = ''
  private library?: Library
  private book?: Picks
  private cursor: number = 0
  private session: number = 0
  private ctx: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext

  focusChanged(): void {
    this.queue?.foreground(this.foreground)
    if (this.foreground) this.checkFold()
  }

  private checkFold(): void {
    try {
      if (!display.isFoldable()) return
      const state = display.getFoldStatus()
      if (state === display.FoldStatus.FOLD_STATUS_HALF_FOLDED ||
        state === display.FoldStatus.FOLD_STATUS_HALF_FOLDED_WITH_SECOND_EXPANDED ||
        state === display.FoldStatus.FOLD_STATUS_EXPANDED_WITH_SECOND_HALF_FOLDED ||
        state === display.FoldStatus.FOLD_STATUS_HALF_FOLDED_WITH_SECOND_HALF_FOLDED ||
        state === display.FoldStatus.FOLD_STATUS_FOLDED_WITH_SECOND_HALF_FOLDED) {
        const ui = this.getUIContext()
        for (const r of display.getCurrentFoldCreaseRegion().creaseRects) {
          const next = hingeFor(this.widthVp, this.heightVp,
            ui.px2vp(r.left) - this.left, ui.px2vp(r.top) - this.top, ui.px2vp(r.width), ui.px2vp(r.height))
          if (next.left || next.top) { this.hinge = next; return }
        }
      }
    } catch (_) {}
    this.hinge = new Hinge()
  }

  private resize(a: Area): void {
    this.widthVp = Number(a.width)
    this.heightVp = Number(a.height)
    this.left = Number(a.globalPosition.x)
    this.top = Number(a.globalPosition.y)
    this.checkFold()
  }

  aboutToAppear(): void {
    try { if (display.isFoldable()) display.on('foldStatusChange', this.fold) } catch (_) {}
    this.book = new Picks(this.ctx.filesDir)
    try { this.previous = readAddress(fs.readTextSync(this.ctx.filesDir + '/address.json')) }
    catch (_) { this.previous = undefined }
    if (this.previous) {
      this.host = this.previous.host
      this.ip = this.previous.ip
      this.account = this.previous.account
    }
    if (this.openPick.startsWith('d') &&
      this.book.items().some((p: Selection) => p.key === this.openPick)) this.connect('', '', true)
  }

  aboutToDisappear(): void {
    this.answer('cancel')
    clearInterval(this.checkTimer)
    this.queue?.close()
    try { if (display.isFoldable()) display.off('foldStatusChange', this.fold) } catch (_) {}
    this.library?.close()
    ++this.session
  }

  onBackPress(): boolean {
    if (this.reauth) { this.closeReauth(); return true }
    if (this.policyMode) { this.policyMode = ''; return true }
    if (this.decision) { this.answer('cancel'); return true }
    if (this.active >= 0) { this.dismiss(); return true }
    if (this.diagOpen) { this.diagOpen = false; return true }
    if (this.settings) { this.settings = false; return true }
    if (this.showHistory) { this.showHistory = false; return true }
    if (this.search) { this.hideSearch(); return true }
    if (this.tab === 0 && this.photoView.parent) { this.backPhotos(); return true }
    if (this.tab === ALBUMS && (this.album.id || this.smart.kind)) { this.backAlbum(); return true }
    if (this.connected && this.tab !== 0) { this.changeTab(0); return true }
    return false
  }

  private toast(label: string): void {
    try { this.getUIContext().getPromptAction().showToast({ message: label, duration: 2200 }) } catch (_) {}
  }

  private ask(step: string): Promise<string> {
    return new Promise<string>((resolve: (value: string) => void) => {
      this.resolveDecision = resolve
      this.decision = step
    })
  }

  private answer(choice: string): void {
    const resolve = this.resolveDecision
    this.resolveDecision = undefined
    this.decision = ''
    if (resolve) resolve(choice)
  }

  private promptReauth(kind: string, selection?: Selection): void {
    if (!this.connected || this.library?.demo || this.reauth) return
    this.pendingRetry = kind
    this.pendingSelection = selection
    this.reauthError = ''
    this.reauth = true
    recordDiag('auth', 'session_expired', kind || 'general')
  }

  private closeReauth(): void {
    if (this.reauthBusy) return
    this.reauth = false
    this.reauthError = ''
    this.pendingRetry = ''
    this.pendingSelection = undefined
  }

  private async submitReauth(password: string, otp: string): Promise<void> {
    if (this.reauthBusy || !this.library?.api || this.library.demo) return
    const id = this.session
    this.reauthBusy = true
    this.reauthError = ''
    try {
      await this.library.api.login(this.account, password, otp)
      if (this.session !== id) return
      recordDiag('auth', 'reauth_ok', this.pendingRetry || 'general')
      const retry = this.pendingRetry
      const sel = this.pendingSelection
      this.reauth = false
      this.reauthError = ''
      this.pendingRetry = ''
      this.pendingSelection = undefined
      this.toast('会话已恢复')
      if (retry === 'load') {
        this.error = ''
        this.load()
      } else if (retry === 'selection' && sel) {
        this.openSelection(sel)
      } else if (retry === 'years' && this.tab === 0 && this.photoView.mode === 'year') {
        this.reset()
      } else if (retry === 'smart' && this.tab === ALBUMS && this.smart.kind) {
        this.smartRevision++
      } else if (retry === 'albums' && this.tab === ALBUMS) {
        this.albumRevision++
      } else if (retry === 'desk') {
        this.deskRetrySeq++
      } else if (retry === 'backup' && this.queue && this.transfer.phase === 'failed') {
        this.queue.run()
      } else if (this.showingItems() && this.error) {
        this.error = ''
        this.load()
      }
    } catch (e) {
      if (this.session === id) {
        this.reauthError = (e as Error).message || '重新登录失败，请核对密码或验证码'
        recordDiag('auth', 'reauth_fail', this.reauthError)
      }
    } finally {
      if (this.session === id) this.reauthBusy = false
    }
  }

  private localOwners(): string[] {
    const owners: string[] = []
    for (const name of ['desk/choices.json', 'highlights.json', 'mobile-backup.json']) {
      const file = this.ctx.filesDir + '/' + name
      try {
        if (!fs.accessSync(file)) continue
        const record = JSON.parse(fs.readTextSync(file)) as LocalRecord
        if (name === 'desk/choices.json' && record.items?.length === 0) continue
        owners.push(typeof record.owner === 'string' ? record.owner : '')
      } catch (_) { owners.push('') }
    }
    // A previous process may have exited after a journal write but before the
    // corresponding batch update. Apply the same account-switch confirmation.
    const history = this.ctx.filesDir + '/mobile-history.jsonl'
    try {
      if (fs.accessSync(history)) {
        const header = fs.readLinesSync(history).next().value
        owners.push(JSON.parse(header) as string)
      }
    } catch (_) { owners.push('') }
    return owners
  }

  private remember(address: Address): void {
    const file = this.ctx.filesDir + '/address.json'
    const text = JSON.stringify(address)
    try {
      saveFile(file + '.tmp', text)
      if (fs.readTextSync(file + '.tmp') !== text) throw new Error()
      fs.renameSync(file + '.tmp', file)
    } catch (_) {
      discard(file + '.tmp')
      throw new Error('无法保存连接，请检查本机可用空间')
    }
    this.previous = address
    this.host = address.host
    this.ip = address.ip
    this.account = address.account
  }

  private async connect(password: string, otp: string, demo: boolean): Promise<void> {
    if (this.signing || this.connected) return
    this.signing = true
    this.loginError = ''
    const id = ++this.session
    let library: Library | undefined
    try {
      const target = demo ? undefined : addressFor(this.host, this.ip, this.account)
      library = new Library(this.ctx, target?.host ?? '', target?.ip ?? '')
      let owner = 'demo'
      if (target) {
        if (!library.api) throw new Error('无法建立群晖会话')
        await library.api.login(target.account, password, otp)
        if (this.session !== id) { library.close(); return }
        const saved = await selectAddress(target, this.previous, this.localOwners(),
          (step: string) => this.session === id ? this.ask(step) : Promise.resolve('cancel'))
        if (this.session !== id || !saved) { library.close(); return }
        this.remember(saved)
        owner = saved.owner
      }
      const main = new Picks(this.ctx.filesDir)
      this.book = demo && main.holdsPrivatePicks() ? new Picks(this.ctx.filesDir, true) : main
      this.book.enter(owner)
      this.selected = this.book.items()
      this.supportsAlbums = albumCapable()
      library.setOwner(owner)
      this.queue = backupFor(this.ctx, library, owner, (view: TransferView) => {
        if (this.session === id) {
          const newlyFailed = view.phase === 'failed' &&
            (this.transfer.phase !== 'failed' || this.transfer.message !== view.message)
          this.transfer = view
          if (newlyFailed && !library?.demo && view.message && isSessionExpired(new Error(view.message))) {
            this.promptReauth('backup')
          }
        }
      })
      this.checkTimer = setInterval(() => { if (id === this.session && this.foreground) this.queue?.check() }, 300000)
      this.library = library
      this.connected = true
      this.team = false
      this.tab = 0
      this.reset()
      this.incoming()
      this.queue?.foreground(this.foreground)
    } catch (e) {
      library?.close()
      if (this.session === id) this.loginError = (e as Error).message || '无法连接，请稍后重试'
    } finally { this.signing = false }
  }

  private async requestLeave(): Promise<void> {
    if (!this.library || this.decision) return
    const id = this.session
    if (!this.library.demo || this.selected.length) {
      const choice = await this.ask(this.library.demo ? 'demo' : 'logout')
      if (this.session !== id || choice !== 'clear') return
    }
    this.leave()
  }

  private leave(): void {
    ++this.session
    ++this.generation
    clearInterval(this.checkTimer)
    this.queue?.close()
    this.queue = undefined
    this.showHistory = false
    this.album = new PhotoAlbum()
    this.smart = new SmartView()
    this.photoView = new PhotoView()
    this.folders = []
    this.transfer = new TransferView()
    this.catalog = []
    this.filtered = []
    this.search = false
    const wasDemo = this.library?.demo
    this.active = -1
    this.connected = false
    this.policyMode = ''
    this.settings = false
    this.reauth = false
    this.reauthBusy = false
    this.reauthError = ''
    this.pendingRetry = ''
    this.pendingSelection = undefined
    this.diagOpen = false
    this.diagLines = []
    clearDiag()
    this.selected = []
    this.frames = []
    this.single = []
    this.loading = false
    this.more = false
    this.error = ''
    if (!wasDemo || this.openPick.startsWith('d')) this.openPick = ''
    this.library?.close()
    this.library = undefined
    this.book?.clear()
    if (!wasDemo) {
      forgetBackup(this.ctx.filesDir)
      discard(this.ctx.filesDir + '/highlights.json')
      discard(this.ctx.filesDir + '/highlights.json.tmp')
      this.account = ''
      this.previous = undefined
      discard(this.ctx.filesDir + '/address.json')
      discard(this.ctx.filesDir + '/address.json.tmp')
    }
  }

  private showingItems(): boolean {
    return (this.tab === 0 && this.photoView.mode !== 'year') || this.tab === 1 ||
      (this.tab === ALBUMS && (this.album.id > 0 || this.smart.items()))
  }

  private folderMode(): boolean { return this.tab === 0 && this.photoView.mode === 'folder' }

  private openPhotos(view: PhotoView): void {
    if (this.tab !== 0) return
    this.photoView = view
    this.reset()
  }

  private changeMode(mode: PhotoMode): void {
    if (mode === this.photoView.mode && !this.photoView.parent && !this.search) return
    this.openPhotos(new PhotoView(mode))
  }

  private backPhotos(): void {
    if (this.photoView.parent) this.openPhotos(this.photoView.parent)
  }

  private openCell(index: number): void {
    const frame = this.filtered[index]
    if (!frame) return
    if (this.tab === 0 && this.photoView.mode === 'month' && !this.search) {
      this.openPhotos(this.photoView.zoom(frame.stamp))
    } else {
      this.active = index
    }
  }

  private openSmart(view: SmartView): void {
    this.album = new PhotoAlbum()
    this.smart = view
    this.reset()
  }

  private backAlbum(): void {
    this.openSmart(this.smart.back())
  }

  private async load(): Promise<void> {
    if (this.loading || !this.more || !this.library || !this.showingItems()) return
    const id = this.generation
    this.loading = true
    this.error = ''
    try {
      if (this.folderMode() && this.moreFolders) {
        const dirs = await this.library.gallery.folders(this.team, this.folderId, this.folderCursor)
        if (id !== this.generation) return
        this.folderId = dirs.id
        this.folderCursor += dirs.count
        const seen = new Set<number>(this.folders.map((f: PhotoFolder) => f.id))
        const fresh = dirs.folders.filter((folder: PhotoFolder) => {
          if (seen.has(folder.id)) return false
          seen.add(folder.id)
          return true
        })
        this.folders = this.folders.concat(fresh)
        this.moreFolders = dirs.more && fresh.length > 0
        if (this.moreFolders) return
      }
      const page = this.folderMode() ? await this.library.gallery.files(this.team, this.folderId, this.cursor) :
        this.tab === ALBUMS && this.smart.kind ? await this.library.smart.items(this.smart, this.cursor) :
        this.tab === ALBUMS ? await this.library.albumItems(this.album.id, this.cursor, this.album.received) :
        this.periods.length ? await this.library.dates(this.team, this.periods, this.cursor) :
        await this.library.page(this.team, this.tab === 1, this.cursor)
      if (id !== this.generation) return
      const result = merge(this.frames, page.frames, this.smart.kind === 'recent')
      const stuck = page.count > 0 && page.frames.length > 0 && result.length === this.frames.length
      this.more = page.more && !stuck
      this.cursor += page.count
      this.frames = result
      if (this.tab === 0 && !this.folderMode() && !this.periods.length) this.catalog = result
      this.applySearch()
      if (stuck) this.toast('群晖返回了重复页，已暂停翻页')
    } catch (e) {
      if (id === this.generation) {
        this.error = (e as Error).message || '读取照片失败'
        if (!this.library?.demo && isSessionExpired(e)) {
          this.promptReauth('load')
        }
      }
    } finally { if (id === this.generation) this.loading = false }
  }

  private applySearch(): void {
    this.filtered = browse(this.frames, this.query, this.tab === 1 ? 'video' : this.kind)
  }

  private hideSearch(): void {
    this.search = false
    this.kind = ''
    this.query = ''
    if (this.narrowed) this.reset()
    else this.applySearch()
  }

  private requestDate(): void {
    if (this.tab === ALBUMS || this.folderMode()) { this.applySearch(); return }
    const ranges = dateQuery(this.query)
    if (!ranges.length) { this.applySearch(); return }
    this.periods = ranges
    this.narrowed = true
    this.reset(true)
  }

  private reset(preserveSearch: boolean = false): void {
    if (!preserveSearch) {
      this.search = false
      this.query = ''
      this.periods = []
      this.kind = ''
      this.narrowed = false
    }
    this.filtered = []
    if (!this.narrowed && this.tab === 0) this.periods = this.photoView.ranges()
    this.folders = []
    this.folderId = this.photoView.folder?.id ?? 0
    this.folderCursor = 0
    this.moreFolders = this.folderMode()
    this.generation++
    this.cursor = 0
    this.frames = []
    this.error = ''
    this.loading = false
    this.more = true
    if (this.showingItems()) this.load()
  }

  private changeTab(value: number): void {
    this.showHistory = false
    if (value === this.tab) {
      if (value === ALBUMS && (this.album.id || this.smart.kind)) this.openSmart(new SmartView())
      return
    }
    this.album = new PhotoAlbum()
    this.smart = new SmartView()
    this.tab = value
    this.reset()
  }

  private dismiss(): void {
    this.active = -1
    this.single = []
  }

  private incoming(): void {
    if (!this.connected || !this.openPick || this.decision) return
    this.policyMode = ''
    if (this.openPick === 'memories') {
      this.openPick = ''
      this.settings = false
      this.dismiss()
      this.changeTab(2)
      return
    }
    if (this.library?.demo && !this.openPick.startsWith('d')) {
      this.requestLeave()
      return
    }
    const key = this.openPick
    this.openPick = ''
    const selected = this.selected.find((p: Selection) => p.key === key)
    if (selected) this.openSelection(selected)
    else this.toast('此精选已移除或属于其他账号')
  }

  private async openSelection(p: Selection): Promise<void> {
    const library = this.library
    if (!library) return
    const id = this.session
    this.settings = false
    this.dismiss()
    this.changeTab(2)
    try {
      const result = await library.page(p.team, false, 0, p.id)
      if (id !== this.session || this.tab !== 2) return
      if (result.frames.length !== 1 || result.frames[0].key() !== p.key ||
          (!p.sample && result.frames[0].stamp !== p.stamp)) {
        this.toast('原片已移动、更新或无权访问')
        return
      }
      this.single = result.frames
      this.active = 0
    } catch (e) {
      if (id === this.session) {
        if (!library.demo && isSessionExpired(e)) {
          this.promptReauth('selection', p)
        } else {
          this.toast((e as Error).message)
        }
      }
    }
  }

  private async toggle(f: Frame, quiet: boolean = false): Promise<void> {
    if (!this.library || !this.book || this.choosing || this.library.demo !== (f.sample > 0)) {
      if (quiet) throw new Error('请稍后重试')
      return
    }
    if (quiet && this.selected.some((p: Selection) => p.key === f.key())) return
    this.choosing = true
    const id = this.session
    try {
      await this.book.toggle(f, this.library)
      if (id !== this.session) return
      this.selected = this.book.items()
      if (!quiet) this.toast(this.selected.some((p: Selection) => p.key === f.key()) ? '已加入桌面精选' : '已移出桌面精选')
    } catch (e) {
      if (quiet) throw new Error('添加失败')
      if (this.session === id) {
        if (!this.library.demo && isSessionExpired(e)) {
          this.promptReauth('')
        } else {
          this.toast((e as Error).message || '更新桌面精选失败')
        }
      }
    }
    finally { this.choosing = false }
  }

  private remove(p: Selection): void {
    if (!this.book) return
    try {
      this.book.remove(p.key)
      this.selected = this.book.items()
      this.toast('已移出精选，原片未改动')
    } catch (_) { this.toast('移除失败，请重试') }
  }

  @Builder
  action(icon: Resource, label: string, run: () => void) {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph(icon).fontSize('21vp').fontColor([$r('app.color.brand_text')])
    }.width(40).height(40).accessibilityText(label).backgroundColor($r('app.color.bg_chip')).onClick(run)
  }

  private folded(): boolean { return this.hinge.left > 0 || this.hinge.top > 0 }

  private rail(): number {
    return this.folded() ? 0 : navigationSize(this.widthVp, this.heightVp)
  }

  private headerWidth(): number { return this.hinge.left || this.widthVp - this.rail() }
  private headerHeight(): number { return this.hinge.top || this.heightVp }

  @Builder
  navigation(value: number, title: string, icon: Resource) {
    Flex({ direction: this.rail() > 80 ? FlexDirection.Row : FlexDirection.Column,
      justifyContent: this.rail() > 80 ? FlexAlign.Start : FlexAlign.Center, alignItems: ItemAlign.Center }) {
      SymbolGlyph(icon).fontSize('23vp')
        .fontWeight(this.tab === value ? FontWeight.Medium : FontWeight.Regular)
        .fontColor([this.tab === value ? $r('app.color.brand_text') : $r('app.color.text_muted')])
        .margin({ left: this.rail() > 80 ? 17 : 0, right: this.rail() > 80 ? 13 : 0, bottom: this.rail() > 80 ? 0 : 4 })
      Text(title).fontSize(this.rail() > 80 ? 16 : 12).fontWeight(this.tab === value ? FontWeight.Bold : FontWeight.Regular)
        .fontColor(this.tab === value ? $r('app.color.brand_text') : $r('app.color.text_muted'))
    }.width(this.rail() > 0 ? '100%' : '20%').height(this.rail() > 80 || this.heightVp < 360 ? 51 : 58)
      .borderRadius(17).backgroundColor(this.tab === value && this.rail() ? $r('app.color.bg_chip_active') : Color.Transparent)
      .accessibilityText(title).onClick(() => this.changeTab(value))
  }

  @Builder
  destinations() {
    this.navigation(0, '照片', $r('sys.symbol.picture'))
    this.navigation(1, '视频', $r('sys.symbol.play_round_rectangle'))
    this.navigation(ALBUMS, '相册', $r('sys.symbol.picture_on_square'))
    this.navigation(2, '回忆', $r('sys.symbol.arrow_counterclockwise_clock'))
    this.navigation(3, '备份', $r('sys.symbol.cloud_and_arrow_up'))
  }

  @Builder
  side() {
    Column({ space: this.heightVp < 360 ? 0 : 8 }) {
      if (this.heightVp >= 465) {
        Row({ space: 10 }) {
          Image($r('app.media.logo')).width(34).height(34).borderRadius(9)
          if (this.rail() > 80) {
            Text('映日').fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
              .letterSpacing(2).fontSize(22)
          }
        }.margin({ top: 12, bottom: 20 })
      }
      this.destinations()
      Blank()
      if (this.rail() > 80 && this.heightVp > 495) {
        Text(this.library?.demo ? '离线演示' : this.transfer.automatic ? '自动备份已开启' : '已连接群晖')
          .fontSize(12).fontColor($r('app.color.text_muted')).padding(10)
      }
    }.padding({ top: 15, left: 8, right: 8, bottom: 14 }).width(this.rail()).height('100%').flexShrink(0)
      .backgroundColor($r('app.color.bg_page'))
  }

  @Builder
  chip(name: string, key: string) {
    Button(name).padding({ left: this.headerWidth() < 360 ? 9 : 13, right: this.headerWidth() < 360 ? 9 : 13 })
      .fontSize(13).fontColor(this.kind === key ? $r('app.color.brand_on_accent') : $r('app.color.brand_text')).height(32)
      .backgroundColor(this.kind === key ? $r('app.color.brand_accent') : $r('app.color.bg_chip')).onClick(() => {
        this.kind = key
        this.applySearch()
      })
  }

  private inlineSearch(): boolean {
    return this.headerWidth() >= 640 && this.headerHeight() < 540
  }

  @Builder
  searchBox() {
    Column({ space: 8 }) {
      Flex({ direction: this.inlineSearch() ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
        Row({ space: 6 }) {
          TextInput({ text: this.query, placeholder: '文件名或日期，如 2025-08' })
            .height(42).layoutWeight(1).fontSize(14)
            .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent'))
            .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
            .enterKeyType(EnterKeyType.Search)
            .onChange((text: string) => {
              this.query = text
              if (this.narrowed) { this.periods = []; this.narrowed = false; this.reset(true) }
              this.applySearch()
            }).onSubmit(() => this.requestDate())
          if (this.tab !== ALBUMS && !this.folderMode() && dateQuery(this.query).length > 0 && !this.narrowed) {
            Button('查日期').height(39).fontSize(13)
              .fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent'))
              .onClick(() => this.requestDate())
          }
        }.width(this.tab === 0 && this.inlineSearch() ? '50%' : '100%').flexShrink(0)
        if (this.tab === 0) {
          Scroll() {
            Row({ space: 7 }) {
              this.chip('全部', '')
              this.chip('照片', 'photo')
              this.chip('动态', 'live')
              this.chip('视频', 'video')
              this.chip('DJI', 'dji')
            }
          }.scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off).align(Alignment.Start)
            .width(this.inlineSearch() ? '50%' : '100%').flexShrink(0)
            .padding({ top: this.inlineSearch() ? 5 : 8, left: this.inlineSearch() ? 12 : 0 })
        }
      }.width('100%').height(this.tab === 0 && !this.inlineSearch() ? 82 : 42)
      Text((this.narrowed ? '日期范围内' : '已加载 ' + this.frames.length + ' 项') +
        '   ·   匹配 ' + this.filtered.length + ' 项' + (this.more ? '   ·   到底部可继续查找' : ''))
        .fontColor($r('app.color.text_muted')).fontSize(12).width('100%')
    }.padding({ left: 16, right: 16, top: 5, bottom: 4 }).width('100%')
  }

  private pageTitle(): string {
    if (this.folderMode()) return this.photoView.folder?.name || '文件夹'
    if (this.tab === ALBUMS) return this.smart.title() || this.album.name || '相册'
    if (this.tab === 3) return this.showHistory ? '备份记录' : '手机备份'
    return this.tab === 0 ? '照片' : this.tab === 1 ? '视频' : '回忆'
  }

  @Builder
  topArea() {
    Row({ space: 8 }) {
      if (this.tab === 0 && this.photoView.parent) {
        this.action($r('sys.symbol.arrow_left'), this.folderMode() ? '返回上级文件夹' : '返回上一级时间视图',
          () => this.backPhotos())
      } else if (this.tab === 3 && this.showHistory) {
        this.action($r('sys.symbol.arrow_left'), '返回手机备份', () => { this.showHistory = false })
      } else if (this.tab === ALBUMS && (this.album.id || this.smart.kind)) {
        this.action($r('sys.symbol.arrow_left'), this.smart.group ? '返回分组列表' : '返回相册列表', () => this.backAlbum())
      }
      Column({ space: 4 }) {
        Text(this.pageTitle())
          .fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Bold)
          .minFontSize(16).maxFontSize(this.headerHeight() < 480 ? 22 : 28)
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        if (this.tab === ALBUMS) {
          Text(this.smart.kind ? this.smart.subtitle() : this.album.id ? this.album.subtitle() :
            this.library?.demo ? '离线演示   /   映日' : '群晖相册')
            .fontColor($r('app.color.text_muted')).fontSize(13)
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        } else if (this.library?.demo || this.tab === 3) {
          Text(this.library?.demo ? '离线演示   /   映日' : '仅备份到个人空间')
            .fontColor($r('app.color.text_muted')).fontSize(13)
        } else {
          Row({ space: 5 }) {
            Text(this.team ? '共享空间' : '个人空间').fontSize(14).fontColor($r('app.color.brand_text'))
            SymbolGlyph($r('sys.symbol.chevron_down')).fontSize('13vp').fontColor([$r('app.color.brand_text')])
          }.height(23).onClick(() => {
            this.team = !this.team
            this.photoView = new PhotoView(this.photoView.mode)
            this.catalog = []
            this.reset()
          })
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      if (this.tab !== 3 && this.headerWidth() >= 480 &&
        (this.transfer.phase === 'running' || this.transfer.phase === 'failed' || this.transfer.phase === 'paused')) {
        Button(this.transfer.phase === 'running' ? '备份中' : this.transfer.phase === 'paused' ? '已暂停' : '备份需重试')
          .backgroundColor($r('app.color.warn_bg')).fontColor($r('app.color.warn_text')).fontSize(13)
          .onClick(() => this.changeTab(3))
      }
      if (this.showingItems()) {
        if (this.search) { this.action($r('sys.symbol.xmark'), '收起搜索', () => this.hideSearch()) }
        else { this.action($r('sys.symbol.magnifyingglass'), '搜索与筛选', () => { this.search = true }) }
      }
      if ((this.tab < 2 || this.tab === ALBUMS) && !this.library?.demo) {
        this.action($r('sys.symbol.arrow_clockwise'), '刷新', () => {
          if (this.tab === ALBUMS && this.smart.kind && !this.smart.items()) this.smartRevision++
          else if (this.tab === ALBUMS && !this.showingItems()) this.albumRevision++
          else this.reset(this.search)
        })
      }
      this.action($r('sys.symbol.gearshape'), '连接设置', () => { this.settings = true })
    }.width('100%').padding({ left: 19, right: 16, top: this.headerHeight() < 480 ? 5 : 16, bottom: 8 })
  }

  @Builder
  bottomBar() {
    Divider().color($r('app.color.divider')).strokeWidth(1)
    Row() { this.destinations() }.width('100%').height(60).backgroundColor($r('app.color.bg_page'))
  }

  private coverHeight(): number {
    const search = this.search ? (this.tab !== 0 || this.inlineSearch() ? 77 : 117) : 0
    return this.headerHeight() - (this.headerHeight() < 480 ? 140 : 170) - search
  }

  // When the device is resting on its hinge, keep filters and navigation on
  // the first panel. The list on the second panel can scroll independently.
  @Builder
  foldHeader() {
    Column() {
      Scroll() {
        Column() {
          this.topArea()
          if (this.search) { this.searchBox() }
          if (this.coverHeight() >= 92) {
            if (this.showingItems() && this.filtered.length) {
              ForEach([this.filtered[0]], (f: Frame) => {
                Column() {
                  MemoryCover({ library: this.library, frame: f })
                }.width('100%').height(this.coverHeight()).borderRadius(18).clip(true)
                  .accessibilityText('打开首项 ' + f.name).onClick(() => { this.active = 0 })
              }, (f: Frame) => f.key() + ':' + f.cache)
            } else {
              Image(this.hinge.left ? $rawfile('scene3.jpg') : $rawfile('scene1.jpg'))
                .objectFit(ImageFit.Cover).width('100%').height(this.coverHeight()).borderRadius(18)
            }
          }
        }.width('100%')
      }.width('100%').layoutWeight(1).align(Alignment.Top).padding({ left: 12, right: 12 })
      this.bottomBar()
    }.width(this.hinge.left || '100%').height(this.hinge.top || '100%').flexShrink(0)
      .margin({ right: this.hinge.right - this.hinge.left, bottom: this.hinge.bottom - this.hinge.top })
  }

  @Builder
  gallery() {
    Flex({ direction: this.hinge.top ? FlexDirection.Column : FlexDirection.Row }) {
      if (this.folded()) { this.foldHeader() }
      else if (this.rail()) { this.side() }
      Column() {
        if (!this.folded()) {
          this.topArea()
          if (this.search) { this.searchBox() }
        }
        Column() {
          if (this.tab === ALBUMS) {
            Albums({ library: this.library, team: this.team, revision: this.albumRevision,
              visible: !this.album.id && !this.smart.kind,
              smart: (view: SmartView) => this.openSmart(view),
              open: (album: PhotoAlbum) => { this.album = album; this.reset() },
              expired: () => this.promptReauth('albums') })
            if (this.smart.kind && this.smart.kind !== 'recent') {
              SmartGroups({ library: this.library, view: this.smart, revision: this.smartRevision,
                visible: !this.smart.group,
                select: (group: SmartGroup) => this.openSmart(new SmartView(this.smart.kind, this.smart.team, group)),
                expired: () => this.promptReauth('smart') })
            }
          }
          if (this.tab === 3) {
            BackupPane({ queue: this.queue, showHistory: $showHistory, albumsEnabled: this.supportsAlbums, state: this.transfer,
              targetHost: this.host, targetUser: this.account, demo: this.library?.demo ?? false })
          } else if (this.tab === 2) {
            Desk({
              library: this.library!,
              frames: this.catalog,
              team: this.team,
              retrySeq: this.deskRetrySeq,
              isolated: this.book?.isolated ?? false,
              picks: this.selected,
              pathFor: (p: Selection) => this.book?.pathFor(p) ?? '',
              open: (p: Selection) => this.openSelection(p),
              remove: (p: Selection) => this.remove(p),
              openFrame: (f: Frame) => { this.single = [f]; this.active = 0 },
              onToggle: (f: Frame, quiet?: boolean) => this.toggle(f, quiet ?? false),
              onSessionExpired: () => this.promptReauth('desk')
            })
          } else if (this.tab === 0 && this.photoView.mode === 'year') {
            ForEach([this.generation], (n: number) => {
              Years({ library: this.library, team: this.team,
                select: (stamp: number) => this.openPhotos(this.photoView.zoom(stamp)),
                expired: () => this.promptReauth('years') })
            }, (n: number) => 'years-' + n)
          } else if (this.showingItems()) {
            ForEach([this.generation], (n: number) => {
              Timeline({ library: this.library!, frames: this.filtered, clips: this.tab === 1,
                monthly: this.tab === 0 && this.photoView.mode === 'month',
                folders: this.search ? [] : this.folders,
                onFolder: (dir: PhotoFolder) => this.openPhotos(this.photoView.enter(dir)),
                recent: this.smart.kind === 'recent', more: this.more, loading: this.loading,
                search: this.search, error: this.error, empty: this.search ? '没有匹配项，试试其他关键词' :
                  this.folderMode() ? '此文件夹为空' :
                  this.smart.kind === 'recent' ? '近 30 天没有新添加的照片或视频' :
                  this.tab === ALBUMS ? '这个相册还没有照片或视频' : this.tab === 1 ? '这个空间还没有视频' : '这个空间还没有照片或视频',
                onOpen: (i: number) => this.openCell(i), onMore: () => this.load() })
            }, (n: number) => String(n))
          }
        }.layoutWeight(1).width('100%')
        if (this.tab === 0 && !this.search) {
          PhotoModes({ mode: this.photoView.mode, select: (mode: PhotoMode) => this.changeMode(mode) })
        }
        if (!this.folded() && !this.rail()) { this.bottomBar() }
      }.flexGrow(1).flexBasis(0).width(this.hinge.top ? '100%' : undefined)
        .height(this.hinge.top ? undefined : '100%')
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
  }

  @Builder
  accountPane() {
    Column({ space: 15 }) {
      if (!this.folded() && this.widthVp >= 700 && this.heightVp >= 540) {
        Image($rawfile('scene1.jpg')).width('100%').aspectRatio(2.15).objectFit(ImageFit.Cover).borderRadius(20)
      }
      Row({ space: 15 }) {
        Image($r('app.media.logo')).width(52).height(52).borderRadius(14)
        Column({ space: 5 }) {
          Text(this.library?.demo ? '离线演示' : this.account).fontSize(18).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.library?.demo ? '未连接群晖' : this.host).fontSize(13).fontColor($r('app.color.text_muted'))
            .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.padding(17).width('100%').borderRadius(20).backgroundColor($r('app.color.bg_surface'))
      if (!this.library?.demo) {
        Row({ space: 9 }) {
          ForEach(['个人空间', '共享空间'], (name: string, i: number) => {
            Button(name).layoutWeight(1).height(46)
              .backgroundColor(this.team === (i === 1) ? $r('app.color.brand_accent') : $r('app.color.bg_chip'))
              .fontColor(this.team === (i === 1) ? $r('app.color.brand_on_accent') : $r('app.color.brand_text')).fontSize(15)
              .onClick(() => { this.catalog = []; this.team = i === 1; this.photoView = new PhotoView(); this.tab = 0; this.showHistory = false; this.album = new PhotoAlbum(); this.smart = new SmartView(); this.diagOpen = false; this.settings = false; this.reset() })
          })
        }.width('100%')
      }
    }.width('100%')
  }

  @Builder
  note(title: string, body: string) {
    Column({ space: 6 }) {
      Text(title).fontColor($r('app.color.text_primary')).fontSize(16).fontWeight(FontWeight.Bold)
      Text(body).fontColor($r('app.color.text_secondary')).fontSize(14).lineHeight(22)
    }.alignItems(HorizontalAlign.Start).width('100%')
  }

  @Builder
  diagSection() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Text('脱敏诊断日志').fontSize(15).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).layoutWeight(1)
        Button('刷新').height(32).fontSize(12)
          .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
          .onClick(() => { this.diagLines = readDiag() })
        Button('清空').height(32).fontSize(12)
          .fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip'))
          .onClick(() => { clearDiag(); this.diagLines = [] })
      }.width('100%')
      Text('仅保存在内存，退出登录后自动清空，不含密码、会话或完整路径。')
        .fontSize(12).lineHeight(18).fontColor($r('app.color.text_muted')).width('100%')
      if (this.diagLines.length === 0) {
        Text('暂无诊断记录').fontSize(13).fontColor($r('app.color.text_muted')).width('100%').padding({ top: 6, bottom: 6 })
      } else {
        Scroll() {
          Column({ space: 6 }) {
            ForEach(this.diagLines, (line: string, idx: number) => {
              Text(line).fontSize(12).lineHeight(18).fontColor($r('app.color.text_secondary')).width('100%')
            }, (line: string, idx: number) => idx + ':' + line)
          }.width('100%').alignItems(HorizontalAlign.Start)
        }.width('100%').constraintSize({ maxHeight: 240 }).scrollBar(BarState.Auto)
      }
    }.width('100%').padding(14).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
  }

  @Builder
  privacyPane() {
    Column({ space: 16 }) {
      Button('查看隐私政策').fontSize(16).height(48).width('100%')
        .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
        .onClick(() => { this.policyMode = 'view' })
      Button(this.diagOpen ? '收起脱敏诊断日志' : '查看脱敏诊断日志').fontSize(15).height(46).width('100%')
        .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
        .onClick(() => {
          this.diagOpen = !this.diagOpen
          if (this.diagOpen) this.diagLines = readDiag()
        })
      if (this.diagOpen) {
        this.diagSection()
      }
      this.note('浏览与备份', '浏览只读，确认备份后才会写入个人空间。不会删除或覆盖原件。浏览缓存最多 120 MB，密码与登录会话仅在内存中使用。')
      if (!this.library?.demo) {
        this.note('本机备份记录', '按当前连接保留已校验的文件版本、名称、大小、动态状态、时间和目标路径，另存最近一批手选清单供重试。不会保存图库临时授权。')
      }
      this.note('桌面精选', '单独保留最多 24 张预览。退出登录或切换账号会清除精选，并清空桌面卡片。')
      this.note(this.library?.demo ? '退出演示' : '撤回同意与退出登录', this.library?.demo ?
        '退出后可连接群晖。演示不会上传文件。' : '确认退出即撤回本次联网同意，并清除本机备份记录和进度、视频标记和桌面精选。下次登录可重新选择。正在发送的文件可能已写入群晖。')
      Button(this.library?.demo ? '退出演示，连接群晖' : '退出登录并清除本机记录')
        .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text')).width('100%').height(50).fontSize(15)
        .onClick(() => this.requestLeave())
      Text('映日   0.3.0').fontSize(12).fontColor($r('app.color.text_muted'))
    }.width('100%')
  }

  @Builder
  settingsTitle() {
    Row({ space: 14 }) {
      this.action($r('sys.symbol.arrow_left'), '返回', () => { this.diagOpen = false; this.settings = false })
      Text('连接与隐私').fontColor($r('app.color.text_primary')).fontWeight(FontWeight.Bold).fontSize(23)
    }.width('100%')
  }

  @Builder
  options() {
    if (this.folded()) {
      Flex({ direction: this.hinge.top ? FlexDirection.Column : FlexDirection.Row }) {
        Scroll() {
          Column({ space: 18 }) {
            this.settingsTitle()
            this.accountPane()
          }.padding(18).width('100%')
        }.width(this.hinge.left || '100%').height(this.hinge.top || '100%').flexShrink(0)
          .margin({ right: this.hinge.right - this.hinge.left, bottom: this.hinge.bottom - this.hinge.top })
        Scroll() {
          Column() { this.privacyPane() }.padding(18).width('100%')
        }.flexGrow(1).flexBasis(0).width(this.hinge.top ? '100%' : undefined)
          .height(this.hinge.top ? undefined : '100%')
      }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
    } else {
      this.flatOptions()
    }
  }

  @Builder
  flatOptions() {
    Scroll() {
      Column({ space: 20 }) {
        this.settingsTitle()
        Flex({ direction: this.widthVp >= 700 ? FlexDirection.Row : FlexDirection.Column, alignItems: ItemAlign.Start }) {
          Column() { this.accountPane() }.width(this.widthVp >= 700 ? '42%' : '100%').flexShrink(0)
          Column() { this.privacyPane() }.width(this.widthVp >= 700 ? '58%' : '100%').flexShrink(0)
            .padding({ left: this.widthVp >= 700 ? 32 : 0, top: this.widthVp >= 700 ? 0 : 20 })
        }.width('100%')
      }.padding(this.widthVp >= 700 ? 32 : 18).width('100%').constraintSize({ maxWidth: 1060 })
    }.width('100%').height('100%').align(Alignment.Top).backgroundColor($r('app.color.bg_page'))
  }

  @Builder
  content() {
    Stack() {
      if (this.decision) {
        ConfirmConnection({ step: this.decision, fromIp: this.previous?.ip ?? '', toIp: this.ip.trim(),
          answer: (choice: string) => this.answer(choice) })
      } else if (!this.connected) {
        Connect({ policyMode: $policyMode, hinge: this.hinge, host: $host, ip: $ip, account: $account, error: this.loginError, busy: this.signing,
          layout: loginLayout(this.widthVp, this.heightVp, this.hinge),
          fromCard: !!this.openPick, onSignIn: (pass: string, code: string, demo: boolean) => this.connect(pass, code, demo) })
      } else {
        this.gallery()
        if (this.settings) { this.options() }
        if (this.policyMode === 'view') {
          PrivacySheet({ hinge: this.hinge, onAnswer: () => { this.policyMode = '' } })
        }
        if (this.active >= 0) {
          Viewer({ library: this.library!, frames: this.single.length ? this.single : this.filtered,
            initial: this.active, picks: this.selected, canLoad: this.showingItems() && this.more && !this.search,
            hinge: this.hinge, screenHeight: this.heightVp, screenWidth: this.widthVp,
            continuous: this.tab === 1, onClose: () => this.dismiss(), onNextPage: () => this.load(),
            onToggle: (f: Frame) => this.toggle(f) })
        }
        if (this.reauth) {
          ReauthSheet({
            host: this.host,
            account: this.account,
            busy: this.reauthBusy,
            error: this.reauthError,
            onSubmit: (pass: string, code: string) => this.submitReauth(pass, code),
            onCancel: () => this.closeReauth()
          })
        }
      }
    }.width('100%').height('100%').clip(true).onAreaChange((_: Area, a: Area) => this.resize(a))
  }

  build() {
    // Full-screen window, safe content. Measure the inner stack so the viewer,
    // fold layout, sheets and navigation all use the same available rectangle.
    Stack() {
      this.content()
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
      .padding({ top: this.insets.top, bottom: this.insets.bottom, left: this.insets.left, right: this.insets.right })
  }
}
