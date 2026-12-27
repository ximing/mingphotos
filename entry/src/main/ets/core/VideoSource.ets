import { media } from '@kit.MediaKit'
import { Photos } from './Library'
import { Wire, Part, RequestCanceledError } from './Wire'
import { recordDiag } from './Diag'

class Handle {
  resource: media.MediaSourceLoadingRequest
  generation: number = 0
  headersSent: boolean = false
  total: number = 0
  mime: string = 'video/mp4'
  cancel?: () => void
  cachedOffset: number = -1
  cachedData?: ArrayBuffer
  constructor(resource: media.MediaSourceLoadingRequest) { this.resource = resource }
}

// AVPlayer can run out of process. Supply authenticated byte ranges ourselves
// when the DNS override is scoped to our RCP session. No loopback web server.
export class VideoSource implements media.MediaSourceLoader {
  private nextId: number = 0
  private handles: Map<number, Handle> = new Map()
  private wire: Wire
  private api: Photos
  private url: string
  private sharedAlbum: number

  constructor(wire: Wire, api: Photos, url: string, sharedAlbum: number = 0) {
    this.sharedAlbum = sharedAlbum
    this.wire = wire
    this.api = api
    this.url = url
  }

  private cancelHandle(h: Handle): void {
    const fn = h.cancel
    h.cancel = undefined
    if (fn) {
      try { fn() } catch (_) {}
    }
  }

  private clearCache(h: Handle): void {
    h.cachedOffset = -1
    h.cachedData = undefined
  }

  open: media.SourceOpenCallback = (resource: media.MediaSourceLoadingRequest): number => {
    const id = ++this.nextId
    this.handles.set(id, new Handle(resource))
    return id
  }

  close: media.SourceCloseCallback = (id: number): void => {
    const handle = this.handles.get(id)
    if (handle) {
      ++handle.generation
      this.cancelHandle(handle)
      this.clearCache(handle)
    }
    this.handles.delete(id)
  }

  stop(): void {
    for (const handle of this.handles.values()) {
      ++handle.generation
      this.cancelHandle(handle)
      this.clearCache(handle)
    }
    this.handles.clear()
  }

  read: media.SourceReadCallback = (id: number, start: number, count: number): void => {
    const handle = this.handles.get(id)
    if (!handle) return
    this.cancelHandle(handle)
    const step = ++handle.generation
    this.send(handle, step, id, start, count).catch((error: Object) => {
      if (error instanceof RequestCanceledError) return
      if (handle.generation === step && this.handles.has(id)) {
        recordDiag('video', 'read_fail', (error as Error).message ?? 'read failed')
        try { handle.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_NO_RESOURCE) } catch (_) {}
      }
    })
  }

  private async send(h: Handle, step: number, id: number, start: number, count: number): Promise<void> {
    let cursor = start
    let end = count < 0 ? Number.MAX_SAFE_INTEGER : start + count
    let total = h.total
    if (total > 0) end = Math.min(total, end)
    while (cursor < end && h.generation === step && this.handles.has(id)) {
      let chunk: ArrayBuffer
      let mime = h.mime
      if (h.cachedData && h.cachedOffset >= 0 &&
        cursor >= h.cachedOffset && cursor < h.cachedOffset + h.cachedData.byteLength) {
        const rel = cursor - h.cachedOffset
        const avail = h.cachedData.byteLength - rel
        const take = Math.min(avail, end - cursor)
        chunk = (rel === 0 && take === h.cachedData.byteLength)
          ? h.cachedData
          : h.cachedData.slice(rel, rel + take)
        if (rel + take >= h.cachedData.byteLength) {
          this.clearCache(h)
        } else {
          h.cachedData = h.cachedData.slice(rel + take)
          h.cachedOffset = cursor + take
        }
      } else {
        this.clearCache(h)
        const task = this.wire.rangeWithCancel(this.url, this.api.headers(this.sharedAlbum), cursor, Math.min(1024 * 1024, end - cursor))
        h.cancel = task.cancel
        let part: Part
        try {
          part = await task.promise
        } finally {
          if (h.cancel === task.cancel) h.cancel = undefined
        }
        if (!this.handles.has(id) || h.generation !== step) return
        total = part.total
        h.total = total
        h.mime = part.mime
        mime = part.mime
        end = Math.min(total, end)
        chunk = part.data
      }
      if (!h.headersSent) {
        const lastByte = cursor + chunk.byteLength - 1
        const headerMap: Record<string, string> = {
          'Content-Type': mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(total),
          'Content-Range': 'bytes ' + cursor + '-' + lastByte + '/' + total
        }
        h.resource.respondHeader(id, headerMap)
        h.headersSent = true
      }
      let taken = 0
      while (taken < chunk.byteLength && this.handles.has(id) && h.generation === step) {
        const payload = taken === 0 ? chunk : chunk.slice(taken)
        const result = h.resource.respondData(id, cursor, payload)
        if (result === -2) {
          this.clearCache(h)
          this.cancelHandle(h)
          return
        }
        if (result === -3) {
          const unsent = taken === 0 ? chunk : chunk.slice(taken)
          if (h.cachedData && h.cachedOffset === cursor + unsent.byteLength) {
            const combined = new Uint8Array(unsent.byteLength + h.cachedData.byteLength)
            combined.set(new Uint8Array(unsent), 0)
            combined.set(new Uint8Array(h.cachedData), unsent.byteLength)
            h.cachedData = combined.buffer as ArrayBuffer
            h.cachedOffset = cursor
          } else {
            h.cachedData = unsent
            h.cachedOffset = cursor
          }
          return
        }
        if (result <= 0) throw new Error('播放器停止接收')
        cursor += result
        taken += result
      }
    }
    if (this.handles.has(id) && h.generation === step && count < 0 && total > 0 && cursor >= total) {
      h.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_SUCCESS)
    }
  }
}
