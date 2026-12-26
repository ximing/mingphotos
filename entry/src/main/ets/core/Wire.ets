import { rcp } from '@kit.RemoteCommunicationKit'
import { BusinessError } from '@kit.BasicServicesKit'
import { endpoint, localIp, checkedRange } from './Library'
import type { Reply, Transport } from './Library'
import type { StationReply } from './Upload'

export class Part {
  data: ArrayBuffer = new ArrayBuffer(0)
  total: number = 0
  mime: string = 'video/mp4'
}

export class Wire implements Transport {
  private session: rcp.Session
  private origin: string
  private readonly dns?: rcp.DnsConfiguration
  readonly lan: boolean
  private compactUrl: string = ''
  private compactMovie?: ArrayBuffer

  constructor(address: string, bindIp: string) {
    this.origin = endpoint(address)
    const pair = this.origin.slice(8).split(':')
    const ip = localIp(bindIp)
    this.lan = ip.length > 0
    const cfg: rcp.Configuration = {
      proxy: 'no-proxy',
      transfer: { autoRedirect: false, timeout: {connectMs: 8000, transferMs: 45000} }
    }
    if (ip) {
      // Route only this RCP session. The TLS server name remains the DNS name.
      const rules: rcp.StaticDnsRule[] = [{host: pair[0], port: Number(pair[1] ?? '443'), ipAddresses: [ip]}]
      this.dns = { dnsRules: rules }
      cfg.dns = this.dns
    }
    this.session = rcp.createSession({
      requestConfiguration: cfg,
      connectionConfiguration: { maxConnectionsPerHost: 6 }
    })
  }

  close(): void {
    this.compactMovie = undefined
    try { this.session.close() } catch (_) {}
  }

  private async fetch(request: rcp.Request): Promise<rcp.Response> {
    if (request.url.toString().split('?')[0] !== this.origin + '/webapi/entry.cgi') {
      throw new Error('只允许访问已连接的群晖')
    }
    let reply: rcp.Response
    try {
      reply = await this.session.fetch(request)
    } catch (error) {
      const code = (error as BusinessError).code
      throw new Error('连接失败，请检查 Wi-Fi、端口和 HTTPS 证书域名（' + code + '）')
    }
    if (reply.statusCode === 401 || reply.statusCode === 403) throw new Error('访问被拒绝，请重新登录或检查权限')
    if (reply.statusCode < 200 || reply.statusCode >= 300) throw new Error('群晖响应异常（HTTP ' + reply.statusCode + '）')
    return reply
  }

  async post(url: string, headers: Record<string, string>, body: string): Promise<Reply> {
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    const res = await this.fetch(new rcp.Request(url, 'POST', headers, body))
    try {
      const data = res.toJSON() as Reply
      if (typeof data.success === 'boolean') return data
    } catch (_) {}
    throw new Error('未收到 DSM 响应，请填写群晖登录地址')
  }

  async stationPost(headers: Record<string, string>, content: rcp.RequestContent,
    progress?: rcp.OnUploadProgress): Promise<StationReply> {
    const request = new rcp.Request(this.origin + '/webapi/entry.cgi', 'POST', headers, content)
    if (progress) {
      // Large videos need a longer total timeout. Keep the same HTTPS origin,
      // optional LAN DNS pin and no-redirect policy as the browsing session.
      const cfg: rcp.Configuration = {
        proxy: 'no-proxy',
        transfer: { autoRedirect: false, timeout: {connectMs: 8000, transferMs: 3600000, inactivityMs: 45000} },
        tracing: { httpEventsHandler: { onUploadProgress: progress } }
      }
      if (this.dns) cfg.dns = this.dns
      request.configuration = cfg
    }
    const result = await this.fetch(request)
    try {
      const data = result.toJSON() as StationReply
      if (typeof data.success === 'boolean') return data
    } catch (_) {}
    throw new Error('未收到 File Station 响应，请检查连接和账号权限')
  }

  async bytes(url: string, h: Record<string, string>): Promise<ArrayBuffer> {
    const res = await this.fetch(new rcp.Request(url, 'GET', h))
    const buffer = res.body
    if (!buffer || !buffer.byteLength) throw new Error('媒体暂不可用')
    return buffer
  }

  async range(url: string, h: Record<string, string>, start: number, count: number): Promise<Part> {
    if (this.compactMovie && this.compactUrl === url) {
      const cached = new Part()
      cached.data = this.compactMovie.slice(start, start + count)
      cached.total = this.compactMovie.byteLength
      if (!cached.data.byteLength) throw new Error('视频片段超出范围')
      return cached
    }
    h['Range'] = 'bytes=' + start + '-' + (start + count - 1)
    h['Accept-Encoding'] = 'identity'
    // A NAS can ignore Range and reply with the entire original. Enforce the
    // small movie fallback limit while receiving data, before fetch resolves.
    const request = new rcp.Request(url, 'GET', h)
    const limit = 16 * 1024 * 1024
    let collected = new Uint8Array(0)
    let used = 0
    let overflow = false
    request.destination = (chunk: ArrayBuffer): void => {
      if (overflow || !chunk.byteLength) return
      const required = used + chunk.byteLength
      if (required > limit) {
        overflow = true
        collected = new Uint8Array(0)
        try { this.session.cancel(request) } catch (_) {}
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
    let result: rcp.Response
    try {
      result = await this.fetch(request)
    } catch (e) {
      if (overflow) throw new Error('视频响应超出分段读取上限')
      throw e as Error
    }
    if (overflow || !used) throw new Error('此播放源未返回分段数据')
    const bytes = (used === collected.length ? collected.buffer : collected.slice(0, used).buffer) as ArrayBuffer
    // Short companion movies can be served as 200 even when we request a range.
    if (result.statusCode === 200 && bytes && bytes.byteLength >= 12 &&
      bytes.byteLength <= limit && new DataView(bytes).getUint32(4) === 0x66747970) {
      this.compactMovie = bytes
      this.compactUrl = url
      return this.range(url, h, start, count)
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
}
