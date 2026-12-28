import { media } from '@kit.MediaKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { Frame, duration } from '../core/Library'
import { Library } from '../core/Media'
import { VideoSource } from '../core/VideoSource'
import { recordDiag } from '../core/Diag'

let releaseBarrier: Promise<void> = Promise.resolve()

@Component
export struct Player {
  library?: Library
  item: Frame = new Frame()
  embedded: boolean = false
  onEnd: () => void = () => {}
  onExit: () => void = () => {}
  @State private state: string = 'loading'
  @State private message: string = ''
  @State private playhead: number = 0
  @State private length: number = 0
  @State private marks: number[] = []
  @State private speedIndex: number = 0
  @State private muted: boolean = false
  @State private alternative: boolean = false
  private readonly speedLabels: string[] = ['1.0x', '1.25x', '1.5x', '2.0x']
  private readonly speedValues: media.PlaybackSpeed[] = [
    media.PlaybackSpeed.SPEED_FORWARD_1_00_X,
    media.PlaybackSpeed.SPEED_FORWARD_1_25_X,
    media.PlaybackSpeed.SPEED_FORWARD_1_50_X,
    media.PlaybackSpeed.SPEED_FORWARD_2_00_X
  ]
  private control: XComponentController = new XComponentController()
  private player?: media.AVPlayer
  private src?: VideoSource
  private file?: fs.File
  private generation: number = 0
  private sliding: boolean = false
  private pendingSeek: number = 0
  private timer: number = -1
  @StorageProp('foreground') @Watch('pauseHidden') foreground: boolean = true

  aboutToAppear(): void {
    if (this.item.video()) this.marks = this.library?.moments(this.item) ?? []
  }

  private mark(second: number, remove: boolean): void {
    try {
      this.marks = this.library?.mark(this.item, second, remove) ?? []
      this.getUIContext().getPromptAction().showToast({ message: remove ? '已移除标记' : '已标记 ' + duration(second), duration: 1400 })
    } catch (e) {
      this.getUIContext().getPromptAction().showToast({ message: (e as Error).message })
    }
  }

  private jump(second: number): void {
    const p = this.player
    if (!p) return
    try {
      p.seek(Math.max(0, (second - 3) * 1000), media.SeekMode.SEEK_CLOSEST)
      if (p.state !== 'playing') p.play().catch(() => {})
    } catch (_) {}
  }

  private isControlReady(p: media.AVPlayer): boolean {
    return p.state === 'prepared' || p.state === 'playing' || p.state === 'paused' || p.state === 'completed'
  }

  private applySpeed(p: media.AVPlayer): void {
    if (!this.isControlReady(p)) return
    try { p.setSpeed(this.speedValues[this.speedIndex]) } catch (_) {}
  }

  private applyVolume(p: media.AVPlayer): void {
    if (!this.isControlReady(p)) return
    try { p.setVolume(this.muted ? 0 : 1) } catch (_) {}
  }

  private cycleSpeed(): void {
    this.speedIndex = (this.speedIndex + 1) % this.speedValues.length
    const p = this.player
    if (p) this.applySpeed(p)
  }

  private toggleMute(): void {
    this.muted = !this.muted
    const p = this.player
    if (p) this.applyVolume(p)
  }

  private switchStream(): void {
    const resumeMs = this.playhead
    this.alternative = !this.alternative
    this.pendingSeek = resumeMs > 1000 ? resumeMs : 0
    this.start()
  }

  pauseHidden(): void {
    if (!this.foreground && this.player?.state === 'playing') this.player.pause().catch(() => {})
  }

  aboutToDisappear(): void { this.release() }

  private release(): void {
    ++this.generation
    clearTimeout(this.timer)
    this.src?.stop()
    this.src = undefined
    this.library?.wire?.clearCompact()
    const player = this.player
    const file = this.file
    this.player = undefined
    this.file = undefined
    const closeFile = (): void => {
      if (file) {
        try { fs.closeSync(file) } catch (_) {}
      }
    }
    if (player) {
      try { player.off('error') } catch (_) {}
      try { player.off('timeUpdate') } catch (_) {}
      try { player.off('durationUpdate') } catch (_) {}
      try { player.off('stateChange') } catch (_) {}
      const prev = releaseBarrier
      releaseBarrier = prev.catch(() => {}).then(async (): Promise<void> => {
        try {
          await player.release()
        } catch (_) {
        } finally {
          closeFile()
        }
      })
    } else if (file) {
      closeFile()
    }
  }

  private fail(id: number, msg: string): void {
    if (id !== this.generation) return
    this.release()
    if (this.item.video() && !this.alternative && !this.item.sample) {
      this.alternative = true
      this.start()
      return
    }
    this.message = msg
    this.state = 'error'
  }

  private async start(): Promise<void> {
    if (!this.library) return
    this.release()
    this.message = ''
    this.state = 'loading'
    this.playhead = 0
    this.length = 0
    const id = this.generation
    const failure = '播放失败，请检查视频格式、分段读取和网络'
    this.timer = setTimeout(() => this.fail(id, '视频载入超时，请检查网络'), 25000)
    try {
      await releaseBarrier
      if (id !== this.generation) return
      const p = await media.createAVPlayer()
      if (id !== this.generation) {
        const prev = releaseBarrier
        releaseBarrier = prev.catch(() => {}).then(async (): Promise<void> => {
          try { await p.release() } catch (_) {}
        })
        return
      }
      this.player = p
      p.on('error', (err: BusinessError) => {
        recordDiag('player', 'avplayer_error', 'code=' + String(err.code) + ' ' + (err.message ?? ''))
        this.fail(id, failure)
      })
      p.on('timeUpdate', (ms: number) => {
        if (this.generation === id && !this.sliding) this.playhead = Math.max(0, ms)
      })
      p.on('durationUpdate', (ms: number) => {
        if (this.generation === id) this.length = Math.max(0, ms)
      })
      p.on('stateChange', (state: string) => {
        if (this.generation !== id) return
        try {
          if (state === 'initialized') {
            p.surfaceId = this.control.getXComponentSurfaceId()
            p.prepare().catch(() => this.fail(id, failure))
          } else if (state === 'prepared') {
            // FIT stretches 4:3 clips on a wide surface. Apply this on every prepare,
            // including retries, alternate streams and moving-photo playback.
            p.videoScaleType = media.VideoScaleType.VIDEO_SCALE_TYPE_SCALED_ASPECT
            this.length = Math.max(0, p.duration)
            if (this.speedIndex !== 0) this.applySpeed(p)
            if (this.muted) this.applyVolume(p)
            const targetSeek = this.pendingSeek
            this.pendingSeek = 0
            if (targetSeek > 0 && targetSeek < this.length) {
              try { p.seek(targetSeek, media.SeekMode.SEEK_CLOSEST) } catch (_) {}
            }
            clearTimeout(this.timer)
            if (this.foreground) p.play().catch(() => this.fail(id, failure))
            else this.state = 'paused'
          } else if (state === 'playing' || state === 'paused') {
            this.state = state
          } else if (state === 'completed') {
            this.state = state
            this.onEnd()
          }
        } catch (_) { this.fail(id, failure) }
      })
      if (this.item.sample || this.embedded) {
        const path = await this.library.obtain(this.item, this.embedded ? 'embedded' : 'movie')
        if (this.generation !== id) return
        this.file = fs.openSync(path, fs.OpenMode.READ_ONLY)
        p.fdSrc = { fd: this.file.fd }
      } else {
        const api = this.library.api
        const wire = this.library.wire
        if (!api || !wire) throw new Error('没有可用的会话')
        const url = api.video(this.item, this.alternative)
        const body = api.sharedForm(this.item, 'movie', this.alternative)
        const delegate = wire.lan || !!body
        const m = media.createMediaSourceWithUrl(url, delegate ? {} : api.headers())
        if (delegate) {
          this.src = new VideoSource(wire, api, url, body)
          m.setMediaResourceLoaderDelegate(this.src)
        }
        await p.setMediaSource(m)
      }
    } catch (_) {
      this.fail(id, this.embedded ? '没有找到可播放的内嵌动态片段' : failure)
    }
  }

  private switchState(): void {
    const p = this.player
    if (!p) return
    const id = this.generation
    if (p.state === 'playing') p.pause().catch(() => {})
    else p.play().catch(() => this.fail(id, '播放失败，请重试'))
  }

  build() {
    Stack({ alignContent: Alignment.Bottom }) {
      XComponent({ id: 'player' + this.item.key(), type: XComponentType.SURFACE, controller: this.control })
        .onLoad(() => { this.start() })
        .onDestroy(() => this.release())
        .width('100%').height('100%').backgroundColor($r('app.color.bg_page'))
      if (this.state === 'loading') {
        Column({ space: 14 }) {
          LoadingProgress().color($r('app.color.icon_accent')).width(34).height(34)
          Text(this.embedded ? '正在检查原图中的短片' : '正在载入…').fontSize(13).fontColor($r('app.color.text_primary'))
        }.width('100%').height('100%').justifyContent(FlexAlign.Center)
      } else if (this.message) {
        Column({ space: 18 }) {
          Text(this.message).fontSize(14).fontColor($r('app.color.text_primary')).textAlign(TextAlign.Center)
          Row({ space: 16 }) {
            Button('返回封面').fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip')).onClick(() => this.onExit())
            Button('重试').fontColor($r('app.color.brand_on_accent')).backgroundColor($r('app.color.brand_accent')).onClick(() => {
              this.alternative = false
              this.pendingSeek = 0
              this.start()
            })
          }
        }.width('100%').height('100%').padding(28).justifyContent(FlexAlign.Center)
      } else {
        Column({ space: 6 }) {
          if (this.item.video()) {
            Scroll() {
              Row({ space: 9 }) {
                Button('记住这一刻').fontSize(13).height(33).fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_chip_active'))
                  .onClick(() => this.mark(Math.floor(Math.min(this.playhead, Math.max(0, this.length - 1)) / 1000), false))
                ForEach(this.marks, (s: number) => {
                  Row({ space: 5 }) {
                    Button() {
                      Row({ space: 4 }) {
                        SymbolGlyph($r('sys.symbol.play_fill')).fontSize('12vp').fontColor([$r('app.color.icon_accent')])
                        Text(duration(s)).fontSize(12).fontColor($r('app.color.text_primary'))
                      }
                    }.height(32).padding({ left: 12, right: 6 }).backgroundColor(Color.Transparent)
                      .onClick(() => this.jump(s)).accessibilityText('从标记前 3 秒开始回放 ' + duration(s))
                    Button({ type: ButtonType.Circle }) { SymbolGlyph($r('sys.symbol.xmark')).fontSize('13vp').fontColor([$r('app.color.icon_accent')]) }
                      .width(30).height(30).backgroundColor(Color.Transparent).margin({ right: 2 })
                      .accessibilityText('移除标记 ' + duration(s)).onClick(() => this.mark(s, true))
                  }.backgroundColor($r('app.color.bg_surface')).borderRadius(18)
                }, (s: number) => String(s))
              }.padding({ left: 14, right: 14 })
            }.scrollable(ScrollDirection.Horizontal).align(Alignment.Start).width('100%').height(41).scrollBar(BarState.Off)
          }
          Row({ space: 8 }) {
            Blank()
            Button(this.speedLabels[this.speedIndex])
              .fontSize(12).height(30).fontColor($r('app.color.text_primary')).backgroundColor($r('app.color.bg_surface'))
              .padding({ left: 10, right: 10 })
              .accessibilityText('切换播放倍速，当前 ' + this.speedLabels[this.speedIndex])
              .onClick(() => this.cycleSpeed())
            Button(this.muted ? '已静音' : '声音')
              .fontSize(12).height(30).fontColor(this.muted ? $r('app.color.brand_text') : $r('app.color.text_primary')).backgroundColor($r('app.color.bg_surface'))
              .padding({ left: 10, right: 10 })
              .accessibilityText(this.muted ? '取消静音' : '静音')
              .onClick(() => this.toggleMute())
            if (this.item.video() && !this.item.sample && !this.embedded) {
              Button(this.alternative ? '流畅流' : '原画')
                .fontSize(12).height(30).fontColor($r('app.color.brand_text')).backgroundColor($r('app.color.bg_surface'))
                .padding({ left: 10, right: 10 })
                .accessibilityText('切换视频清晰度，当前 ' + (this.alternative ? '流畅流' : '原画'))
                .onClick(() => this.switchStream())
            }
          }.width('100%').padding({ left: 14, right: 14 })
          Row({ space: 6 }) {
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph(this.state === 'playing' ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'))
                .fontSize('21vp').fontColor([$r('app.color.icon_accent')])
            }.width(42).height(42).backgroundColor(Color.Transparent)
            .accessibilityText(this.state === 'playing' ? '暂停' : '播放').onClick(() => this.switchState())
            Text(duration(this.playhead / 1000)).fontSize(12).fontColor($r('app.color.text_primary'))
            Slider({ value: this.playhead, min: 0, max: Math.max(1, this.length), step: 100 })
              .layoutWeight(1).selectedColor($r('app.color.brand_accent')).trackColor($r('app.color.bg_surface_soft'))
              .blockSize({ width: 13, height: 13 })
              .onChange((v: number, mode: SliderChangeMode) => {
                this.sliding = mode === SliderChangeMode.Begin || mode === SliderChangeMode.Moving
                this.playhead = v
                if (!this.sliding && this.length > 0) {
                  try { this.player?.seek(v, media.SeekMode.SEEK_CLOSEST) } catch (_) {}
                }
              })
            Text(duration(this.length / 1000)).fontSize(12).fontColor($r('app.color.text_primary'))
            Button({ type: ButtonType.Circle }) {
              SymbolGlyph($r('sys.symbol.xmark')).fontSize('17vp').fontColor([$r('app.color.icon_accent')])
            }.width(38).height(38).backgroundColor(Color.Transparent).accessibilityText('返回封面')
            .onClick(() => this.onExit())
          }.width('100%').height(62).padding({ left: 10, right: 10 }).backgroundColor($r('app.color.bg_page'))
        }.width('100%')
      }
    }.width('100%').height('100%')
  }
}
