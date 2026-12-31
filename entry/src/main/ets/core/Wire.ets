import { rcp } from '@kit.RemoteCommunicationKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { endpoint, localIp, checkedRange } from './Library'
import type { Reply, Transport } from './Library'
import type { StationReply } from './Upload'
import { recordDiag } from './Diag'

export class RequestCanceledError extends Error {
  constructor() {
    super('请求已取消')
  }
}

export interface Cancelable<T> {
  promise: Promise<T>
  cancel: () => void
}

export class Part {
  data: ArrayBuffer = new ArrayBuffer(0)
  total: number = 0
  mime: string = 'video/mp4'
}

class ActiveCall {
  canceled: boolean = false
  activeSession?: rcp.Session
  activeReq?: rcp.Request
  private isClosed: () => boolean

  constructor(isClosed: () => boolean) {
    this.isClosed = isClosed
  }

  cancel(): void {
    this.canceled = true
    if (this.isClosed()) return
    const session = this.activeSession
    const req = this.activeReq
    if (session && req) {
      try { session.cancel(req) } catch (_) {}
    }
  }
}

function copyHeaders(source: Record<string, string>): Record<string, string> {
  const target: Record<string, string> = {}
  const keys = Object.keys(source)
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]
    target[k] = source[k]
  }
  return target
}

export class Wire implements Transport {
  private lanSession?: rcp.Session
  private publicSession?: rcp.Session
  private origin: string
  private readonly dns?: rcp.DnsConfiguration
  private readonly lanConfigured: boolean
  private fallbackPublic: boolean = false
  private closed: boolean = false
  private compactUrl: string = ''
  private compactMovie?: ArrayBuffer

  get lan(): boolean {
    return this.lanConfigured && !this.fallbackPublic
  }

  constructor(address: string, bindIp: string) {
    this.origin = endpoint(address)
    const pair = this.origin.slice(8).split(':')
    const ip = localIp(bindIp)
    this.lanConfigured = ip.length > 0
    if (ip) {
      // Route only this RCP session. The TLS server name remains the DNS name.
      const rules: rcp.StaticDnsRule[] = [{ host: pair[0], port: Number(pair[1] ?? '443'), ipAddresses: [ip] }]
      this.dns = { dnsRules: rules }
      this.lanSession = rcp.createSession({
        requestConfiguration: this.baseConfig(true),
        connectionConfiguration: { maxConnectionsPerHost: 6 }
      })
    } else {
      this.publicSession = rcp.createSession({
        requestConfiguration: this.baseConfig(false),
        connectionConfiguration: { maxConnectionsPerHost: 6 }
      })
    }
  }

  private baseConfig(useLanDns: boolean): rcp.Configuration {
    const cfg: rcp.Configuration = {
      proxy: 'no-proxy',
      transfer: { autoRedirect: false, timeout: { connectMs: 8000, transferMs: 45000 } }
    }
    if (useLanDns && this.dns) cfg.dns = this.dns
    return cfg
  }

  private ensurePublicSession(): rcp.Session {
    if (!this.publicSession) {
      this.publicSession = rcp.createSession({
        requestConfiguration: this.baseConfig(false),
        connectionConfiguration: { maxConnectionsPerHost: 6 }
      })
    }
    return this.publicSession
  }

  clearCompact(): void {
    this.compactMovie = undefined
    this.compactUrl = ''
  }

  close(): void {
    this.closed = true
    this.clearCompact()
    try { this.lanSession?.close() } catch (_) {}
    try { this.publicSession?.close() } catch (_) {}
    this.lanSession = undefined
    this.publicSession = undefined
  }

  private async fetch(
    buildRequest: (useLanDns: boolean) => rcp.Request,
    call?: ActiveCall,
    canFallback?: () => boolean
  ): Promise<rcp.Response> {
    if (this.closed) throw new Error('连接已关闭')
    if (call?.canceled) throw new RequestCanceledError()
    const usingLan = this.lan && this.lanSession !== undefined
    const session = usingLan ? this.lanSession! : this.ensurePublicSession()
    const request = buildRequest(usingLan)
    if (request.url.toString().split('?')[0] !== this.origin + '/webapi/entry.cgi') {
      throw new Error('只允许访问已连接的群晖')
    }
    if (call) {
      call.activeSession = session
      call.activeReq = request
    }
    let reply: rcp.Response
    try {
      reply = await session.fetch(request)
    } catch (error) {
      const code = (error as BusinessError).code
      if (code === 1007900992 || call?.canceled) {
        throw new RequestCanceledError()
      }
      const allowFallback = usingLan && !this.closed &&
        (code === 1007900007 || code === 1007900028) &&
        (!canFallback || canFallback())
      if (allowFallback) {
        this.fallbackPublic = true
        recordDiag('wire', 'lan_fallback', 'code=' + String(code))
        const pubSession = this.ensurePublicSession()
        const retryRequest = buildRequest(false)
        if (call) {
          if (call.canceled) throw new RequestCanceledError()
          call.activeSession = pubSession
          call.activeReq = retryRequest
        }
        try {
          reply = await pubSession.fetch(retryRequest)
        } catch (retryError) {
          const retryCode = (retryError as BusinessError).code
          if (retryCode === 1007900992 || call?.canceled) {
            throw new RequestCanceledError()
          }
          recordDiag('wire', 'fetch_fail', 'public code=' + String(retryCode))
          throw new Error('连接失败，请检查 Wi-Fi、端口和 HTTPS 证书域名（' + retryCode + '）')
        }
      } else {
        recordDiag('wire', 'fetch_fail', (usingLan ? 'lan' : 'public') + ' code=' + String(code))
        throw new Error('连接失败，请检查 Wi-Fi、端口和 HTTPS 证书域名（' + code + '）')
      }
    } finally {
      if (call) {
        call.activeSession = undefined
        call.activeReq = undefined
      }
    }
    if (reply.statusCode === 401 || reply.statusCode === 403) {
      recordDiag('wire', 'http_denied', 'status=' + String(reply.statusCode))
      throw new Error('访问被拒绝，请重新登录或检查权限')
    }
    if (reply.statusCode < 200 || reply.statusCode >= 300) {
      recordDiag('wire', 'http_status', 'status=' + String(reply.statusCode))
      throw new Error('群晖响应异常（HTTP ' + reply.statusCode + '）')
    }
    return reply
  }

  async post(url: string, headers: Record<string, string>, body: string, allowFallback: boolean = true): Promise<Reply> {
    const reqHeaders = copyHeaders(headers)
    reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    const res = await this.fetch((_useLanDns: boolean): rcp.Request =>
      new rcp.Request(url, 'POST', reqHeaders, body), undefined, () => allowFallback
    )
    try {
      const data = res.toJSON() as Reply
      if (typeof data.success === 'boolean') return data
    } catch (_) {}
    throw new Error('未收到 DSM 响应，请填写群晖登录地址')
  }

  async stationPost(headers: Record<string, string>, content: rcp.RequestContent,
    progress?: rcp.OnUploadProgress): Promise<StationReply> {
    const reqHeaders = copyHeaders(headers)
    const result = await this.fetch((useLanDns: boolean): rcp.Request => {
      const request = new rcp.Request(this.origin + '/webapi/entry.cgi', 'POST', reqHeaders, content)
      if (progress) {
        // Large videos need a longer total timeout. Keep the same HTTPS origin,
        // optional LAN DNS pin and no-redirect policy as the browsing session.
        const cfg: rcp.Configuration = {
          proxy: 'no-proxy',
          transfer: { autoRedirect: false, timeout: { connectMs: 8000, transferMs: 3600000, inactivityMs: 45000 } },
          tracing: { httpEventsHandler: { onUploadProgress: progress } }
        }
        if (useLanDns && this.dns) cfg.dns = this.dns
        request.configuration = cfg
      }
      return request
    })
    try {
      const data = result.toJSON() as StationReply
      if (typeof data.success === 'boolean') return data
    } catch (_) {}
    throw new Error('未收到 File Station 响应，请检查连接和账号权限')
  }

  // Never buffer a potentially large, unexpected response to a record request.
  async recordFile(headers: Record<string, string>, body: string, limit: number): Promise<Uint8Array> {
    const reqHeaders = copyHeaders(headers)
    reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    const data = new Uint8Array(limit)
    const call = new ActiveCall((): boolean => this.closed)
    let used = 0
    const invalid = new Error('群晖记录文件大小异常')
    try {
      await this.fetch((_useLanDns: boolean): rcp.Request => {
        used = 0
        const req = new rcp.Request(this.origin + '/webapi/entry.cgi', 'POST', reqHeaders, body)
        req.destination = (chunk: ArrayBuffer): void => {
          if (used > limit) return
          if (used + chunk.byteLength > limit) {
            used = limit + 1
            call.cancel()
            return
          }
          data.set(new Uint8Array(chunk), used)
          used += chunk.byteLength
        }
        return req
      }, call, () => !used)
    } catch (err) {
      if (used > limit) throw invalid
      throw err as Error
    }
    if (used <= 0 || used > limit) throw invalid
    return data.slice(0, used)
  }

  bytesWithCancel(url: string, h: Record<string, string>, formBody: string = ''): Cancelable<ArrayBuffer> {
    const call = new ActiveCall((): boolean => this.closed)
    const reqHeaders = copyHeaders(h)
    if (formBody) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    const promise = this.fetch(
      (_useLanDns: boolean): rcp.Request => formBody ? new rcp.Request(url, 'POST', reqHeaders, formBody) :
        new rcp.Request(url, 'GET', reqHeaders),
      call
    ).then((res: rcp.Response): ArrayBuffer => {
      const buffer = res.body
      if (!buffer || !buffer.byteLength) throw new Error('媒体暂不可用')
      return buffer
    })
    return {
      promise: promise,
      cancel: (): void => { call.cancel() }
    }
  }

  async bytes(url: string, h: Record<string, string>): Promise<ArrayBuffer> {
    return this.bytesWithCancel(url, h).promise
  }

  downloadToFile(
    url: string,
    h: Record<string, string>,
    destPath: string,
    maxBytes: number,
    formBody: string = '',
    onProgress?: (loaded: number) => void
  ): Cancelable<number> {
    const call = new ActiveCall((): boolean => this.closed)
    const promise = this.runDownloadToFile(url, h, destPath, maxBytes, formBody, call, onProgress)
    return {
      promise: promise,
      cancel: (): void => { call.cancel() }
    }
  }

  private async runDownloadToFile(
    url: string,
    h: Record<string, string>,
    destPath: string,
    maxBytes: number,
    formBody: string,
    call: ActiveCall,
    onProgress?: (loaded: number) => void
  ): Promise<number> {
    const reqHeaders = copyHeaders(h)
    if (formBody) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    const tmpPath = destPath + '.part'
    let file: fs.File | undefined
    let written = 0
    let overflow = false
    let ioFailed = false
    const closeFile = (): void => {
      if (file) {
        const opened = file
        file = undefined
        try { fs.closeSync(opened) } catch (_) {}
      }
    }
    const cleanTmp = (): void => {
      closeFile()
      try { fs.unlinkSync(tmpPath) } catch (_) {}
    }
    try {
      await this.fetch((useLanDns: boolean): rcp.Request => {
        cleanTmp()
        written = 0
        overflow = false
        ioFailed = false
        file = fs.openSync(tmpPath, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
        const request = formBody ? new rcp.Request(url, 'POST', reqHeaders, formBody) :
          new rcp.Request(url, 'GET', reqHeaders)
        const cfg: rcp.Configuration = {
          proxy: 'no-proxy',
          transfer: { autoRedirect: false, timeout: { connectMs: 12000, transferMs: 3600000, inactivityMs: 45000 } }
        }
        if (useLanDns && this.dns) cfg.dns = this.dns
        request.configuration = cfg
        request.destination = (chunk: ArrayBuffer): void => {
          if (overflow || ioFailed || !chunk.byteLength) return
          if (written + chunk.byteLength > maxBytes) {
            overflow = true
            call.cancel()
            return
          }
          try {
            if (!file) { ioFailed = true; call.cancel(); return }
            const n = fs.writeSync(file.fd, chunk)
            if (n !== chunk.byteLength) { ioFailed = true; call.cancel(); return }
            written += n
            onProgress?.(written)
          } catch (_) {
            ioFailed = true
            call.cancel()
          }
        }
        return request
      }, call, (): boolean => written === 0 && !overflow && !ioFailed)
    } catch (e) {
      cleanTmp()
      if (overflow) throw new Error('文件超出传输上限（' + Math.floor(maxBytes / (1024 * 1024)) + ' MB）')
      if (ioFailed) throw new Error('写入本机临时文件失败，请检查设备可用空间')
      throw e as Error
    }
    if (overflow) {
      cleanTmp()
      throw new Error('文件超出传输上限（' + Math.floor(maxBytes / (1024 * 1024)) + ' MB）')
    }
    if (ioFailed) {
      cleanTmp()
      throw new Error('写入本机临时文件失败，请检查设备可用空间')
    }
    if (call.canceled || this.closed) {
      cleanTmp()
      throw new RequestCanceledError()
    }
    if (written <= 0) {
      cleanTmp()
      throw new Error('未能从群晖读取到媒体内容')
    }
    closeFile()
    try {
      fs.renameSync(tmpPath, destPath)
    } catch (_) {
      cleanTmp()
      throw new Error('无法保存下载的临时媒体，请检查可用空间')
    }
    return written
  }

  private async sliceCompact(start: number, count: number): Promise<Part> {
    const movie = this.compactMovie
    if (!movie) throw new Error('视频片段超出范围')
    const cached = new Part()
    cached.data = movie.slice(start, start + count)
    cached.total = movie.byteLength
    if (!cached.data.byteLength) throw new Error('视频片段超出范围')
    return cached
  }

  rangeWithCancel(url: string, h: Record<string, string>, start: number, count: number,
    formBody: string = ''): Cancelable<Part> {
    if (this.compactMovie && this.compactUrl !== url) {
      this.clearCompact()
    }
    if (this.compactMovie && this.compactUrl === url) {
      return {
        promise: this.sliceCompact(start, count),
        cancel: (): void => {}
      }
    }
    const call = new ActiveCall((): boolean => this.closed)
    const promise = this.runRange(url, h, start, count, call, formBody)
    return {
      promise: promise,
      cancel: (): void => { call.cancel() }
    }
  }

  private async runRange(url: string, h: Record<string, string>, start: number, count: number,
    call: ActiveCall, formBody: string): Promise<Part> {
    const reqHeaders = copyHeaders(h)
    if (formBody) reqHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    reqHeaders['Range'] = 'bytes=' + start + '-' + (start + count - 1)
    reqHeaders['Accept-Encoding'] = 'identity'
    // A NAS can ignore Range and reply with the entire original. Enforce the
    // small movie fallback limit while receiving data, before fetch resolves.
    const limit = 16 * 1024 * 1024
    let collected = new Uint8Array(0)
    let used = 0
    let overflow = false
    const buildRequest = (_useLanDns: boolean): rcp.Request => {
      // Keep the distinct player URL as the compact movie cache key.
      const request = formBody ? new rcp.Request(url.split('?')[0], 'POST', reqHeaders, formBody) :
        new rcp.Request(url, 'GET', reqHeaders)
      request.destination = (chunk: ArrayBuffer): void => {
        if (overflow || !chunk.byteLength) return
        const required = used + chunk.byteLength
        if (required > limit) {
          overflow = true
          collected = new Uint8Array(0)
          call.cancel()
          return
        }
        if (required > collected.length) {
          const larger = new Uint8Array(Math.min(limit, Math.max(required, 16384, collected.length * 2)))
          larger.set(collected)
          collected = larger
        }
        collected.set(new Uint8Array(chunk), used)
        used = required
      }
      return request
    }
    let result: rcp.Response
    try {
      result = await this.fetch(buildRequest, call, (): boolean => used === 0 && !overflow)
    } catch (e) {
      if (overflow) throw new Error('视频响应超出分段读取上限')
      throw e as Error
    }
    if (overflow) throw new Error('视频响应超出分段读取上限')
    // A canceled seek must not populate the compact cache of the next player.
    if (call.canceled || this.closed) throw new RequestCanceledError()
    if (!used) throw new Error('此播放源未返回分段数据')
    const bytes = (used === collected.length ? collected.buffer : collected.slice(0, used).buffer) as ArrayBuffer
    // Short companion movies can be served as 200 even when we request a range.
    if (result.statusCode === 200 && bytes && bytes.byteLength >= 12 &&
      bytes.byteLength <= limit && new DataView(bytes).getUint32(4) === 0x66747970) {
      this.compactMovie = bytes
      this.compactUrl = url
      return this.sliceCompact(start, count)
    }
    if (!bytes || result.statusCode !== 206 || bytes.byteLength > count) {
      throw new Error('此播放源未返回分段数据')
    }
    const res = new Part()
    res.data = bytes
    const range = result.headers['content-range'] ?? result.headers['Content-Range'] ?? ''
    res.total = checkedRange(String(range), start, bytes.byteLength).total
    const mime = String(result.headers['content-type'] ?? result.headers['Content-Type'] ?? '')
    if (mime.startsWith('video/')) res.mime = mime.split(';')[0]
    return res
  }

  async range(url: string, h: Record<string, string>, start: number, count: number): Promise<Part> {
    return this.rangeWithCancel(url, h, start, count).promise
  }
}
