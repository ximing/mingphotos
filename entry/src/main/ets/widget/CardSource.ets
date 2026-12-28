import { fileIo as fs } from '@kit.CoreFileKit'
import { previewKey, restoredPreviews } from '../core/BrowseCache'
import { Gallery } from '../core/Gallery'
import { archiveOffsets } from '../core/Memories'
import { readAddress } from '../core/Identity'
import type { AlbumPage } from '../core/Library'
import { Batch, Frame, Photos } from '../core/Library'
import type { Library } from '../core/Media'
import { readLogin } from '../core/VaultStore'
import { Wire } from '../core/Wire'
import type { CardFeed } from './Recommendations'

// In the foreground share the timeline's requests. A system refresh uses
// only the existing DSM session, never login, password retries or logout.
export class CardSource implements CardFeed {
  private root: string
  private thumbnails: string
  private library?: Library
  private wire?: Wire
  private api?: Photos
  private timer: number = -1
  private stopped: boolean = false
  private cachedFiles: Map<string, string> = new Map()

  constructor(filesDir: string, cacheDir: string, library?: Library) {
    this.root = filesDir
    this.thumbnails = cacheDir + '/thumbs-v1/'
    this.library = library
  }

  async open(owner: string): Promise<boolean> {
    if (this.library) return !this.library.demo
    const address = readAddress(fs.readTextSync(this.root + '/address.json'))
    if (!address || address.owner !== owner) return false
    this.timer = setTimeout(() => this.close(), 7500)
    const session = (await readLogin(address.host, address.account))?.session
    if (!session || this.stopped) return false
    this.wire = new Wire(address.host, address.ip)
    this.api = new Photos(address.host, this.wire)
    this.api.useSession(session)
    try {
      const index = fs.readTextSync(this.thumbnails + 'index.json')
      for (const item of restoredPreviews(index, owner)) {
        this.cachedFiles.set(item.key, this.thumbnails + item.file)
      }
    } catch (_) {}
    return true
  }

  async list(offset: number, team: boolean = false): Promise<Batch> {
    if (this.library) return this.library.page(team, false, offset)
    if (!this.api || this.stopped) throw new Error('卡片刷新结束')
    return this.api.list(team, false, offset)
  }

  async older(page: number, now: Date): Promise<number[]> {
    if (this.stopped) return []
    const years = this.library ? await this.library.years(false) : await new Gallery(this.api, this.wire).years(false)
    return archiveOffsets(years, page, now)
  }

  async albums(offset: number): Promise<AlbumPage> {
    const reader = this.library ?? this.api
    if (this.stopped || !reader) throw new Error('卡片刷新结束')
    return reader.albums(true, offset)
  }

  async albumItems(id: number): Promise<Batch> {
    const reader = this.library ?? this.api
    if (this.stopped || !reader) throw new Error('卡片刷新结束')
    return reader.albumItems(id, 0, true)
  }

  cached(frame: Frame): boolean {
    try {
      if (this.library) return !!this.library.peekPicture(frame, 'sm')
      const path = this.cachedFiles.get(previewKey(frame, 'sm'))
      return !!path && fs.accessSync(path)
    } catch (_) { return false }
  }

  async preview(frame: Frame): Promise<string | ArrayBuffer> {
    if (this.library) {
      // Only the desktop needs a copy of a cache miss.
      if (this.cached(frame)) return this.library.obtain(frame, 'sm')
      return this.library.data(frame, 'sm')
    }
    if (!this.wire || !this.api || this.stopped) throw new Error('卡片刷新结束')
    const path = this.cachedFiles.get(previewKey(frame, 'sm'))
    if (path && fs.accessSync(path)) return path
    if (frame.sharedAlbum) {
      const body = this.api.sharedForm(frame, 'sm')
      return this.wire.bytesWithCancel(this.api.mediaEndpoint(), this.api.headers(), body).promise
    }
    return this.wire.bytes(this.api.thumbnail(frame, 'sm'), this.api.headers())
  }

  close(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer >= 0) clearTimeout(this.timer)
    this.api?.clearSession()
    this.wire?.close()
  }
}
