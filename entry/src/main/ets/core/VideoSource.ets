import { media } from '@kit.MediaKit'
import { Photos } from './Library'
import { Wire } from './Wire'

class Handle {
  resource: media.MediaSourceLoadingRequest
  generation: number = 0
  headersSent: boolean = false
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

  constructor(wire: Wire, api: Photos, url: string) {
    this.wire = wire
    this.api = api
    this.url = url
  }

  open: media.SourceOpenCallback = (resource: media.MediaSourceLoadingRequest): number => {
    const id = ++this.nextId
    this.handles.set(id, new Handle(resource))
    return id
  }

  close: media.SourceCloseCallback = (id: number): void => {
    this.handles.delete(id)
  }

  stop(): void { this.handles.clear() }

  read: media.SourceReadCallback = (id: number, start: number, count: number): void => {
    const handle = this.handles.get(id)
    if (!handle) return
    const step = ++handle.generation
    this.send(handle, step, id, start, count).catch(() => {
      if (handle.generation === step && this.handles.has(id)) {
        try { handle.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_NO_RESOURCE) } catch (_) {}
      }
    })
  }

  private async send(h: Handle, step: number, id: number, start: number, count: number): Promise<void> {
    let cursor = start
    let end = count < 0 ? Number.MAX_SAFE_INTEGER : start + count
    let total = 0
    while (cursor < end && h.generation === step && this.handles.has(id)) {
      const part = await this.wire.range(this.url, this.api.headers(), cursor, Math.min(1024 * 1024, end - cursor))
      if (!this.handles.has(id) || h.generation !== step) return
      total = part.total
      end = Math.min(total, end)
      if (!h.headersSent) {
        h.resource.respondHeader(id, {
          'Content-Type': part.mime, 'Accept-Ranges': 'bytes', 'Content-Length': String(total)
        })
        h.headersSent = true
      }
      let taken = 0
      while (taken < part.data.byteLength && this.handles.has(id) && h.generation === step) {
        const result = h.resource.respondData(id, cursor, taken === 0 ? part.data : part.data.slice(taken))
        if (result === -2 || result === -3) return
        if (result <= 0) throw new Error('播放器停止接收')
        cursor += result
        taken += result
      }
    }
    if (this.handles.has(id) && h.generation === step && (count < 0 || (total && cursor >= total))) {
      h.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_SUCCESS)
    }
  }
}
