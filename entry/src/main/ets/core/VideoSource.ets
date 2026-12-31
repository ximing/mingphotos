import { media } from '@kit.MediaKit'
import { Photos } from './Library'
import type { Wire, Part, Cancelable } from './Wire'
import { recordDiag } from './Diag'

const BLOCK = 1024 * 1024

// Retain at most the range being consumed and one immediately following it.
// A repeated read can use the same request even while it is in flight.
class Segment {
  start: number
  end: number
  task: Cancelable<Part>
  constructor(start: number, count: number, task: Cancelable<Part>) {
    this.start = start
    this.end = start + count
    this.task = task
  }

  covers(offset: number): boolean { return offset >= this.start && offset < this.end }
}

class Handle {
  resource: media.MediaSourceLoadingRequest
  generation: number = 0
  headersSent: boolean = false
  total: number = 0
  blockSize: number = BLOCK
  resumeAt: number = -1
  current?: Segment
  ahead?: Segment
  constructor(resource: media.MediaSourceLoadingRequest) { this.resource = resource }

  discard(): void {
    this.current?.task.cancel()
    this.ahead?.task.cancel()
    this.current = undefined
    this.ahead = undefined
    this.resumeAt = -1
  }
}

// AVPlayer can run out of process. Supply authenticated byte ranges ourselves
// when the DNS override is scoped to our RCP session. No loopback web server.
export class VideoSource implements media.MediaSourceLoader {
  private nextId: number = 0
  private handles: Map<number, Handle> = new Map()
  private wire: Wire
  private api: Photos
  private url: string
  private formBody: string

  constructor(wire: Wire, api: Photos, url: string, formBody: string = '') {
    this.formBody = formBody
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
    const handle = this.handles.get(id)
    if (!handle) return
    ++handle.generation
    handle.discard()
    this.handles.delete(id)
  }

  stop(): void {
    for (const handle of this.handles.values()) {
      ++handle.generation
      handle.discard()
    }
    this.handles.clear()
  }

  read: media.SourceReadCallback = (id: number, start: number, count: number): void => {
    const h = this.handles.get(id)
    if (!h || count === 0) return
    const step = ++h.generation
    this.send(h, step, id, start, count).catch((error: Object) => {
      if (h.generation !== step || !this.handles.has(id)) return
      h.discard()
      recordDiag('video', 'read_fail', (error as Error).message ?? 'read failed')
      try { h.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_NO_RESOURCE) } catch (_) {}
    })
  }

  private fetchSegment(start: number, count: number): Segment {
    const task = this.wire.rangeWithCancel(this.url, this.api.headers(), start, count, this.formBody)
    return new Segment(start, count, task)
  }

  private prefetch(h: Handle, start: number): void {
    if (h.ahead || start >= h.total) return
    // A speculative failure must not fail the current read or retry on a timer.
    // If later needed, the missing range will be fetched by the reader.
    let next: Segment
    try {
      next = this.fetchSegment(start, Math.min(h.blockSize, h.total - start))
    } catch (_) {
      return
    }
    h.ahead = next
    next.task.promise.catch(() => {
      if (h.ahead === next) h.ahead = undefined
    })
  }

  private segmentAt(h: Handle, cursor: number, end: number): Segment {
    if (h.ahead?.covers(cursor)) {
      h.current?.task.cancel()
      h.current = h.ahead
      h.ahead = undefined
    }
    const sequential = cursor === h.resumeAt
    if (!h.current?.covers(cursor)) {
      // Leave small isolated metadata probes alone. Coalesce successive small
      // reads, but return only the requested bytes to the decoder.
      h.discard()
      const limit = sequential && h.total > 0 ? h.total : end
      h.current = this.fetchSegment(cursor, Math.min(h.blockSize, limit - cursor))
    }
    const current = h.current
    // Finite decoder reads may never cross a block boundary. Start the next
    // request when the last quarter of this block is being consumed.
    if (current.end < end || (sequential && current.end - end <= h.blockSize / 4)) {
      this.prefetch(h, current.end)
    }
    return current
  }

  private async send(h: Handle, step: number, id: number, start: number, count: number): Promise<void> {
    let cursor = start
    let end = count < 0 ? Number.MAX_SAFE_INTEGER : start + count
    if (h.total > 0) end = Math.min(h.total, end)
    while (cursor < end && h.generation === step) {
      const segment = this.segmentAt(h, cursor, end)
      const part = await segment.task.promise
      if (h.generation !== step) return
      if (h.total && h.total !== part.total) throw new Error('视频大小已变化，请重新打开')
      h.total = part.total
      end = Math.min(end, part.total)
      const actualEnd = segment.start + part.data.byteLength
      if (actualEnd < segment.end && actualEnd < h.total && part.data.byteLength >= 64 * 1024) {
        // Some servers cap each 206 response below our requested block size.
        h.blockSize = Math.min(h.blockSize, part.data.byteLength)
      }
      segment.end = actualEnd
      if (!part.data.byteLength || segment.end > part.total) throw new Error('群晖视频分段无效')
      // A server may send fewer bytes than requested. Never jump over the gap.
      if (h.ahead && h.ahead.start !== segment.end) {
        h.ahead.task.cancel()
        h.ahead = undefined
      }
      if (!segment.covers(cursor)) {
        h.discard()
        continue
      }
      const until = Math.min(end, segment.end)
      if (!h.headersSent) {
        const headerMap: Record<string, string> = {
          'Content-Type': part.mime,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(h.total),
          'Content-Range': 'bytes ' + cursor + '-' + (until - 1) + '/' + h.total
        }
        h.headersSent = true
        h.resource.respondHeader(id, headerMap)
        if (h.generation !== step) return
      }
      if (segment.end < end) this.prefetch(h, segment.end)
      while (cursor < until && h.generation === step) {
        const payload = cursor === segment.start && until === segment.end ? part.data :
          part.data.slice(cursor - segment.start, until - segment.start)
        const accepted = h.resource.respondData(id, cursor, payload)
        if (h.generation !== step) return
        if (accepted === -2) { h.discard(); return }
        // Backpressure: retain unsent bytes and wait for the next read callback.
        if (accepted === -3) { h.resumeAt = cursor; return }
        if (accepted <= 0 || accepted > until - cursor) throw new Error('播放器停止接收')
        cursor += accepted
        h.resumeAt = cursor
      }
    }
    if (h.generation === step && count < 0 && h.total > 0 && cursor >= h.total) {
      h.resource.finishLoading(id, media.LoadingRequestError.LOADING_ERROR_SUCCESS)
    }
  }
}
