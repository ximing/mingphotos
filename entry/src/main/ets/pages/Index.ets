import { PrivacyGate, PrivacySheet } from '../views/PrivacySheet'
import { display, SymbolGlyphModifier } from '@kit.ArkUI'
import { albumCapable, backupFor } from '../core/Backup'
import { backupOwner, forgetBackup } from '../core/BackupStore'
import { BackupQueue, TransferView } from '../core/Queue'
import { TimeWindow, hingeFor, Hinge, navigationSize } from '../core/Discovery'
import { loginLayout, SafeInsets } from '../core/Layout'
import { backupTitle, BackupPane } from '../views/BackupPane'
import { common } from '@kit.AbilityKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { AccessDeniedError, Frame, PhotoAlbum, Selection, merge, isAccessDenied, isSessionExpired, LoginRejectedError, canDeletePhoto, samePhoto, withoutPhoto, frameIndex } from '../core/Library'
import { Library, saveFile, discard } from '../core/Media'
import { readDiag, clearDiag, recordDiag } from '../core/Diag'
import { Picks } from '../widget/Picks'
import { CardSource } from '../widget/CardSource'
import { addressFor, readAddress, selectAddress } from '../core/Identity'
import type { Address } from '../core/Identity'
import { readLogin, writeLogin, forgetLogin } from '../core/VaultStore'
import type { SavedLogin } from '../core/Vault'
import { BrandBanner } from '../views/BrandArt'
import { Connect, ConfirmConnection, ReauthSheet } from '../views/Connect'
import { Desk, MemoryCover } from '../views/Desk'
import { Albums } from '../views/Albums'
import { PhotoSearch } from '../views/PhotoSearch'
import { NameHit } from '../core/Search'
import { PhotoModes, Years } from '../views/Years'
import { PhotoView, PhotoFolder } from '../core/Gallery'
import type { PhotoMode } from '../core/Gallery'
import { SmartGroups } from '../views/SmartAlbums'
import { SmartView, SmartGroup } from '../core/Smart'
import { Timeline } from '../views/Feed'
import { Viewer } from '../views/Viewer'
import { MomentConfig, MOMENT_MAX_PHOTOS, toggleMomentSelection } from '../core/MomentModel'
import { clearMomentConnection, readMomentConfig } from '../core/MomentStore'
import { MomentConfigSheet } from '../views/MomentConfig'
import { MomentComposeSheet } from '../views/MomentCompose'

const ALBUMS = 4

interface LocalRecord { owner: string; items?: Selection[] }
interface PrivacyConsent { accepted?: boolean }

@Entry
@Component
struct Index {
  @State private policyMode: string = ''
  @State private privacyReady: boolean = false
  @State private connected: boolean = false
  @State private restoring: boolean = true
  @State private restoreIssue: string = ''
  @State private signing: boolean = false
  @State private decision: string = ''
  private resolveDecision?: (answer: string) => void
  private previous?: Address
  private saved?: SavedLogin
  @State @Watch('syncRemembered') private host: string = ''
  @State private ip: string = ''
  @State @Watch('syncRemembered') private account: string = ''
  @State private remembered: boolean = false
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
  @State private search: boolean = false
  @State private searchRevision: number = 0
  @State private received: boolean = true
  @State private albumTeam: boolean = false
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
  @State private spaceDenied: boolean = false
  @State private active: number = -1
  // The gallery and search list stay mounted under Viewer. Only notify the
  // originating list on dismissal, never for intermediate swipes.
  private viewedKey: string = ''
  @State private deleting: boolean = false
  @State private removedResult: Frame = new Frame()
  @State private viewerRevision: number = 0
  @State private galleryTarget: string = ''
  @State private searchTarget: string = ''
  @State private resultMore: boolean = false
  @State private resultLoading: boolean = false
  private nextResults?: () => void
  @State private selected: Selection[] = []
  @State private selectingPicks: boolean = false
  @State private recommendations: Selection[] = []
  @State private choosing: boolean = false
  @State private settings: boolean = false
  @State private momentConfig?: MomentConfig = undefined
  @State private momentConfigRev: number = 0
  @State private momentConfigOpen: boolean = false
  @State private momentConfigPrompt: string = ''
  @State private momentPicking: boolean = false
  @State private momentPicked: Frame[] = []
  @State private momentPickedKeys: string[] = []
  @State private momentComposeOpen: boolean = false
  @State private momentComposeItems: Frame[] = []
  @State private momentComposeBackSeq: number = 0
  private momentPendingCompose: boolean = false
  @State private generation: number = 0
  @StorageLink('openPick') @Watch('incoming') private openPick: string = ''
  private library?: Library
  private book?: Picks
  private cursor: number = 0
  private session: number = 0
  private ctx: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext

  focusChanged(): void {
    this.queue?.foreground(this.foreground)
    if (this.foreground) {
      this.checkFold()
      this.recommendations = this.book?.recommendations() ?? []
    }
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
    this.momentConfig = readMomentConfig(this.ctx)
    this.privacyReady = this.readPrivacy()
    if (this.privacyReady) this.startSession()
  }

  private privacyFile(): string { return this.ctx.filesDir + '/privacy-consent.json' }

  private readPrivacy(): boolean {
    try {
      const saved = JSON.parse(fs.readTextSync(this.privacyFile())) as PrivacyConsent
      return saved.accepted === true
    } catch (_) {
      return false
    }
  }

  private acceptPrivacy(): void {
    const file = this.privacyFile()
    const text = '{"accepted":true}'
    try {
      saveFile(file + '.tmp', text)
      if (fs.readTextSync(file + '.tmp') !== text) throw new Error()
      fs.renameSync(file + '.tmp', file)
    } catch (_) {
      discard(file + '.tmp')
      this.toast('无法保存你的选择，请检查本机可用空间')
      return
    }
    this.privacyReady = true
    this.policyMode = ''
    this.startSession()
  }

  private declinePrivacy(): void {
    try { this.ctx.terminateSelf() } catch (_) {}
  }

  private startSession(): void {
    try { this.previous = readAddress(fs.readTextSync(this.ctx.filesDir + '/address.json')) }
    catch (_) { this.previous = undefined }
    if (this.previous) {
      this.host = this.previous.host
      this.ip = this.previous.ip
      this.account = this.previous.account
    }
    if (this.openPick.startsWith('d') &&
      this.book?.items().some((p: Selection) => p.key === this.openPick)) this.connect('', '', true)
    else this.restore()
  }

  syncRemembered(): void {
    this.remembered = this.saved !== undefined && this.previous !== undefined &&
      this.host === this.previous.host && this.account === this.previous.account
  }

  private async restore(): Promise<void> {
    const id = this.session
    const previous = this.previous
    this.restoreIssue = ''
    if (!previous) { this.restoring = false; return }
    let saved: SavedLogin | undefined
    try {
      saved = await readLogin(previous.host, previous.account)
    } catch (_) {
      if (this.session === id) this.restoreIssue = '无法读取本机登录凭据，请稍后重试'
      return
    }
    if (this.session !== id || this.signing || this.connected) return
    this.saved = saved
    this.syncRemembered()
    if (!saved || this.host !== previous.host || this.ip !== previous.ip || this.account !== previous.account) {
      this.restoring = false
      return
    }
    await this.connect('', '', false, true)
  }

  private async dropSaved(message: string, host: string, account: string): Promise<void> {
    if (!message.includes('账号或密码不正确') || !host || !account) return
    this.saved = undefined
    this.syncRemembered()
    try { await forgetLogin(host, account) } catch (_) {}
  }

  private async persistLogin(address: Address, prior: Address | undefined, password: string,
    deviceId: string, library: Library): Promise<void> {
    const id = this.session
    if (prior && (prior.host !== address.host || prior.account !== address.account)) {
      try { await forgetLogin(prior.host, prior.account) } catch (_) {}
    }
    if (this.session !== id) return
    this.remember(address)
    library.keepSession = false
    try {
      const session = library.api?.currentSession()
      library.keepSession = await writeLogin(address.host, address.account, password, deviceId, session)
      if (this.session !== id) return
      this.saved = { password: password, deviceId: deviceId, session: library.keepSession ? session : undefined }
      this.syncRemembered()
    } catch (_) {
      if (this.session !== id) return
      this.saved = undefined
      this.syncRemembered()
      this.toast('已登录，这次没能在本机记住密码')
    }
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
    if (this.deleting) { this.toast('正在核对群晖删除结果'); return true }
    if (this.reauth) { this.closeReauth(); return true }
    if (this.policyMode) { this.policyMode = ''; return true }
    if (this.decision) { this.answer('cancel'); return true }
    if (this.momentConfigOpen) { this.closeMomentConfig(); return true }
    if (this.momentComposeOpen) { this.momentComposeBackSeq++; return true }
    if (this.active >= 0) { this.dismiss(); return true }
    if (this.momentPicking) { this.stopMomentPicking(); return true }
    if (this.diagOpen) { this.diagOpen = false; return true }
    if (this.settings) { this.settings = false; return true }
    if (this.showHistory) { this.showHistory = false; return true }
    if (this.search) { this.search = false; return true }
    if (this.tab === 2 && this.selectingPicks) { this.selectingPicks = false; return true }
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

  private async promptReauth(kind: string, selection?: Selection): Promise<void> {
    if (!this.connected || this.library?.demo || this.reauth || this.reauthBusy) return
    this.pendingRetry = kind
    this.pendingSelection = selection
    this.reauthError = ''
    recordDiag('auth', 'session_expired', kind || 'general')
    if (this.saved?.password) {
      await this.submitReauth('', '')
      return
    }
    this.reauth = true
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
    const pass = password || this.saved?.password || ''
    const deviceId = otp.trim() ? '' : (this.saved?.deviceId ?? '')
    if (!pass) {
      this.reauthError = '请输入账号和密码'
      this.reauth = true
      return
    }
    this.reauthBusy = true
    this.reauthError = ''
    try {
      const did = await this.library.api.login(this.account, pass, otp, deviceId)
      if (this.session !== id) return
      const nextDevice = did || (otp.trim() ? '' : deviceId)
      if (this.previous) await this.persistLogin(this.previous, this.previous, pass, nextDevice, this.library)
      if (this.session !== id) return
      recordDiag('auth', 'reauth_ok', this.pendingRetry || 'general')
      const retry = this.pendingRetry
      const sel = this.pendingSelection
      this.reauth = false
      this.reauthError = ''
      this.pendingRetry = ''
      this.pendingSelection = undefined
      this.toast('会话已恢复')
      this.library?.invalidatePages()
      this.prepareDesktop(true)
      if (retry === 'search' && this.search) {
        this.searchRevision++
      } else if (retry === 'load') {
        this.error = ''
        this.spaceDenied = false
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
        this.spaceDenied = false
        this.load()
      }
    } catch (e) {
      if (this.session === id) {
        this.reauthError = (e as Error).message || '重新登录失败，请核对密码或验证码'
        this.reauth = true
        if (!password) await this.dropSaved(this.reauthError, this.host, this.account)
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

  private async connect(password: string, otp: string, demo: boolean, automatic: boolean = false): Promise<void> {
    if (this.signing || this.connected) return
    this.signing = true
    this.loginError = ''
    const id = ++this.session
    let library: Library | undefined
    let target: Address | undefined
    let pass = password
    let deviceId = ''
    try {
      target = demo ? undefined : addressFor(this.host, this.ip, this.account)
      if (target && !pass && this.saved && this.previous &&
        target.host === this.previous.host && target.account === this.previous.account) {
        pass = this.saved.password
        if (!otp.trim()) deviceId = this.saved.deviceId
      }
      library = new Library(this.ctx, target?.host ?? '', target?.ip ?? '')
      let owner = 'demo'
      let signedIn = false
      let backupAvailable = true
      if (target) {
        if (!library.api) throw new Error('无法建立群晖会话')
        const prior = this.previous
        const session = automatic && prior && target.host === prior.host && target.account === prior.account &&
          target.ip === prior.ip && !password && !otp ? this.saved?.session : undefined
        const resumed = session ? await library.resume(session) : false
        if (this.session !== id) { library.close(); return }
        const did = resumed ? '' : await library.api.login(target.account, pass, otp, deviceId)
        if (this.session !== id) { library.close(); return }
        const owners = this.localOwners()
        try {
          const stored = await backupOwner(this.ctx)
          if (stored) owners.push(stored)
        } catch (_) {
          // A database failure must not trigger an upload, a reset or a failed password retry.
          backupAvailable = false
        }
        if (this.session !== id) { library.close(); return }
        const saved = await selectAddress(target, prior, owners,
          (step: string) => this.session === id ? this.ask(step) : Promise.resolve('cancel'))
        if (this.session !== id || !saved) { library.close(); return }
        if (!resumed) {
          signedIn = true
          const nextDevice = did || (otp.trim() ? '' : deviceId)
          await this.persistLogin(saved, prior, pass, nextDevice, library)
          if (this.session !== id) { library.close(); return }
        } else if (prior?.owner !== saved.owner) {
          this.remember(saved)
        }
        owner = saved.owner
      }
      const main = new Picks(this.ctx.filesDir)
      this.book = demo && main.holdsPrivatePicks() ? new Picks(this.ctx.filesDir, true) : main
      this.book.enter(owner)
      this.selected = this.book.items()
      this.supportsAlbums = albumCapable()
      library.setOwner(owner)
      if (backupAvailable) {
        try {
          const queue = await backupFor(this.ctx, library, owner, (view: TransferView) => {
            if (this.session === id) {
              const newlyFailed = view.phase === 'failed' &&
                (this.transfer.phase !== 'failed' || this.transfer.message !== view.message)
              this.transfer = view
              if (newlyFailed && !library?.demo && view.message && isSessionExpired(new Error(view.message))) {
                this.promptReauth('backup')
              }
            }
          })
          if (this.session !== id) { queue.close(); library.close(); return }
          this.queue = queue
        } catch (_) {
          if (this.session !== id) { library.close(); return }
          backupAvailable = false
        }
      }
      if (!backupAvailable) {
        this.queue = undefined
        const unavailable = new TransferView()
        unavailable.phase = 'unavailable'
        this.transfer = unavailable
      }
      this.checkTimer = setInterval(() => { if (id === this.session && this.foreground) this.queue?.check() }, 300000)
      this.library = library
      this.connected = true
      this.team = false
      this.tab = 0
      this.reset()
      this.incoming()
      if (!demo) this.prepareDesktop(signedIn)
      this.queue?.foreground(this.foreground)
    } catch (e) {
      library?.close()
      if (this.session === id) {
        this.loginError = (e as Error).message || '无法连接，请稍后重试'
        if (automatic && !(e instanceof LoginRejectedError)) this.restoreIssue = this.loginError
        if (!password && target && e instanceof LoginRejectedError) {
          await this.dropSaved(this.loginError, target.host, target.account)
        }
      }
    } finally {
      this.signing = false
      if (this.session === id && !this.restoreIssue) this.restoring = false
    }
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
    const prior = this.previous
    ++this.session
    ++this.generation
    clearInterval(this.checkTimer)
    this.queue?.close()
    this.queue = undefined
    this.showHistory = false
    this.received = true
    this.albumTeam = false
    this.album = new PhotoAlbum()
    this.smart = new SmartView()
    this.photoView = new PhotoView()
    this.folders = []
    this.transfer = new TransferView()
    this.catalog = []
    this.search = false
    const wasDemo = this.library?.demo
    this.active = -1
    this.deleting = false
    this.removedResult = new Frame()
    this.viewedKey = ''
    this.galleryTarget = ''
    this.searchTarget = ''
    this.nextResults = undefined
    this.connected = false
    this.policyMode = ''
    this.settings = false
    this.momentConfigOpen = false
    this.momentConfigPrompt = ''
    this.momentComposeOpen = false
    this.momentComposeItems = []
    this.momentPendingCompose = false
    this.stopMomentPicking()
    this.reauth = false
    this.reauthBusy = false
    this.reauthError = ''
    this.pendingRetry = ''
    this.pendingSelection = undefined
    this.diagOpen = false
    this.diagLines = []
    clearDiag()
    this.selectingPicks = false
    this.selected = []
    this.recommendations = []
    this.frames = []
    this.single = []
    this.loading = false
    this.more = false
    this.error = ''
    this.spaceDenied = false
    if (!wasDemo || this.openPick.startsWith('d')) this.openPick = ''
    this.library?.close(true)
    this.library = undefined
    this.book?.clear()
    if (!wasDemo) {
      forgetBackup(this.ctx).catch(() => { this.toast('未能清除本机备份记录，请检查设备存储') })
      discard(this.ctx.filesDir + '/highlights.json')
      discard(this.ctx.filesDir + '/highlights.json.tmp')
      this.saved = undefined
      this.remembered = false
      this.account = ''
      this.previous = undefined
      discard(this.ctx.filesDir + '/address.json')
      discard(this.ctx.filesDir + '/address.json.tmp')
      if (prior) { forgetLogin(prior.host, prior.account).catch(() => {}) }
      this.momentConfig = undefined
      clearMomentConnection(this.ctx).catch(() => {})
    }
  }

  private canMomentPick(): boolean {
    return this.connected && !this.library?.demo && this.showingItems() &&
      !(this.tab === 0 && this.photoView.mode === 'month') && this.frames.length > 0
  }

  private syncMomentKeys(): void {
    this.momentPickedKeys = this.momentPicked.map((f: Frame) => f.selectionKey())
  }

  private startMomentPicking(first?: Frame): void {
    if (!this.connected || this.library?.demo) return
    this.momentPicking = true
    this.momentPicked = []
    if (first) {
      try {
        this.momentPicked = toggleMomentSelection([], first)
      } catch (e) {
        this.toast((e as Error).message)
      }
    }
    this.syncMomentKeys()
  }

  private stopMomentPicking(): void {
    this.momentPicking = false
    this.momentPicked = []
    this.momentPickedKeys = []
  }

  private toggleMomentPick(frame: Frame): void {
    if (!this.momentPicking) return
    try {
      this.momentPicked = toggleMomentSelection(this.momentPicked, frame)
      this.syncMomentKeys()
    } catch (e) {
      this.toast((e as Error).message)
    }
  }

  private openMomentCompose(items: Frame[]): void {
    if (!items.length || this.library?.demo) return
    this.momentComposeItems = items.slice()
    if (!this.momentConfig) {
      this.momentPendingCompose = true
      this.momentConfigPrompt = '请先配置 Moment 地址和 AppKey，保存后将直接进入发布页。'
      this.momentConfigOpen = true
      return
    }
    this.momentComposeOpen = true
  }

  private openMomentConfig(reason: string = ''): void {
    this.momentConfigPrompt = reason
    this.momentConfigOpen = true
  }

  private closeMomentConfig(): void {
    this.momentConfigOpen = false
    this.momentConfigPrompt = ''
    this.momentPendingCompose = false
  }

  private momentSelectionSummary(): string {
    if (this.momentPicked.length === 0) return '点选最多 ' + MOMENT_MAX_PHOTOS + ' 张照片，或 1 个视频'
    if (this.momentPicked.length === 1 && this.momentPicked[0].video()) return '已选 1 个视频'
    return '已选 ' + this.momentPicked.length + ' / ' + MOMENT_MAX_PHOTOS + ' 张照片'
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
    if (mode === this.photoView.mode && !this.photoView.parent) return
    this.openPhotos(new PhotoView(mode))
  }

  private backPhotos(): void {
    if (this.photoView.parent) this.openPhotos(this.photoView.parent)
  }

  private openCell(index: number): void {
    const frame = this.frames[index]
    if (!frame) return
    if (this.tab === 0 && this.photoView.mode === 'month') {
      this.openPhotos(this.photoView.zoom(frame.stamp))
    } else {
      this.openTimeline(index)
    }
  }

  private openTimeline(index: number): void {
    this.galleryTarget = ''
    this.active = index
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
    this.spaceDenied = false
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
      if (stuck) this.toast('群晖返回了重复页，已暂停翻页')
    } catch (e) {
      if (id === this.generation) {
        const inSharedSpace = this.tab === ALBUMS ? (!!this.smart.kind && this.smart.team) : (this.tab < 2 && this.team)
        if (inSharedSpace && !this.library?.demo && isAccessDenied(e)) {
          this.spaceDenied = true
          this.error = ''
        } else {
          this.spaceDenied = false
          this.error = (e as Error).message || '读取照片失败'
        }
        if (!this.library?.demo && isSessionExpired(e)) {
          this.promptReauth('load')
        }
      }
    } finally { if (id === this.generation) this.loading = false }
  }

  private reset(): void {
    this.stopMomentPicking()
    this.search = false
    this.removedResult = new Frame()
    this.galleryTarget = ''
    this.searchTarget = ''
    this.periods = this.tab === 0 ? this.photoView.ranges() : []
    this.folders = []
    this.folderId = this.photoView.folder?.id ?? 0
    this.folderCursor = 0
    this.moreFolders = this.folderMode()
    this.generation++
    this.cursor = 0
    this.frames = []
    this.error = ''
    this.spaceDenied = false
    this.loading = false
    this.more = true
    if (this.showingItems()) this.load()
  }

  private changeTab(value: number): void {
    this.selectingPicks = false
    this.showHistory = false
    if (value === this.tab) {
      if (value === ALBUMS && (this.album.id || this.smart.kind)) this.openSmart(new SmartView())
      return
    }
    this.album = new PhotoAlbum()
    this.smart = new SmartView()
    if (value === ALBUMS) this.albumTeam = this.team
    this.tab = value
    this.reset()
  }

  private dismiss(): void {
    if (this.viewedKey && this.active >= 0) {
      if (this.nextResults) this.searchTarget = this.viewedKey
      else if (!this.single.length) this.galleryTarget = this.viewedKey
    }
    this.viewedKey = ''
    this.nextResults = undefined
    this.active = -1
    this.single = []
  }

  private async prepareDesktop(signedIn: boolean): Promise<void> {
    const book = this.book
    const library = this.library
    const id = this.session
    if (!book || !library || library.demo) return
    const active = (): boolean => id === this.session && this.connected && this.foreground
    if (await book.syncPublished() && active()) {
      await book.refresh(new CardSource(this.ctx.filesDir, this.ctx.cacheDir, library), active, signedIn)
    }
    if (id === this.session) this.recommendations = book.recommendations()
  }

  private incoming(): void {
    if (this.deleting || !this.connected || !this.openPick || this.decision) return
    this.policyMode = ''
    if (this.openPick === 'memories' || this.openPick === 'curate') {
      const curate = this.openPick === 'curate'
      this.openPick = ''
      this.settings = false
      this.dismiss()
      this.changeTab(2)
      this.selectingPicks = curate
      return
    }
    if (this.library?.demo && !this.openPick.startsWith('d')) {
      this.requestLeave()
      return
    }
    const key = this.openPick
    this.openPick = ''
    // A system refresh may have changed the displayed batch while we were away.
    this.recommendations = this.book?.recommendations() ?? []
    const selected = this.selected.concat(this.recommendations).find((p: Selection) => p.key === key)
    if (selected) this.openSelection(selected)
    else this.toast('卡片照片已更换，请返回桌面重试')
  }

  private async findSelection(library: Library, p: Selection): Promise<Frame | undefined> {
    if (!p.sharedAlbum) {
      const result = await library.page(p.team, false, 0, p.id)
      return result.frames.length === 1 ? result.frames[0] : undefined
    }
    // A cold launch has no invitation in memory. Resolve it again by album
    // ID, never through a guessed personal or team item with the same ID.
    const page = await library.albums(true, p.albumOffset ?? 0)
    const album = page.albums.find((a: PhotoAlbum) => a.id === p.sharedAlbum && a.received && !a.expired)
    if (!album) throw new AccessDeniedError('共享相册已变更或无权访问')
    const batch = await library.albumItems(album.id, p.itemOffset ?? 0, true)
    return batch.frames.find((f: Frame) => f.selectionKey() === p.key && f.stamp === p.stamp)
  }

  private async openSelection(p: Selection): Promise<void> {
    const library = this.library
    if (!library) return
    const id = this.session
    this.settings = false
    this.dismiss()
    this.changeTab(2)
    try {
      const frame = await this.findSelection(library, p)
      if (id !== this.session || this.tab !== 2) return
      if (!frame || frame.selectionKey() !== p.key || (!p.sample && frame.stamp !== p.stamp)) {
        this.book?.unavailable(p, false)
        this.recommendations = this.book?.recommendations() ?? []
        this.toast('原片已移动、更新或无权访问')
        return
      }
      this.single = [frame]
      this.active = 0
    } catch (e) {
      if (id === this.session) {
        if (!library.demo && isSessionExpired(e)) {
          this.promptReauth('selection', p)
        } else {
          if (e instanceof AccessDeniedError) {
            this.book?.unavailable(p, true)
            this.recommendations = this.book?.recommendations() ?? []
          }
          this.toast((e as Error).message)
        }
      }
    }
  }

  private async toggle(f: Frame): Promise<void> {
    if (!this.library || !this.book || this.choosing || this.library.demo !== (f.sample > 0)) {
      return
    }
    this.choosing = true
    const id = this.session
    try {
      await this.book.toggle(f, this.library)
      if (id !== this.session) return
      this.selected = this.book.items()
      if (!this.selectingPicks) this.toast(this.selected.some((p: Selection) => p.key === f.selectionKey()) ? '已加入精选' : '已移出精选')
    } catch (e) {
      if (this.session === id) {
        if (!this.library.demo && isSessionExpired(e)) {
          this.promptReauth('')
        } else {
          this.toast((e as Error).message || '更新精选失败')
        }
      }
    }
    finally { this.choosing = false }
  }

  private viewing(item: Frame): boolean {
    if (this.active < 0 || !this.connected || this.reauth || this.choosing) return false
    const frames = this.single.length ? this.single : this.frames
    const index = this.viewedKey ? frameIndex(frames, this.viewedKey, this.active) : this.active
    return !!frames[index] && samePhoto(item, frames[index])
  }

  private confirmDelete(item: Frame): void {
    const library = this.library
    if (this.deleting || !library?.api || !canDeletePhoto(item) || !this.viewing(item)) return
    const space = item.team ? '共享空间' : '个人空间'
    const impact = item.team ? '其他用户也会失去这张照片。' : '相关相册和分享中也将移除这张照片。'
    const live = item.kind === 'live' ? '动态照片中的视频也可能一并删除。' : ''
    const session = this.session
    this.getUIContext().showAlertDialog({
      title: '删除群晖' + space + '原片？',
      message: '「' + item.name + '」\n' + impact + live + '手机原件保留。群晖未开启回收站时可能无法恢复。',
      primaryButton: {
        value: '取消', defaultFocus: true, action: () => {},
        backgroundColor: $r('app.color.brand_accent'), fontColor: $r('app.color.brand_on_accent')
      },
      secondaryButton: {
        value: '删除原片', fontColor: $r('app.color.error_text'),
        action: () => { this.deleteConfirmed(item, library, session) }
      }
    })
  }

  private async deleteConfirmed(item: Frame, library: Library, session: number): Promise<void> {
    const current = (): boolean => session === this.session && library === this.library && this.viewing(item)
    if (this.deleting || !library.api || !current()) return
    this.deleting = true
    try {
      await library.api.deleteNasPhoto(item, current)
      if (session !== this.session || library !== this.library) return
      library.forgetPhoto(item)
      let cleaned = true
      try {
        this.book?.forgetPhoto(item)
        this.selected = this.book?.items() ?? []
        this.recommendations = this.book?.recommendations() ?? []
      } catch (_) { cleaned = false }
      this.removeFromView(item)
      this.toast(cleaned ? '已删除群晖原片，手机原件保留' : '群晖原片已删除，请检查桌面精选')
    } catch (e) {
      if (session !== this.session || library !== this.library) return
      library.invalidatePages()
      if (isSessionExpired(e)) {
        this.toast('会话已失效，请恢复登录后重新确认删除')
        this.promptReauth('deletePhotoRequest')
      } else {
        this.toast((e as Error).message || '未能确认删除结果，请刷新列表')
      }
    } finally {
      if (session === this.session) {
        this.deleting = false
        if (this.openPick) this.incoming()
      }
    }
  }

  private removeFromView(item: Frame): void {
    const fromSingle = this.single.length > 0
    const items = fromSingle ? this.single : this.frames
    const index = frameIndex(items, item.selectionKey(), this.active)
    const remaining = withoutPhoto(this.frames, item)
    if (remaining.length < this.frames.length) {
      // The next offset is in server rows. The removed row no longer counts.
      if (this.loading) {
        ++this.generation
        this.loading = false
      }
      this.cursor = Math.max(0, this.cursor - 1)
      this.frames = remaining
    }
    this.catalog = withoutPhoto(this.catalog, item)
    if (this.nextResults) {
      this.removedResult = item
      this.resultLoading = false
    }
    if (this.tab === 2) this.deskRetrySeq++
    if (fromSingle) this.single = withoutPhoto(this.single, item)
    const next = fromSingle ? this.single : this.frames
    if (!next.length || index < 0) {
      this.viewedKey = ''
      this.dismiss()
      return
    }
    this.active = Math.min(index, next.length - 1)
    this.viewedKey = next[this.active].selectionKey()
    // Recreate the two lazy controls together so neither reuses the removed
    // item's image, playback state or indices after the data shifts left.
    this.viewerRevision++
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
      SymbolGlyph(icon).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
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
        .fontColor([this.tab === value ? $r('app.color.icon_accent') : $r('app.color.icon_muted')])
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
            Text('帧藏相册').fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
              .maxLines(1).fontSize(16)
          }
        }.margin({ top: 12, bottom: 20 })
      }
      this.destinations()
      Blank()
      if (this.connected && this.rail() > 80 && this.heightVp > 495) {
        Text(this.library?.demo ? '离线演示' : this.transfer.automatic ? '自动备份已开启' : '已连接群晖')
          .fontSize(12).fontColor($r('app.color.text_muted')).padding(10)
      }
    }.padding({ top: 15, left: 8, right: 8, bottom: 14 }).width(this.rail()).height('100%').flexShrink(0)
      .backgroundColor($r('app.color.bg_page'))
  }

  private selectedTeam(): boolean {
    return this.tab === ALBUMS ? this.albumTeam : this.team
  }

  private selectSpace(index: number): void {
    if (!this.connected || this.library?.demo || this.tab === 3 || (index !== 0 && index !== 1)) return
    const team = index === 1
    if (team === this.selectedTeam()) return
    if (this.tab === ALBUMS) {
      // Only smart albums and their search use the space. Shared and owned
      // album lists are independent and must keep their scroll position.
      this.albumTeam = team
      return
    }
    this.team = team
    this.photoView = new PhotoView(this.photoView.mode)
    this.catalog = []
    this.reset()
  }

  private switchToPersonal(): void {
    if (this.tab === ALBUMS) {
      this.albumTeam = false
      if (this.smart.kind) {
        this.openSmart(new SmartView(this.smart.kind, false))
      }
      return
    }
    this.selectSpace(0)
  }

  @Builder
  spacePicker() {
    Select([{ value: '个人空间' }, { value: '共享空间' }])
      .selected(this.selectedTeam() ? 1 : 0)
      .value(this.selectedTeam() ? '共享空间' : '个人空间')
      .font({ size: this.headerWidth() < 360 ? 18 : 21, weight: FontWeight.Bold })
      .fontColor($r('app.color.text_primary')).space(4)
      .arrowModifier(new SymbolGlyphModifier().fontColor([$r('app.color.icon_accent')]))
      .height(44).padding({ left: 0, right: 4 }).backgroundColor(Color.Transparent)
      .menuBackgroundColor($r('app.color.bg_surface'))
      .optionBgColor($r('app.color.bg_surface')).optionFontColor($r('app.color.text_primary'))
      .selectedOptionBgColor($r('app.color.bg_chip')).selectedOptionFontColor($r('app.color.brand_text'))
      .accessibilityText((this.tab === ALBUMS ? '智能相册空间，' : '切换空间，') +
        (this.selectedTeam() ? '共享空间' : '个人空间'))
      .onSelect((index: number) => this.selectSpace(index))
  }

  // Evaluate inside Text so changing task state, history, folder or group
  // refreshes the title even when the surrounding row is reused.
  @Builder
  headerLabel(label: () => string) {
    Text(label()).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
      .minFontSize(16).maxFontSize(21).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).flexShrink(1)
  }

  @Builder
  headerContent() {
    Row() {
      if (this.tab === 3) {
        this.headerLabel(() => this.showHistory ? '备份记录' : backupTitle(this.transfer, this.library?.demo ?? false))
      } else if (this.tab === ALBUMS && (this.smart.kind || this.album.id)) {
        Row({ space: 5 }) {
          this.headerLabel(() => this.smart.title() || this.album.name)
          SymbolGlyph($r('sys.symbol.info_circle')).fontSize('16vp').fontColor([$r('app.color.icon_accent')])
        }.height(44).accessibilityGroup(true)
          .accessibilityText((this.smart.title() || this.album.name) + '，' +
            (this.smart.kind ? this.smart.subtitle() : this.album.subtitle()))
          .onClick(() => this.toast(this.smart.kind ? this.smart.subtitle() : this.album.subtitle()))
      } else if (this.folderMode() && this.photoView.folder) {
        this.headerLabel(() => this.photoView.folder?.name ?? '文件夹')
      } else if (this.library?.demo) {
        this.headerLabel(() => '离线演示')
      } else if (this.connected) {
        this.spacePicker()
      }
    }.height(44).layoutWeight(1).justifyContent(FlexAlign.Start)
  }

  @Builder
  topArea() {
    Row({ space: this.headerWidth() < 360 ? 3 : 7 }) {
      if (this.momentPicking) {
        Button('取消').height(38).fontSize(14).padding({ left: 12, right: 12 })
          .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
          .onClick(() => this.stopMomentPicking())
        Text(this.momentSelectionSummary()).fontSize(15).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
        if (this.momentPicked.length > 0) {
          Button('清空').height(38).fontSize(14).padding({ left: 12, right: 12 })
            .backgroundColor($r('app.color.bg_surface')).fontColor($r('app.color.text_secondary'))
            .onClick(() => { this.momentPicked = []; this.syncMomentKeys() })
        }
      } else {
        if (this.tab === 0 && this.photoView.parent) {
          this.action($r('sys.symbol.arrow_left'), this.folderMode() ? '返回上级文件夹' : '返回上一级时间视图',
            () => this.backPhotos())
        } else if (this.tab === 3 && this.showHistory) {
          this.action($r('sys.symbol.arrow_left'), '返回手机备份', () => { this.showHistory = false })
        } else if (this.tab === ALBUMS && (this.album.id || this.smart.kind)) {
          this.action($r('sys.symbol.arrow_left'), this.smart.group ? '返回分组列表' : '返回相册列表', () => this.backAlbum())
        }
        this.headerContent()
        if (this.tab !== 3 && this.headerWidth() >= 480 &&
          (this.transfer.phase === 'running' || this.transfer.phase === 'failed' || this.transfer.phase === 'paused')) {
          Button(this.transfer.phase === 'running' ? '备份中' : this.transfer.phase === 'paused' ? '已暂停' : '备份需重试')
            .backgroundColor($r('app.color.warn_bg')).fontColor($r('app.color.warn_text')).fontSize(13)
            .onClick(() => this.changeTab(3))
        }
        if (this.canMomentPick()) {
          this.action($r('sys.symbol.checkmark_circle'), '选择并发布到 Moment', () => this.startMomentPicking())
        }
        if (this.tab < 2 || this.tab === ALBUMS) {
          this.action($r('sys.symbol.magnifyingglass'), '搜索', () => { this.search = true })
        }
        if ((this.tab < 2 || this.tab === ALBUMS) && !this.library?.demo) {
          this.action($r('sys.symbol.arrow_clockwise'), '刷新', () => {
            this.library?.invalidatePages()
            if (this.tab === ALBUMS && this.smart.kind && !this.smart.items()) this.smartRevision++
            else if (this.tab === ALBUMS && !this.showingItems()) this.albumRevision++
            else this.reset()
          })
        }
        this.action($r('sys.symbol.gearshape'), '连接设置', () => { this.settings = true })
      }
    }.width('100%').padding({ left: this.headerWidth() < 360 ? 12 : 16, right: this.headerWidth() < 360 ? 10 : 14,
      top: this.headerHeight() < 480 ? 3 : 8, bottom: 5 })
  }

  @Builder
  momentPickBar() {
    Row({ space: 10 }) {
      Column({ space: 2 }) {
        Text(this.momentSelectionSummary()).fontSize(14).fontWeight(FontWeight.Medium)
          .fontColor($r('app.color.text_primary')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
        Text(this.momentConfig ? '发布到 ' + this.momentConfig.nickname + ' 的 Moment' : '首次发布前需配置 Moment 地址和 AppKey')
          .fontSize(12).fontColor($r('app.color.text_muted')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
      }.layoutWeight(1).alignItems(HorizontalAlign.Start)
      Button('发布到 Moment').height(42).fontSize(14).fontWeight(FontWeight.Medium).padding({ left: 16, right: 16 })
        .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
        .enabled(this.momentPicked.length > 0)
        .onClick(() => this.openMomentCompose(this.momentPicked))
    }
    .width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })
    .backgroundColor($r('app.color.bg_surface'))
    .border({ width: { top: 1 }, color: $r('app.color.divider') })
  }

  @Builder
  bottomBar() {
    Divider().color($r('app.color.divider')).strokeWidth(1)
    Row() { this.destinations() }.width('100%').height(60).backgroundColor($r('app.color.bg_page'))
  }

  private coverHeight(): number {
    return this.headerHeight() - (this.headerHeight() < 480 ? 140 : 170)
  }

  // When the device is resting on its hinge, keep filters and navigation on
  // the first panel. The list on the second panel can scroll independently.
  @Builder
  foldHeader() {
    Column() {
      Scroll() {
        Column() {
          this.topArea()
          if (this.coverHeight() >= 92) {
            if (this.showingItems() && this.frames.length) {
              ForEach([this.frames[0]], (f: Frame) => {
                Column() {
                  MemoryCover({ library: this.library, frame: f })
                }.width('100%').height(this.coverHeight()).borderRadius(18).clip(true)
                  .accessibilityText('打开首项 ' + f.name).onClick(() => this.openTimeline(0))
              }, (f: Frame) => f.key() + ':' + f.cache)
            } else {
              BrandBanner({ tall: this.coverHeight() > this.headerWidth(), compact: this.headerWidth() < 360 })
                .width('100%').height(this.coverHeight()).borderRadius(18).clip(true)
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
        }
        Column() {
          if (this.connected && this.tab === ALBUMS) {
            Albums({ library: this.library, team: this.albumTeam, revision: this.albumRevision, shared: $received,
              visible: !this.album.id && !this.smart.kind,
              smart: (view: SmartView) => this.openSmart(view),
              open: (album: PhotoAlbum) => { this.album = album; this.reset() },
              expired: () => this.promptReauth('albums') })
            if (this.smart.kind && this.smart.kind !== 'recent') {
              ForEach([this.smart.kind + '-' + this.smart.team], (scope: string) => {
                SmartGroups({ library: this.library, view: new SmartView(this.smart.kind, this.smart.team),
                  revision: this.smartRevision, visible: !this.smart.group,
                  select: (group: SmartGroup) => this.openSmart(new SmartView(this.smart.kind, this.smart.team, group)),
                  expired: () => this.promptReauth('smart'),
                  onSwitchPersonal: () => this.switchToPersonal() })
              }, (scope: string) => scope)
            }
          }
          if (!this.connected) {
            LoadingProgress().width(32).height(32).color($r('app.color.icon_accent'))
          } else if (this.tab === 3) {
            BackupPane({ queue: this.queue, showHistory: $showHistory, albumsEnabled: this.supportsAlbums, state: this.transfer,
              targetHost: this.host, targetUser: this.account, demo: this.library?.demo ?? false })
          } else if (this.tab === 2) {
            Desk({
              library: this.library!,
              frames: this.catalog,
              team: this.team,
              retrySeq: this.deskRetrySeq,
              paused: this.active >= 0 || this.settings || this.reauth || this.choosing || this.search || !!this.decision,
              isolated: this.book?.isolated ?? false,
              picks: this.selected,
              selecting: $selectingPicks,
              recommendations: this.recommendations,
              reread: () => { this.recommendations = this.book?.recommendations() ?? [] },
              pathFor: (p: Selection) => this.book?.pathFor(p) ?? '',
              open: (p: Selection) => this.openSelection(p),
              remove: (p: Selection) => this.remove(p),
              openFrame: (f: Frame) => { this.single = [f]; this.active = 0 },
              onToggle: (f: Frame) => this.toggle(f),
              onSessionExpired: () => this.promptReauth('desk'),
              onSwitchPersonal: () => this.switchToPersonal()
            })
          } else if (this.tab === 0 && this.photoView.mode === 'year') {
            ForEach([this.generation], (n: number) => {
              Years({ library: this.library, team: this.team,
                select: (stamp: number) => this.openPhotos(this.photoView.zoom(stamp)),
                expired: () => this.promptReauth('years'),
                onSwitchPersonal: () => this.switchToPersonal() })
            }, (n: number) => 'years-' + n)
          } else if (this.showingItems()) {
            ForEach([this.generation], (n: number) => {
              Timeline({ library: this.library!, frames: this.frames, clips: this.tab === 1,
                returnKey: this.galleryTarget,
                monthly: this.tab === 0 && this.photoView.mode === 'month',
                folders: this.folders,
                picking: this.momentPicking,
                pickedKeys: this.momentPickedKeys,
                canPick: !this.library?.demo,
                onTogglePick: (frame: Frame) => this.toggleMomentPick(frame),
                onStartPick: (frame: Frame) => this.startMomentPicking(frame),
                onFolder: (dir: PhotoFolder) => this.openPhotos(this.photoView.enter(dir)),
                recent: this.smart.kind === 'recent', more: this.more, loading: this.loading,
                error: this.error, spaceDenied: this.spaceDenied,
                onSwitchPersonal: () => this.switchToPersonal(), empty:
                  this.folderMode() ? '此文件夹为空' :
                  this.smart.kind === 'recent' ? '近 30 天没有新添加的照片或视频' :
                  this.tab === ALBUMS ? '这个相册还没有照片或视频' : this.tab === 1 ? '这个空间还没有视频' : '这个空间还没有照片或视频',
                onOpen: (i: number) => this.openCell(i), onMore: () => this.load() })
            }, (n: number) => String(n))
          }
        }.layoutWeight(1).width('100%').justifyContent(this.connected ? FlexAlign.Start : FlexAlign.Center)
        if (this.momentPicking) {
          this.momentPickBar()
        } else {
          if (this.tab === 0) {
            PhotoModes({ mode: this.photoView.mode, select: (mode: PhotoMode) => this.changeMode(mode) })
          }
          if (!this.folded() && !this.rail()) { this.bottomBar() }
        }
      }.flexGrow(1).flexBasis(0).width(this.hinge.top ? '100%' : undefined)
        .height(this.hinge.top ? undefined : '100%')
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).enabled(this.connected)
  }

  @Builder
  connectionIssue() {
    Column({ space: 16 }) {
      Text('暂时无法打开相册').fontSize(21).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
      Text(this.restoreIssue).fontSize(15).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
      Button('重试').backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
        .onClick(() => this.restore())
      Button('更改连接').backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
        .onClick(() => { this.restoreIssue = ''; this.loginError = ''; this.restoring = false })
    }.padding(24).width('100%').constraintSize({ maxWidth: 450 }).justifyContent(FlexAlign.Center)
  }

  @Builder
  accountPane() {
    Column({ space: 15 }) {
      Row({ space: 6 }) {
        Image($r('app.media.cat_camera')).width(86).height(72).objectFit(ImageFit.Contain).accessibilityLevel('no')
        Column({ space: 5 }) {
          Text(this.library?.demo ? '离线演示' : this.account).fontSize(18).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis })
          Text(this.library?.demo ? '未连接群晖' : this.host).fontSize(13).fontColor($r('app.color.text_secondary'))
            .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis })
        }.alignItems(HorizontalAlign.Start).layoutWeight(1)
      }.padding({ left: 8, right: 15, top: 11, bottom: 11 }).width('100%').borderRadius(20)
        .linearGradient({ angle: 105, colors: [[$r('app.color.banner_end'), 0], [$r('app.color.banner_start'), 0.66]] })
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
      if (!this.library?.demo) {
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            SymbolGlyph($r('sys.symbol.paperplane')).fontSize('18vp').fontColor([$r('app.color.icon_accent')])
            Text('连接 Moment').fontSize(16).fontWeight(FontWeight.Bold)
              .fontColor($r('app.color.text_primary')).layoutWeight(1)
            Text(this.momentConfig ? '已连接' : '未配置').fontSize(12)
              .fontColor(this.momentConfig ? $r('app.color.brand_text') : $r('app.color.text_muted'))
          }.width('100%')
          Text(this.momentConfig ?
            this.momentConfig.nickname + ' · ' + this.momentConfig.origin :
            '配置你自己的 Moment HTTPS 地址和 AppKey，即可多选照片或视频直接发布到时光链。')
            .fontSize(13).lineHeight(20).fontColor($r('app.color.text_secondary')).width('100%')
          Button(this.momentConfig ? '管理 Moment 配置' : '配置 Moment')
            .fontSize(14).height(42).width('100%')
            .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
            .onClick(() => this.openMomentConfig())
        }.width('100%').padding(14).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
      }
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
      if (!this.library?.demo) {
        Button('清除浏览缓存').fontSize(15).height(46).width('100%')
          .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
          .onClick(() => {
            this.library?.clearPreviews()
            this.toast('已清除浏览缓存和最近搜索')
          })
      }
      this.note('浏览与备份', '备份只写入个人空间。你在大图页确认删除时会删除群晖原片，手机原件保留。浏览缓存最多 120 MiB，同一账号可复用缩略图，退出登录时清除。登录凭据保存在本机系统凭据库。下次打开优先复用会话，退出登录后清除。')
      if (!this.library?.demo) {
        this.note('Moment 发布', '连接 Moment 为可选功能，仅在配置了你的 Moment HTTPS 地址和 AppKey 后直连该服务器。AppKey 保存在本机系统安全凭据库，不跨设备同步；可在此独立清除，退出登录时也会一并清除。')
      }
      if (!this.library?.demo) {
        this.note('本机备份记录', '按当前连接保留已校验的文件版本、名称、大小、动态状态、时间和目标路径，另存最近一批手选清单供重试。不会保存图库临时授权。')
      }
      this.note('桌面卡片', '「精选」最多手选 24 张。「精彩时刻」会从个人空间、共享空间和「共享给我」自动选片，最多缓存 45 张缩略图，共 22.5 MiB。桌面照片可能被旁人看到。人物取景只在本机处理当前组预览，不识别身份。退出登录或切换账号时清除缓存并通知桌面刷新。')
      this.note(this.library?.demo ? '退出演示' : '撤回同意与退出登录', this.library?.demo ?
        '退出后可连接群晖。演示不会上传文件。' : '确认退出即撤回本次联网同意，并清除本机已保存的登录凭据、备份记录和进度、视频标记和精选。下次登录可重新选择。正在发送的文件可能已写入群晖。')
      Button(this.library?.demo ? '退出演示，连接群晖' : '退出登录并清除本机记录')
        .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text')).width('100%').height(50).fontSize(15)
        .onClick(() => this.requestLeave())
      Text('帧藏相册  0.3.1').fontSize(12).fontColor($r('app.color.text_muted'))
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
      if (!this.privacyReady) {
        PrivacyGate({ hinge: this.hinge, onOpen: () => { this.policyMode = 'gate' },
          onAccept: () => this.acceptPrivacy(), onDecline: () => this.declinePrivacy() })
        if (this.policyMode === 'gate') {
          PrivacySheet({ hinge: this.hinge, onAnswer: () => { this.policyMode = '' } })
        }
      } else if (this.decision) {
        ConfirmConnection({ step: this.decision, fromIp: this.previous?.ip ?? '', toIp: this.ip.trim(),
          answer: (choice: string) => this.answer(choice) })
      } else if (!this.connected && this.restoreIssue) {
        this.connectionIssue()
      } else if (!this.connected && !this.restoring) {
        Connect({ policyMode: $policyMode, hinge: this.hinge, host: $host, ip: $ip, account: $account, error: this.loginError, busy: this.signing,
          layout: loginLayout(this.widthVp, this.heightVp, this.hinge), remembered: this.remembered,
          fromCard: !!this.openPick, onSignIn: (pass: string, code: string, demo: boolean) => this.connect(pass, code, demo) })
      } else {
        this.gallery()
        if (this.connected && this.search) {
          Stack({ alignContent: Alignment.TopStart }) {
            Column() {
              Column() {
                PhotoSearch({ library: this.library, team: this.selectedTeam(),
                  album: this.album, smart: this.smart, folder: this.folderMode() ? this.folderId : -1,
                  albums: this.tab === ALBUMS, received: this.received, videos: this.tab === 1,
                  revision: this.searchRevision, expired: () => this.promptReauth('search'),
                  onSwitchPersonal: () => { this.stopMomentPicking(); this.search = false; this.switchToPersonal() },
                  back: () => { this.stopMomentPicking(); this.search = false },
                  returnKey: this.searchTarget, removed: this.removedResult,
                  picking: this.momentPicking, pickedKeys: this.momentPickedKeys,
                  onTogglePick: (frame: Frame) => this.toggleMomentPick(frame),
                  onStartPick: (frame?: Frame) => this.startMomentPicking(frame),
                  onCancelPick: () => this.stopMomentPicking(),
                  open: (frames: Frame[], index: number, more: boolean, next: () => void) => {
                    this.searchTarget = ''
                    this.single = frames
                    this.resultMore = more
                    this.resultLoading = false
                    this.nextResults = next
                    this.active = index
                  },
                  results: (frames: Frame[], more: boolean) => {
                    if (this.nextResults) {
                      this.single = frames
                      this.resultMore = more
                      this.resultLoading = false
                    }
                  },
                  select: (hit: NameHit) => {
                    this.stopMomentPicking()
                    if (this.tab !== ALBUMS) this.albumTeam = this.team
                    this.tab = ALBUMS
                    if (hit.album) {
                      this.received = hit.album.received
                      this.album = hit.album
                      this.smart = new SmartView()
                      this.reset()
                    } else if (hit.view) {
                      this.openSmart(hit.view)
                    }
                  } })
              }.layoutWeight(1).width('100%')
              if (this.momentPicking) {
                this.momentPickBar()
              }
            }.width(this.hinge.left || '100%').height(this.hinge.top || '100%')
          }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).onClick(() => {})
        }
        if (this.settings) { this.options() }
        if (this.policyMode === 'view') {
          PrivacySheet({ hinge: this.hinge, onAnswer: () => { this.policyMode = '' } })
        }
        if (this.active >= 0) {
          ForEach([this.viewerRevision], (revision: number) => {
            Viewer({ library: this.library!, frames: this.single.length ? this.single : this.frames,
              initial: this.active, picks: this.selected, deleting: this.deleting,
              allowMoment: !this.library?.demo,
              onDelete: (item: Frame) => this.confirmDelete(item),
              onPublishMoment: (item: Frame) => this.openMomentCompose([item]),
              canLoad: this.search ? this.resultMore : !this.single.length && this.showingItems() && this.more,
              loading: this.search ? this.resultLoading : this.loading,
              onViewed: (key: string) => { this.viewedKey = key },
              hinge: this.hinge, screenHeight: this.heightVp, screenWidth: this.widthVp,
              continuous: this.tab === 1, onClose: () => this.dismiss(),
              onNextPage: () => {
                if (this.nextResults) {
                  this.resultLoading = true
                  this.nextResults()
                } else if (!this.single.length && !this.search) this.load()
              },
              onToggle: (f: Frame) => this.toggle(f) })
          }, (revision: number) => String(revision))
        }
        if (this.momentComposeOpen && this.library) {
          MomentComposeSheet({
            library: this.library,
            config: this.momentConfig,
            configRevision: this.momentConfigRev,
            backSeq: this.momentComposeBackSeq,
            initialFrames: this.momentComposeItems,
            contextFrames: this.single.length ? this.single : this.frames,
            hinge: this.hinge,
            screenWidth: this.widthVp,
            onClose: () => {
              this.momentComposeOpen = false
              this.momentComposeItems = []
            },
            onPublished: (chainName: string) => {
              this.momentComposeOpen = false
              this.momentComposeItems = []
              this.stopMomentPicking()
              this.momentConfig = readMomentConfig(this.ctx)
              this.toast('已发布到「' + chainName + '」')
            },
            onNeedConfig: (reason: string) => this.openMomentConfig(reason),
            onSessionExpired: () => this.promptReauth('')
          })
        }
        if (this.momentConfigOpen) {
          MomentConfigSheet({
            config: this.momentConfig,
            hinge: this.hinge,
            promptReason: this.momentConfigPrompt,
            onClose: () => this.closeMomentConfig(),
            onSaved: (saved: MomentConfig) => {
              this.momentConfig = saved
              this.momentConfigRev++
              const proceed = this.momentPendingCompose && this.momentComposeItems.length > 0
              this.momentConfigOpen = false
              this.momentConfigPrompt = ''
              this.momentPendingCompose = false
              if (proceed) this.momentComposeOpen = true
            },
            onCleared: () => {
              this.momentConfig = undefined
              this.momentConfigRev++
              this.momentConfigOpen = false
              this.momentConfigPrompt = ''
              this.momentPendingCompose = false
              this.momentComposeOpen = false
              this.momentComposeItems = []
            }
          })
        }
        if (this.reauth) {
          ReauthSheet({
            host: this.host,
            account: this.account,
            busy: this.reauthBusy,
            error: this.reauthError,
            remembered: this.remembered,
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
