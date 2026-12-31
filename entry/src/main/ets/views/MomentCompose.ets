import { common } from '@kit.AbilityKit'
import { LengthMetrics } from '@kit.ArkUI'
import { Hinge, sizeLabel } from '../core/Discovery'
import { companion, duration, Frame, isSessionExpired } from '../core/Library'
import { Library } from '../core/Media'
import { MomentApi } from '../core/MomentApi'
import {
  cleanMomentStage,
  collectSynologyHints,
  discardPreparedMedia,
  momentStageDir,
  prepareLiveVideoForMoment,
  preparePhotoForMoment,
  prepareVideoForMoment
} from '../core/MomentMedia'
import {
  asMomentLocal,
  MOMENT_MAX_CONTENT,
  MOMENT_MAX_PERSONS,
  MOMENT_MAX_TAGS,
  MomentChain,
  MomentChainDetail,
  MomentConfig,
  MomentCoords,
  MomentDraft,
  momentErrorText,
  MomentManifest,
  MomentMember,
  MomentPayload,
  MomentPerson,
  MomentRequestError,
  MomentTag,
  moveMomentItem,
  selectionMediaKind,
  validCoords,
  writableChains
} from '../core/MomentModel'
import { readMomentAppKey, rememberMomentChain } from '../core/MomentStore'
import {
  checkVideoLimits,
  MomentPosterCache,
  PreparedMedia,
  runMomentUploadQueue,
  UploadProgress
} from '../core/MomentTransfer'
import { Thumb } from './Feed'
import { MomentChip, MomentTemplateForm } from './MomentFields'
import { MomentNewChainSheet } from './MomentNewChain'

@Component
export struct MomentComposeSheet {
  library?: Library
  @Prop config: MomentConfig | undefined = undefined
  @Prop @Watch('onConfigUpdated') configRevision: number = 0
  @Prop @Watch('onExternalBack') backSeq: number = 0
  @Prop initialFrames: Frame[] = []
  @Prop contextFrames: Frame[] = []
  @Prop hinge: Hinge = new Hinge()
  @Prop screenWidth: number = 360
  onClose: () => void = () => {}
  onPublished: (chainName: string) => void = () => {}
  onNeedConfig: (reason: string) => void = () => {}
  onSessionExpired: () => void = () => {}

  @State private items: Frame[] = []
  @State private liveAsVideo: boolean = false
  @State private content: string = ''
  @State private wall: number = 0
  @State private placeName: string = ''
  @State private hasCoords: boolean = false
  @State private coordsLabel: string = ''
  @State private autoCoords: MomentCoords | undefined = undefined
  @State private chains: MomentChain[] = []
  @State private chainId: string = ''
  @State private manifest: MomentManifest = {}
  @State private kind: string = 'standard'
  @State private payload: MomentPayload = {}
  @State private tags: MomentTag[] = []
  @State private selectedTagIds: string[] = []
  @State private newTagName: string = ''
  @State private persons: MomentPerson[] = []
  @State private members: MomentMember[] = []
  @State private selectedPeople: MomentPerson[] = []
  @State private personQuery: string = ''
  @State private hintPeople: string[] = []
  @State private hintTags: string[] = []
  @State private openSection: string = ''
  @State private loading: boolean = true
  @State private loadError: string = ''
  @State private optionError: boolean = false
  @State private creatingChain: boolean = false
  @State private publishing: boolean = false
  @State private phaseText: string = ''
  @State private phasePercent: number = -1
  @State private submitError: string = ''
  @State private authExpired: boolean = false
  @State private geocoding: boolean = false
  @State private addingTag: boolean = false
  @State private addingPerson: boolean = false

  private draft: MomentDraft = new MomentDraft()
  private api?: MomentApi
  private posterCache: MomentPosterCache = new MomentPosterCache()
  private alive: boolean = false
  private publishGen: number = 0
  private optionsGen: number = 0
  private cancelDownload?: () => void
  private ctx: common.UIAbilityContext = this.getUIContext().getHostContext() as common.UIAbilityContext

  aboutToAppear(): void {
    this.alive = true
    this.items = this.initialFrames.slice()
    this.draft.initFromFrame(this.items[0])
    this.syncDraftView()
    this.bootstrap()
  }

  aboutToDisappear(): void {
    this.alive = false
    ++this.publishGen
    ++this.optionsGen
    this.cancelDownload?.()
    this.cancelDownload = undefined
    cleanMomentStage(this.ctx)
  }

  onExternalBack(): void {
    if (this.backSeq > 0) this.requestClose()
  }

  onConfigUpdated(): void {
    if (!this.alive || this.configRevision <= 0 || !this.config) return
    this.refreshCredential()
  }

  private async refreshCredential(): Promise<void> {
    if (!this.config) return
    try {
      const token = await readMomentAppKey()
      if (!this.alive || !token) return
      this.api = new MomentApi(this.config.origin, token)
      this.authExpired = false
      this.submitError = ''
      if (this.loadError || this.chains.length === 0) {
        this.bootstrap()
      }
    } catch (_) {}
  }

  private toast(msg: string): void {
    try { this.getUIContext().getPromptAction().showToast({ message: msg, duration: 2200 }) } catch (_) {}
  }

  private syncDraftView(): void {
    this.content = this.draft.content
    this.wall = this.draft.wall
    this.placeName = this.draft.placeName
    this.hasCoords = validCoords(this.draft.coords)
    this.autoCoords = this.draft.coords ? { lat: this.draft.coords.lat, lng: this.draft.coords.lng } : undefined
    this.coordsLabel = this.draft.coords ?
      this.draft.coords.lat.toFixed(4) + ', ' + this.draft.coords.lng.toFixed(4) : ''
    this.chainId = this.draft.chainId
    this.kind = this.draft.chain.kind
    this.payload = this.draft.chain.payload
    this.selectedTagIds = this.draft.chain.tagIds.slice()
    this.selectedPeople = this.draft.chain.people.slice()
  }

  private async bootstrap(): Promise<void> {
    this.loading = true
    this.loadError = ''
    this.authExpired = false
    if (!this.config) {
      this.loading = false
      this.onNeedConfig('请先配置 Moment 地址和 AppKey，配置完成后会自动回到这里继续发布。')
      return
    }
    try {
      const token = await readMomentAppKey()
      if (!this.alive) return
      if (!token) {
        this.loading = false
        this.onNeedConfig('未找到已保存的 Moment AppKey，请重新配置。')
        return
      }
      this.api = new MomentApi(this.config.origin, token)
      const allChains = await this.api.chains()
      if (!this.alive) return
      this.chains = writableChains(allChains)
      if (this.chains.length > 0) {
        const preferred = this.config.lastChainId && this.chains.some((c: MomentChain) => c.id === this.config?.lastChainId) ?
          this.config.lastChainId : this.chains[0].id
        this.draft.switchChain(preferred)
        this.syncDraftView()
        this.loadChainOptions(preferred)
      }
      this.loading = false
      this.loadNasHints()
    } catch (e) {
      if (!this.alive) return
      const err = e as Error
      this.loading = false
      if (err instanceof MomentRequestError && err.status === 401) {
        this.authExpired = true
      }
      this.loadError = momentErrorText(err)
    }
  }

  private async loadNasHints(): Promise<void> {
    if (!this.library || this.items.length === 0) return
    try {
      const hints = await collectSynologyHints(this.library, this.items)
      if (!this.alive) return
      this.hintPeople = hints.people
      this.hintTags = hints.tags
      const changed = this.draft.applyAutoPlace(hints.coords, hints.placeName)
      if (changed) this.syncDraftView()
      if (this.draft.coords && !this.draft.placeName.trim() && !this.draft.placeTouched && !this.draft.placeDismissed) {
        this.lookupPlaceName(false)
      }
    } catch (e) {
      if (this.alive && isSessionExpired(e)) this.onSessionExpired()
    }
  }

  private async lookupPlaceName(explicit: boolean): Promise<void> {
    if (!this.api || !this.draft.coords || this.geocoding) return
    this.geocoding = true
    try {
      const name = await this.api.reverseGeocode(this.draft.coords)
      if (!this.alive) return
      if (name) {
        if (explicit || (!this.draft.placeTouched && !this.draft.placeName.trim())) {
          this.draft.placeName = name
          if (explicit) this.draft.placeTouched = true
          this.syncDraftView()
        }
      } else if (explicit) {
        this.toast('未解析到具体地名，可手动输入')
      }
    } catch (e) {
      if (explicit && this.alive) this.toast(momentErrorText(e as Error))
    } finally {
      if (this.alive) this.geocoding = false
    }
  }

  private loadChainOptions(id: string): void {
    const api = this.api
    if (!api || !id) return
    const gen = ++this.optionsGen
    const stillHere = (): boolean => this.alive && this.chainId === id && this.optionsGen === gen
    this.optionError = false
    this.manifest = {}
    this.tags = []
    this.persons = []
    this.members = []
    api.chainDetail(id).then((detail: MomentChainDetail) => {
      if (stillHere()) this.manifest = detail.templateManifest ?? {}
    }).catch(() => { if (stillHere()) this.optionError = true })
    api.tags(id).then((list: MomentTag[]) => {
      if (stillHere()) this.tags = list
    }).catch(() => { if (stillHere()) this.optionError = true })
    api.persons(id).then((list: MomentPerson[]) => {
      if (stillHere()) this.persons = list
    }).catch(() => { if (stillHere()) this.optionError = true })
    api.members(id).then((list: MomentMember[]) => {
      if (stillHere()) this.members = list
    }).catch(() => { if (stillHere()) this.optionError = true })
  }

  private selectChain(id: string): void {
    this.openSection = ''
    if (!id || id === this.chainId || this.publishing) return
    this.draft.switchChain(id)
    this.posterCache.clear()
    this.syncDraftView()
    this.loadChainOptions(id)
  }

  private canSwitchLive(): boolean {
    if (this.items.length !== 1) return false
    const item = this.items[0]
    if (item.video()) return false
    return item.kind === 'live' || !!companion(item, this.contextFrames) || /\.jpe?g$/i.test(item.name)
  }

  private removeItem(index: number): void {
    if (this.publishing || index < 0 || index >= this.items.length) return
    const next = this.items.slice()
    next.splice(index, 1)
    this.items = next
    if (this.items.length !== 1) this.liveAsVideo = false
    this.posterCache.clear()
    this.submitError = ''
  }

  private moveItem(from: number, to: number): void {
    if (this.publishing) return
    this.items = moveMomentItem(this.items, from, to)
  }

  private pickDate(): void {
    if (this.publishing) return
    this.getUIContext().showDatePickerDialog({
      selected: asMomentLocal(this.wall),
      start: new Date(1900, 0, 1),
      end: new Date(2100, 11, 31),
      onDateAccept: (d: Date) => {
        const old = new Date(this.wall)
        this.draft.setWall(old.setUTCFullYear(d.getFullYear(), d.getMonth(), d.getDate()), true)
        this.syncDraftView()
      }
    })
  }

  private pickTime(): void {
    if (this.publishing) return
    this.getUIContext().showTimePickerDialog({
      selected: asMomentLocal(this.wall),
      useMilitaryTime: true,
      onAccept: (time: TimePickerResult) => {
        const old = new Date(this.wall)
        this.draft.setWall(old.setUTCHours(time.hour ?? 0, time.minute ?? 0, 0, 0), true)
        this.syncDraftView()
      }
    })
  }

  private toggleTag(id: string): void {
    const list = this.draft.chain.tagIds
    if (!list.includes(id) && list.length >= MOMENT_MAX_TAGS) {
      this.toast('每条时刻最多选 ' + MOMENT_MAX_TAGS + ' 个标签')
      return
    }
    this.draft.chain.tagIds = list.includes(id) ? list.filter((x: string) => x !== id) : list.concat([id])
    this.syncDraftView()
  }

  private async addTag(rawName: string): Promise<void> {
    const name = rawName.trim()
    if (!name || !this.api || !this.chainId || this.addingTag) return
    const existing = this.tags.find((t: MomentTag) => t.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      if (!this.selectedTagIds.includes(existing.id)) this.toggleTag(existing.id)
      this.newTagName = ''
      return
    }
    if (this.selectedTagIds.length >= MOMENT_MAX_TAGS) {
      this.toast('每条时刻最多选 ' + MOMENT_MAX_TAGS + ' 个标签')
      return
    }
    this.addingTag = true
    try {
      const created = await this.api.createTag(this.chainId, name)
      if (!this.alive) return
      if (!this.tags.some((t: MomentTag) => t.id === created.id)) {
        this.tags = this.tags.concat([created])
      }
      if (!this.draft.chain.tagIds.includes(created.id)) {
        this.draft.chain.tagIds = this.draft.chain.tagIds.concat([created.id])
      }
      this.newTagName = ''
      this.syncDraftView()
    } catch (e) {
      if (this.alive) this.toast(momentErrorText(e as Error))
    } finally {
      if (this.alive) this.addingTag = false
    }
  }

  private isPersonSelected(id: string): boolean {
    return this.selectedPeople.some((p: MomentPerson) => p.id === id)
  }

  private togglePerson(person: MomentPerson): void {
    const list = this.draft.chain.people
    const has = list.some((p: MomentPerson) => p.id === person.id)
    if (!has && list.length >= MOMENT_MAX_PERSONS) {
      this.toast('每条时刻最多关联 ' + MOMENT_MAX_PERSONS + ' 位人物')
      return
    }
    this.draft.chain.people = has ? list.filter((p: MomentPerson) => p.id !== person.id) : list.concat([person])
    this.syncDraftView()
  }

  private async addPerson(rawName: string, userId?: string): Promise<void> {
    const name = rawName.trim()
    if (!name || !this.api || !this.chainId || this.addingPerson) return
    const all = this.persons.concat(this.selectedPeople)
    const match = all.find((p: MomentPerson) => userId ? p.userId === userId : p.name.toLowerCase() === name.toLowerCase())
    if (match) {
      this.togglePerson(match)
      this.personQuery = ''
      return
    }
    if (this.selectedPeople.length >= MOMENT_MAX_PERSONS) {
      this.toast('每条时刻最多关联 ' + MOMENT_MAX_PERSONS + ' 位人物')
      return
    }
    this.addingPerson = true
    try {
      const created = await this.api.createPerson(this.chainId, name, userId)
      if (!this.alive) return
      if (!this.persons.some((p: MomentPerson) => p.id === created.id)) {
        this.persons = this.persons.concat([created])
      }
      this.togglePerson(created)
      this.personQuery = ''
    } catch (e) {
      if (this.alive) this.toast(momentErrorText(e as Error))
    } finally {
      if (this.alive) this.addingPerson = false
    }
  }

  private cancelPublish(): void {
    if (!this.publishing) return
    ++this.publishGen
    this.cancelDownload?.()
    this.cancelDownload = undefined
    this.publishing = false
    this.phaseText = ''
    this.phasePercent = -1
    this.toast('已取消发布')
  }

  private requestClose(): void {
    if (this.creatingChain) {
      this.creatingChain = false
      return
    }
    if (this.publishing) {
      this.getUIContext().showAlertDialog({
        title: '取消当前发布？',
        message: '正在准备或上传媒体到 Moment。取消后已填写的内容会丢弃。',
        primaryButton: {
          value: '继续发布',
          defaultFocus: true,
          action: () => {},
          backgroundColor: $r('app.color.brand_accent'),
          fontColor: $r('app.color.brand_on_accent')
        },
        secondaryButton: {
          value: '取消并退出',
          fontColor: $r('app.color.error_text'),
          action: () => {
            this.cancelPublish()
            this.onClose()
          }
        }
      })
      return
    }
    if (this.content.trim() || this.selectedTagIds.length || this.selectedPeople.length ||
      Object.keys(this.payload).length > 0) {
      this.getUIContext().showAlertDialog({
        title: '放弃本次编辑？',
        message: '尚未发布到 Moment，返回后将清空已输入的文字和选项。',
        primaryButton: {
          value: '继续编辑',
          defaultFocus: true,
          action: () => {},
          backgroundColor: $r('app.color.brand_accent'),
          fontColor: $r('app.color.brand_on_accent')
        },
        secondaryButton: {
          value: '放弃',
          fontColor: $r('app.color.error_text'),
          action: () => this.onClose()
        }
      })
      return
    }
    this.onClose()
  }

  private async publish(): Promise<void> {
    if (this.publishing || this.loading || !this.api || !this.library) return
    this.submitError = ''
    this.authExpired = false
    const mediaKind = selectionMediaKind(this.items, this.liveAsVideo)
    if (mediaKind === 'video' && this.items.length === 1 && this.items[0].video()) {
      const limitErr = checkVideoLimits(this.items[0])
      if (limitErr) {
        this.submitError = limitErr
        return
      }
    }
    // Dry-run form validation before downloading media from NAS.
    try {
      const dummyIds: string[] = this.items.map((_: Frame, i: number) => 'pending-' + String(i))
      this.draft.buildBody(this.manifest, mediaKind, dummyIds)
    } catch (e) {
      this.submitError = (e as Error).message || '请检查发布内容'
      return
    }

    const gen = ++this.publishGen
    const isActive = (): boolean => this.alive && gen === this.publishGen
    this.publishing = true
    this.phaseText = '准备中…'
    this.phasePercent = -1
    const staged: PreparedMedia[] = []
    try {
      const stageDir = momentStageDir(this.ctx)
      let firstExifWall: number | undefined
      let firstExifCoords = this.draft.coords

      if (mediaKind === 'media') {
        for (let i = 0; i < this.items.length; i++) {
          if (!isActive()) return
          this.phaseText = '从群晖获取照片 ' + (i + 1) + '/' + this.items.length
          this.phasePercent = Math.floor((i * 100) / this.items.length)
          const prepared = await preparePhotoForMoment(this.library, this.items[i], stageDir, isActive)
          staged.push(prepared.media)
          if (firstExifWall === undefined && prepared.wall !== undefined) firstExifWall = prepared.wall
          if (!firstExifCoords && prepared.coords) firstExifCoords = prepared.coords
        }
        if (firstExifWall !== undefined && !this.draft.timeTouched && this.items[0]?.stamp <= 0) {
          this.draft.setWall(firstExifWall, false)
        }
        if (firstExifCoords && !this.draft.coords) {
          this.draft.applyAutoPlace(firstExifCoords)
        }
        this.syncDraftView()
      } else if (mediaKind === 'video') {
        const frame = this.items[0]
        const totalEst = frame.size > 0 ? frame.size : 0
        this.phaseText = '从群晖下载视频…'
        this.phasePercent = totalEst > 0 ? 0 : -1
        const onDown = (bytes: number): void => {
          if (!isActive()) return
          if (totalEst > 0) {
            this.phasePercent = Math.min(99, Math.floor((bytes * 100) / totalEst))
            this.phaseText = '从群晖下载视频 ' + this.phasePercent + '%'
          } else {
            this.phaseText = '从群晖下载视频 ' + sizeLabel(bytes)
          }
        }
        const prepared = frame.video() ?
          await prepareVideoForMoment(this.library, frame, stageDir, onDown, isActive, (fn?: () => void) => {
            this.cancelDownload = fn
          }) :
          await prepareLiveVideoForMoment(this.library, frame, companion(frame, this.contextFrames),
            stageDir, onDown, isActive, (fn?: () => void) => { this.cancelDownload = fn })
        staged.push(prepared)
      }

      if (!isActive()) return
      this.phaseText = staged.length > 0 ? '上传到 Moment 0%' : '正在创建时刻…'
      this.phasePercent = staged.length > 0 ? 0 : -1
      const api = this.api
      const mediaIds = await runMomentUploadQueue<PreparedMedia>(
        staged,
        (item: PreparedMedia, index: number, onLoaded: (bytes: number) => void): Promise<string> => {
          return api.uploadMedia(item, index, onLoaded, isActive)
        },
        (progress: UploadProgress): void => {
          if (!isActive()) return
          this.phasePercent = progress.percent
          this.phaseText = staged.length > 1 ?
            '上传媒体 ' + (progress.index + 1) + '/' + progress.totalCount + ' · ' + progress.percent + '%' :
            '上传到 Moment ' + progress.percent + '%'
        }
      )

      let posterMediaId: string | undefined
      if (mediaKind === 'video' && staged.length === 1 && staged[0].posterPath && staged[0].posterSize) {
        if (!isActive()) return
        this.phaseText = '上传视频封面…'
        this.phasePercent = -1
        const posterItem: PreparedMedia = {
          key: staged[0].key + ':poster',
          kind: 'image',
          path: staged[0].posterPath!,
          mime: 'image/jpeg',
          size: staged[0].posterSize!
        }
        try {
          posterMediaId = await this.posterCache.get(this.chainId, staged[0].key, () =>
            api.uploadMedia(posterItem, 0, () => {}, isActive))
        } catch (_) {
          // Moment accepts videos without a poster.
        }
      }

      if (!isActive()) return
      this.phaseText = '正在发布到 Moment…'
      this.phasePercent = -1
      const body = this.draft.buildBody(this.manifest, mediaKind, mediaIds, posterMediaId)
      try {
        await api.createMoment(this.chainId, body)
      } catch (e) {
        const err = e as Error
        this.posterCache.rejected(err instanceof MomentRequestError ? err.status : 0, err.message)
        throw err
      }
      if (!isActive()) return
      rememberMomentChain(this.ctx, this.chainId)
      const chainName = this.chains.find((c: MomentChain) => c.id === this.chainId)?.name || 'Moment'
      this.publishing = false
      this.phaseText = ''
      this.phasePercent = -1
      this.onPublished(chainName)
    } catch (e) {
      if (!isActive()) return
      const err = e as Error
      if (isSessionExpired(err)) {
        this.submitError = '群晖会话已失效，请恢复登录后再重试发布'
        this.onSessionExpired()
      } else if (err instanceof MomentRequestError && err.status === 401) {
        this.authExpired = true
        this.submitError = momentErrorText(err)
      } else {
        this.submitError = momentErrorText(err)
        if (err.message === 'TAG_NOT_IN_CHAIN' || err.message === 'PERSON_NOT_IN_CHAIN') {
          this.openSection = err.message === 'TAG_NOT_IN_CHAIN' ? 'tags' : 'people'
          this.loadChainOptions(this.chainId)
        } else if (err.message === 'CHAIN_ROLE_INSUFFICIENT' || err.message === 'CHAIN_NOT_FOUND') {
          this.bootstrap()
        }
      }
    } finally {
      this.cancelDownload = undefined
      await discardPreparedMedia(staged)
      if (this.alive && gen === this.publishGen) {
        this.publishing = false
        this.phaseText = ''
        this.phasePercent = -1
      }
    }
  }

  private currentChainName(): string {
    return this.chains.find((c: MomentChain) => c.id === this.chainId)?.name || '选择时光链'
  }

  private dateLineText(): string {
    const d = new Date(this.wall)
    const wd = '日一二三四五六'.charAt(d.getUTCDay())
    return d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日 · 周' + wd
  }

  private timeLineText(): string {
    const d = new Date(this.wall)
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0')
  }

  private hasTemplateForm(): boolean {
    return (!!this.manifest.momentFields && this.manifest.momentFields.length > 0) ||
      (!!this.manifest.kinds && this.manifest.kinds.length > 0)
  }

  private sectionValue(key: string): string {
    if (key === 'chain') return this.currentChainName()
    if (key === 'people') return this.selectedPeople.map((p: MomentPerson) => p.name).join('、') || '选择或添加'
    return this.tags.filter((t: MomentTag) => this.selectedTagIds.includes(t.id))
      .map((t: MomentTag) => t.name).join('、') || '选择或新建'
  }

  private wide(): boolean {
    return this.screenWidth >= 720 && this.hinge.top === 0
  }

  @Builder
  mediaSection() {
    Column({ space: 10 }) {
      Row() {
        Text(this.items.length === 0 ? '纯文字时刻' :
          this.items.length === 1 && (this.items[0].video() || this.liveAsVideo) ? '视频时刻' :
          '照片（' + this.items.length + ' / 9）')
          .fontSize(15).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary')).layoutWeight(1)
        if (this.canSwitchLive()) {
          MomentChip({
            label: this.liveAsVideo ? '改为按照片发布' : '按动态短片发布',
            selected: this.liveAsVideo,
            tap: () => {
              if (!this.publishing) {
                this.liveAsVideo = !this.liveAsVideo
                this.posterCache.clear()
              }
            }
          })
        }
      }.width('100%')

      if (this.items.length === 0) {
        Text('已移除全部媒体，将发布为纯文字时刻（可搭配模板字段）。')
          .fontSize(13).lineHeight(20).fontColor($r('app.color.text_muted')).width('100%')
      } else if (this.items.length === 1 && (this.items[0].video() || this.liveAsVideo)) {
        Column({ space: 8 }) {
          Stack({ alignContent: Alignment.TopEnd }) {
            Thumb({ library: this.library, item: this.items[0], ratio: 16 / 9 })
            if (!this.publishing) {
              Button({ type: ButtonType.Circle }) {
                SymbolGlyph($r('sys.symbol.xmark')).fontSize('15vp').fontColor([Color.White])
              }.width(30).height(30).margin(8).backgroundColor($r('app.color.photo_button'))
                .accessibilityText('移除视频').onClick(() => this.removeItem(0))
            }
          }.width('100%')
          Row({ space: 8 }) {
            Text(this.items[0].name).fontSize(13).fontColor($r('app.color.text_primary'))
              .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
            if (this.items[0].seconds > 0) {
              Text(duration(this.items[0].seconds)).fontSize(12).fontColor($r('app.color.text_muted'))
            }
            if (this.items[0].size > 0) {
              Text(sizeLabel(this.items[0].size)).fontSize(12).fontColor($r('app.color.text_muted'))
            }
          }.width('100%')
          if (this.items[0].video() && checkVideoLimits(this.items[0])) {
            Text(checkVideoLimits(this.items[0])).fontSize(13).fontColor($r('app.color.error_text')).width('100%')
          } else {
            Text('发布时将流式下载并分片上传，同时自动附带视频封面。')
              .fontSize(12).fontColor($r('app.color.text_muted')).width('100%')
          }
        }.width('100%')
      } else {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.items, (item: Frame, index: number) => {
            Column({ space: 4 }) {
              Stack({ alignContent: Alignment.TopEnd }) {
                Thumb({ library: this.library, item: item, ratio: 1, compact: true })
                if (!this.publishing) {
                  Button({ type: ButtonType.Circle }) {
                    SymbolGlyph($r('sys.symbol.xmark')).fontSize('13vp').fontColor([Color.White])
                  }.width(26).height(26).margin(4).backgroundColor($r('app.color.photo_button'))
                    .accessibilityText('移除第 ' + (index + 1) + ' 张').onClick(() => this.removeItem(index))
                }
                Text(String(index + 1)).fontSize(11).fontWeight(FontWeight.Bold).fontColor(Color.White)
                  .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(9)
                  .backgroundColor($r('app.color.photo_button')).margin(4).align(Alignment.TopStart)
              }.width('100%').aspectRatio(1)
              if (!this.publishing && this.items.length > 1) {
                Row({ space: 4 }) {
                  Button({ type: ButtonType.Normal }) {
                    SymbolGlyph($r('sys.symbol.chevron_left')).fontSize('13vp')
                      .fontColor([index > 0 ? $r('app.color.icon_accent') : $r('app.color.icon_muted')])
                  }.layoutWeight(1).height(26).borderRadius(6).backgroundColor($r('app.color.bg_input'))
                    .enabled(index > 0).accessibilityText('前移').onClick(() => this.moveItem(index, index - 1))
                  Button({ type: ButtonType.Normal }) {
                    SymbolGlyph($r('sys.symbol.chevron_right')).fontSize('13vp')
                      .fontColor([index < this.items.length - 1 ? $r('app.color.icon_accent') : $r('app.color.icon_muted')])
                  }.layoutWeight(1).height(26).borderRadius(6).backgroundColor($r('app.color.bg_input'))
                    .enabled(index < this.items.length - 1).accessibilityText('后移').onClick(() => this.moveItem(index, index + 1))
                }.width('100%')
              }
            }.width('33.33%').padding(3)
          }, (item: Frame, index: number) => item.selectionKey() + ':' + index)
        }.width('100%')
      }
    }.width('100%').padding(14).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
  }

  @Builder
  noteSection() {
    Column({ space: 10 }) {
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          SymbolGlyph($r('sys.symbol.calendar')).fontSize('17vp').fontColor([$r('app.color.icon_accent')])
          Text(this.dateLineText()).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
          if (this.draft.isBackfill()) {
            Text('补记').fontSize(11).fontColor($r('app.color.brand_text'))
              .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(6)
              .backgroundColor($r('app.color.bg_chip'))
          }
        }.layoutWeight(1).constraintSize({ minHeight: 38 }).onClick(() => this.pickDate())

        Row({ space: 5 }) {
          SymbolGlyph($r('sys.symbol.clock')).fontSize('16vp').fontColor([$r('app.color.icon_muted')])
          Text(this.timeLineText()).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_secondary'))
        }.constraintSize({ minHeight: 38 }).padding({ left: 8, right: 4 }).onClick(() => this.pickTime())
      }.width('100%')

      Divider().color($r('app.color.divider'))

      TextArea({
        text: this.content,
        placeholder: this.items.length === 0 ? '这一刻，想记下什么？' : '写一句话（选填）'
      })
        .width('100%')
        .constraintSize({ minHeight: this.items.length === 0 ? 120 : 88, maxHeight: 260 })
        .fontSize(15).lineHeight(23).fontColor($r('app.color.text_primary'))
        .placeholderColor($r('app.color.text_muted')).backgroundColor(Color.Transparent)
        .caretColor($r('app.color.brand_accent')).padding(0).maxLength(MOMENT_MAX_CONTENT)
        .onChange((text: string) => {
          this.draft.content = text
          this.content = text
        })

      Row() {
        Blank()
        Text(this.content.length + ' / ' + MOMENT_MAX_CONTENT).fontSize(12)
          .fontColor(this.content.length >= MOMENT_MAX_CONTENT ? $r('app.color.brand_text') : $r('app.color.text_muted'))
      }.width('100%')
    }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
  }

  @Builder
  rowHeader(key: string, title: string, icon: Resource) {
    Row({ space: 10 }) {
      SymbolGlyph(icon).fontSize('18vp')
        .fontColor([this.openSection === key ? $r('app.color.icon_accent') : $r('app.color.icon_muted')])
      Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      Text(this.sectionValue(key)).fontSize(14)
        .fontColor(key === 'chain' && this.chainId ? $r('app.color.brand_text') : $r('app.color.text_muted'))
        .layoutWeight(1).maxLines(1).textAlign(TextAlign.End).textOverflow({ overflow: TextOverflow.Ellipsis })
      SymbolGlyph(this.openSection === key ? $r('sys.symbol.chevron_down') : $r('sys.symbol.chevron_right'))
        .fontSize('13vp').fontColor([$r('app.color.icon_muted')])
    }.width('100%').constraintSize({ minHeight: 48 })
      .onClick(() => { this.openSection = this.openSection === key ? '' : key })
  }

  @Builder
  metadataSection() {
    Column() {
      // 1. Chain selector + New Chain button
      this.rowHeader('chain', '发布到', $r('sys.symbol.link'))
      if (this.openSection === 'chain') {
        Column({ space: 8 }) {
          ForEach(this.chains, (c: MomentChain) => {
            Row({ space: 8 }) {
              Text(c.name).fontSize(15)
                .fontColor(c.id === this.chainId ? $r('app.color.brand_text') : $r('app.color.text_primary'))
                .fontWeight(c.id === this.chainId ? FontWeight.Medium : FontWeight.Regular)
                .layoutWeight(1).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
              if (c.id === this.chainId) {
                SymbolGlyph($r('sys.symbol.checkmark')).fontSize('17vp').fontColor([$r('app.color.icon_accent')])
              }
            }
            .width('100%').constraintSize({ minHeight: 42 }).padding({ left: 12, right: 12 })
            .borderRadius(10)
            .backgroundColor(c.id === this.chainId ? $r('app.color.bg_chip') : $r('app.color.bg_input'))
            .onClick(() => this.selectChain(c.id))
          }, (c: MomentChain) => c.id)

          Button({ type: ButtonType.Normal }) {
            Row({ space: 6 }) {
              SymbolGlyph($r('sys.symbol.plus')).fontSize('16vp').fontColor([$r('app.color.icon_accent')])
              Text('新建时光链').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.brand_text'))
            }
          }.width('100%').height(42).borderRadius(10).backgroundColor($r('app.color.bg_chip'))
            .onClick(() => { this.creatingChain = true })
        }.width('100%').padding({ bottom: 12 })
      }

      Divider().color($r('app.color.divider'))

      // 2. Place + EXIF/NAS coords + reverse geocode
      Column({ space: 8 }) {
        Row({ space: 10 }) {
          SymbolGlyph($r('sys.symbol.local')).fontSize('18vp').fontColor([$r('app.color.icon_muted')])
          TextInput({ text: this.placeName, placeholder: '添加地点（可手动输入）' })
            .layoutWeight(1).height(44).padding(0).backgroundColor(Color.Transparent)
            .fontSize(15).fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
            .caretColor($r('app.color.brand_accent')).maxLength(255)
            .onChange((text: string) => {
              if (text === this.draft.placeName) return
              this.draft.setPlaceName(text)
              this.placeName = text
            })
          if (this.hasCoords) {
            Button(this.geocoding ? '解析中…' : '解析地名')
              .height(34).fontSize(12).padding({ left: 10, right: 10 })
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
              .enabled(!this.geocoding).onClick(() => this.lookupPlaceName(true))
          }
        }.width('100%').constraintSize({ minHeight: 48 })

        if (this.hasCoords) {
          Row({ space: 8 }) {
            MomentChip({
              label: '照片坐标 ' + this.coordsLabel,
              selected: true,
              removable: true,
              tap: () => {
                this.draft.removeCoords()
                this.syncDraftView()
              }
            })
          }.width('100%').padding({ bottom: 10 })
        }
      }.width('100%')

      Divider().color($r('app.color.divider'))

      // 3. People picker + create person + NAS suggestions
      this.rowHeader('people', '人物', $r('sys.symbol.person'))
      if (this.openSection === 'people') {
        Column({ space: 10 }) {
          if (this.selectedPeople.length > 0) {
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(this.selectedPeople, (p: MomentPerson) => {
                MomentChip({
                  label: p.name,
                  selected: true,
                  removable: true,
                  tap: () => this.togglePerson(p)
                })
              }, (p: MomentPerson) => p.id)
            }
          }
          Row({ space: 8 }) {
            TextInput({ text: this.personQuery, placeholder: '搜索或输入新人物姓名' })
              .layoutWeight(1).height(42).fontSize(14).maxLength(50)
              .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
              .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent')).borderRadius(10)
              .onChange((text: string) => { this.personQuery = text })
              .onSubmit(() => this.addPerson(this.personQuery))
            Button(this.addingPerson ? '添加中' : '添加').height(42).fontSize(13)
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
              .enabled(!!this.personQuery.trim() && !this.addingPerson)
              .onClick(() => this.addPerson(this.personQuery))
          }.width('100%')

          if (this.hintPeople.length > 0) {
            Text('来自群晖照片识别（点按关联）').fontSize(12).fontColor($r('app.color.text_muted')).width('100%')
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(this.hintPeople, (name: string) => {
                MomentChip({
                  label: name,
                  selected: this.selectedPeople.some((p: MomentPerson) => p.name.toLowerCase() === name.toLowerCase()),
                  tap: () => this.addPerson(name)
                })
              }, (name: string) => 'hint-p-' + name)
            }
          }

          Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
            ForEach(this.members.filter((m: MomentMember) =>
              m.nickname.toLowerCase().includes(this.personQuery.trim().toLowerCase())), (m: MomentMember) => {
              MomentChip({
                label: m.nickname + ' · 成员',
                selected: this.selectedPeople.some((p: MomentPerson) => p.userId === m.userId),
                tap: () => this.addPerson(m.nickname, m.userId)
              })
            }, (m: MomentMember) => 'mem-' + m.userId)

            ForEach(this.persons.filter((p: MomentPerson) =>
              p.name.toLowerCase().includes(this.personQuery.trim().toLowerCase()) &&
              !this.members.some((m: MomentMember) => m.userId === p.userId)), (p: MomentPerson) => {
              MomentChip({
                label: p.name,
                selected: this.isPersonSelected(p.id),
                tap: () => this.togglePerson(p)
              })
            }, (p: MomentPerson) => 'per-' + p.id)
          }
        }.width('100%').padding({ bottom: 12 }).alignItems(HorizontalAlign.Start)
      }

      Divider().color($r('app.color.divider'))

      // 4. Tags picker + create tag + NAS suggestions
      this.rowHeader('tags', '标签', $r('sys.symbol.bookmark'))
      if (this.openSection === 'tags') {
        Column({ space: 10 }) {
          Row({ space: 8 }) {
            TextInput({ text: this.newTagName, placeholder: '输入新标签名称' })
              .layoutWeight(1).height(42).fontSize(14).maxLength(50)
              .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
              .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent')).borderRadius(10)
              .onChange((text: string) => { this.newTagName = text })
              .onSubmit(() => this.addTag(this.newTagName))
            Button(this.addingTag ? '创建中' : '新建').height(42).fontSize(13)
              .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
              .enabled(!!this.newTagName.trim() && !this.addingTag)
              .onClick(() => this.addTag(this.newTagName))
          }.width('100%')

          if (this.hintTags.length > 0) {
            Text('来自群晖标签（点按使用）').fontSize(12).fontColor($r('app.color.text_muted')).width('100%')
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(this.hintTags, (name: string) => {
                MomentChip({
                  label: '#' + name,
                  selected: this.tags.some((t: MomentTag) =>
                    t.name.toLowerCase() === name.toLowerCase() && this.selectedTagIds.includes(t.id)),
                  tap: () => this.addTag(name)
                })
              }, (name: string) => 'hint-t-' + name)
            }
          }

          if (this.tags.length === 0) {
            Text('这条链还没有标签，可在上方直接新建。').fontSize(13).fontColor($r('app.color.text_muted'))
          } else {
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(this.tags, (t: MomentTag) => {
                MomentChip({
                  label: '#' + t.name,
                  selected: this.selectedTagIds.includes(t.id),
                  tap: () => this.toggleTag(t.id)
                })
              }, (t: MomentTag) => t.id)
            }
          }
        }.width('100%').padding({ bottom: 12 }).alignItems(HorizontalAlign.Start)
      }
    }.width('100%').padding({ left: 16, right: 16 }).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
  }

  @Builder
  formColumn() {
    Column({ space: 12 }) {
      this.noteSection()
      if (this.optionError) {
        Button('部分链选项加载失败，点击重试').width('100%').height(42).fontSize(13)
          .backgroundColor($r('app.color.warn_bg')).fontColor($r('app.color.warn_text'))
          .onClick(() => this.loadChainOptions(this.chainId))
      }
      this.metadataSection()
      if (this.hasTemplateForm()) {
        MomentTemplateForm({
          manifest: this.manifest,
          kind: this.kind,
          data: this.payload,
          photoCoords: this.autoCoords,
          photoPlaceName: this.placeName,
          onChangeKind: (nextKind: string) => {
            this.draft.chain.kind = nextKind
            this.draft.chain.payload = {}
            this.syncDraftView()
          },
          onChangeData: (nextData: MomentPayload) => {
            this.draft.chain.payload = nextData
            this.syncDraftView()
          }
        })
      }
    }.width('100%')
  }

  @Builder
  progressBanner() {
    if (this.publishing) {
      Column({ space: 8 }) {
        Row({ space: 10 }) {
          LoadingProgress().width(20).height(20).color($r('app.color.icon_accent'))
          Text(this.phaseText || '正在发布…').fontSize(14).fontWeight(FontWeight.Medium)
            .fontColor($r('app.color.text_primary')).layoutWeight(1)
          Button('取消').height(32).fontSize(12)
            .backgroundColor($r('app.color.bg_surface')).fontColor($r('app.color.error_text'))
            .onClick(() => this.cancelPublish())
        }.width('100%')
        if (this.phasePercent >= 0) {
          Progress({ value: this.phasePercent, total: 100, type: ProgressType.Linear })
            .width('100%').color($r('app.color.brand_accent')).backgroundColor($r('app.color.divider'))
        }
      }.width('100%').padding(14).borderRadius(14).backgroundColor($r('app.color.bg_chip'))
    }
  }

  @Builder
  errorBanner() {
    if (this.submitError) {
      Column({ space: 8 }) {
        Text(this.submitError).fontSize(14).lineHeight(21).fontColor($r('app.color.error_text')).width('100%')
        if (this.authExpired) {
          Button('更新 Moment AppKey').height(36).fontSize(13)
            .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
            .onClick(() => this.onNeedConfig('Moment AppKey 已失效，请更新令牌后重试发布。'))
        }
      }.width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.bg_surface'))
        .alignItems(HorizontalAlign.Start)
    }
  }

  build() {
    Stack() {
      Column() {
        Row({ space: 10 }) {
          Button({ type: ButtonType.Circle }) {
            SymbolGlyph($r('sys.symbol.arrow_left')).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
          }.width(40).height(40).backgroundColor($r('app.color.bg_chip')).accessibilityText('返回')
            .onClick(() => this.requestClose())
          Text('发布到 Moment').fontSize(20).fontWeight(FontWeight.Bold)
            .fontColor($r('app.color.text_primary')).layoutWeight(1)
          if (!this.loading && !this.loadError && this.chains.length > 0) {
            Button(this.publishing ? '发布中' : '发布')
              .height(38).fontSize(14).fontWeight(FontWeight.Medium).padding({ left: 16, right: 16 })
              .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
              .enabled(!this.publishing).onClick(() => this.publish())
          }
        }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })

        if (this.loading) {
          Column({ space: 12 }) {
            LoadingProgress().width(34).height(34).color($r('app.color.icon_accent'))
            Text('正在连接 Moment…').fontSize(14).fontColor($r('app.color.text_muted'))
          }.layoutWeight(1).width('100%').justifyContent(FlexAlign.Center)
        } else if (this.loadError) {
          Column({ space: 14 }) {
            Text(this.loadError).fontSize(15).lineHeight(22).fontColor($r('app.color.error_text'))
              .textAlign(TextAlign.Center)
            Row({ space: 10 }) {
              Button('重试').height(42).fontSize(14)
                .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
                .onClick(() => this.bootstrap())
              Button('检查配置').height(42).fontSize(14)
                .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
                .onClick(() => this.onNeedConfig('请检查 Moment 地址和 AppKey 配置。'))
            }
          }.layoutWeight(1).width('100%').padding(24).justifyContent(FlexAlign.Center)
        } else if (this.chains.length === 0) {
          Column({ space: 14 }) {
            SymbolGlyph($r('sys.symbol.link')).fontSize('32vp').fontColor([$r('app.color.icon_accent')])
            Text('当前 Moment 账号还没有可发布的时光链').fontSize(16).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
            Text('你可以直接在这里创建一条新的时光链，创建后即可发布。')
              .fontSize(14).fontColor($r('app.color.text_secondary')).textAlign(TextAlign.Center)
            Button('新建时光链').height(44).fontSize(15).padding({ left: 22, right: 22 })
              .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
              .onClick(() => { this.creatingChain = true })
          }.layoutWeight(1).width('100%').padding(24).justifyContent(FlexAlign.Center)
        } else {
          Scroll() {
            Column({ space: 12 }) {
              this.progressBanner()
              this.errorBanner()
              if (this.wide()) {
                Row({ space: 16 }) {
                  Column() { this.mediaSection() }.width('42%').flexShrink(0)
                  Column() { this.formColumn() }.layoutWeight(1)
                }.width('100%').alignItems(VerticalAlign.Top)
              } else {
                this.mediaSection()
                this.formColumn()
              }
            }
            .width('100%').constraintSize({ maxWidth: 960 })
            .padding({ left: 16, right: 16, top: 4, bottom: 32 })
            .enabled(!this.publishing)
          }.layoutWeight(1).width('100%').align(Alignment.Top)
        }
      }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).onClick(() => {
        try { this.getUIContext().getFocusController().clearFocus() } catch (_) {}
      })

      if (this.creatingChain) {
        MomentNewChainSheet({
          api: this.api,
          onClose: () => { this.creatingChain = false },
          onCreated: (created: MomentChain) => {
            this.creatingChain = false
            if (!this.chains.some((c: MomentChain) => c.id === created.id)) {
              this.chains = [created].concat(this.chains)
            }
            this.draft.switchChain(created.id)
            this.syncDraftView()
            this.loadChainOptions(created.id)
            this.toast('已创建并选中「' + created.name + '」')
          }
        })
      }
    }.width('100%').height('100%')
  }
}
