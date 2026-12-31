import { fileIo as fs } from '@kit.CoreFileKit'
import { http } from '@kit.NetworkKit'
import { rcp } from '@kit.RemoteCommunicationKit'
import {
  CreateChainBody,
  MomentChain,
  MomentChainDetail,
  MomentCoords,
  MomentCreated,
  MomentGeocodeResult,
  MomentMember,
  MomentPayload,
  MomentPerson,
  MomentRequestError,
  MomentTag,
  MomentTemplate,
  MomentUser,
  MOMENT_MULTIPART_THRESHOLD,
  normalizeMomentOrigin,
  parseMomentResponse,
  validateMomentAppKey
} from './MomentModel'
import {
  CompletedPart,
  PartBatch,
  PartRequest,
  PreparedMedia,
  retryMomentTransfer,
  uploadMomentParts,
  UploadTicket
} from './MomentTransfer'

interface TagsReply { tags: MomentTag[] }
interface PersonsReply { persons: MomentPerson[] }
interface TagInput { name: string }
interface PersonInput { name: string; userId?: string }
interface PresignInput {
  mime: string
  size: number
  kind: string
  sortOrder: number
  durationSeconds?: number
}
interface CompleteInput { parts: CompletedPart[] }
interface CompleteReply { mediaId: string }

async function readRange(path: string, start: number, length: number): Promise<ArrayBuffer> {
  let file: fs.File | undefined
  try {
    file = await fs.open(path, fs.OpenMode.READ_ONLY)
    const data = new ArrayBuffer(length)
    const read = await fs.read(file.fd, data, { offset: start, length: length })
    if (read !== length) throw new Error('读取待上传文件不完整，请重试')
    return data
  } catch (e) {
    if (e instanceof Error && e.message.includes('不完整')) throw e
    throw new Error('无法读取待上传的临时文件')
  } finally {
    if (file) await fs.close(file).catch(() => {})
  }
}

export class MomentApi {
  readonly origin: string
  private readonly appKey: string

  constructor(origin: string, appKey: string) {
    this.origin = normalizeMomentOrigin(origin)
    this.appKey = validateMomentAppKey(appKey)
  }

  private async requestJson<T>(verb: string, path: string, body?: Object): Promise<T> {
    if (!path.startsWith('/api/')) throw new Error('非法的 Moment 接口路径')
    const headers: rcp.RequestHeaders = {
      'accept': 'application/json',
      'authorization': 'Bearer ' + this.appKey
    }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let session: rcp.Session | undefined
    try {
      session = rcp.createSession()
      const req = new rcp.Request(this.origin + path, verb, headers,
        body === undefined ? undefined : JSON.stringify(body))
      req.configuration = {
        transfer: { autoRedirect: false, timeout: { connectMs: 12000, transferMs: 90000 } }
      }
      const res = await session.fetch(req)
      const text = parseMomentResponse(res.statusCode, res.toString() || '')
      return (text ? JSON.parse(text) : undefined) as T
    } catch (e) {
      if (e instanceof MomentRequestError) throw e
      throw new Error('NETWORK_ERROR')
    } finally {
      try { session?.close() } catch (_) {}
    }
  }

  me(): Promise<MomentUser> {
    return this.requestJson<MomentUser>('GET', '/api/auth/me')
  }

  chains(): Promise<MomentChain[]> {
    return this.requestJson<MomentChain[]>('GET', '/api/chains')
  }

  chainDetail(chainId: string): Promise<MomentChainDetail> {
    return this.requestJson<MomentChainDetail>('GET', '/api/chains/' + chainId)
  }

  templates(): Promise<MomentTemplate[]> {
    return this.requestJson<MomentTemplate[]>('GET', '/api/templates')
  }

  createChain(input: CreateChainBody): Promise<MomentChain> {
    return this.requestJson<MomentChain>('POST', '/api/chains', input)
  }

  async tags(chainId: string): Promise<MomentTag[]> {
    const res = await this.requestJson<TagsReply>('GET', '/api/chains/' + chainId + '/tags')
    return Array.isArray(res?.tags) ? res.tags : []
  }

  createTag(chainId: string, name: string): Promise<MomentTag> {
    const body: TagInput = { name: name }
    return this.requestJson<MomentTag>('POST', '/api/chains/' + chainId + '/tags', body)
  }

  async persons(chainId: string): Promise<MomentPerson[]> {
    const res = await this.requestJson<PersonsReply>('GET', '/api/chains/' + chainId + '/persons')
    return Array.isArray(res?.persons) ? res.persons : []
  }

  createPerson(chainId: string, name: string, userId?: string): Promise<MomentPerson> {
    const body: PersonInput = userId ? { name: name, userId: userId } : { name: name }
    return this.requestJson<MomentPerson>('POST', '/api/chains/' + chainId + '/persons', body)
  }

  members(chainId: string): Promise<MomentMember[]> {
    return this.requestJson<MomentMember[]>('GET', '/api/chains/' + chainId + '/members')
  }

  async reverseGeocode(coords: MomentCoords): Promise<string | null> {
    const res = await this.requestJson<MomentGeocodeResult>('POST', '/api/geocode/reverse', coords)
    return typeof res?.name === 'string' && res.name.trim() ? res.name.trim() : null
  }

  createMoment(chainId: string, body: MomentPayload): Promise<MomentCreated> {
    return this.requestJson<MomentCreated>('POST', '/api/chains/' + chainId + '/moments', body)
  }

  // Presigned object-storage uploads must never receive Moment Authorization headers.
  private async putChunk(
    url: string,
    filePath: string,
    mime: string,
    offset: number,
    length: number,
    onBytes: (sent: number) => void,
    isActive: () => boolean,
    attempts: number
  ): Promise<string> {
    if (!url.startsWith('https://')) throw new Error('Moment 返回的对象存储上传地址必须为 HTTPS')
    const data = await readRange(filePath, offset, length)
    let high = 0
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (!isActive()) throw new Error('已取消发布')
      const req = http.createHttp()
      try {
        req.on('dataSendProgress', (info: http.DataSendProgressInfo) => {
          if (info.sendSize > high) {
            high = Math.min(info.sendSize, length)
            onBytes(high)
          }
        })
        const headers: Record<string, string> = { 'Content-Type': mime }
        const res = await req.request(url, {
          method: http.RequestMethod.PUT,
          header: headers,
          extraData: data,
          usingCache: false,
          connectTimeout: 15000,
          readTimeout: 120000
        })
        const status = res.responseCode
        if (status >= 200 && status < 300) {
          onBytes(length)
          const fields = res.header as Record<string, string>
          return fields['etag'] || fields['ETag'] || fields['Etag'] || ''
        }
        if (status < 500) throw new MomentRequestError(status, 'MEDIA_INVALID')
      } catch (e) {
        if (e instanceof MomentRequestError) throw e
      } finally {
        req.destroy()
      }
    }
    throw new Error('NETWORK_ERROR')
  }

  private async transferOnce(
    media: PreparedMedia,
    order: number,
    onLoaded: (bytes: number) => void,
    isActive: () => boolean
  ): Promise<string> {
    if (!isActive()) throw new Error('已取消发布')
    const presign: PresignInput = {
      mime: media.mime,
      size: media.size,
      kind: media.kind,
      sortOrder: order
    }
    if (media.kind === 'video' && media.seconds) {
      presign.durationSeconds = media.seconds
    }
    const ticket = await this.requestJson<UploadTicket>('POST', '/api/media/presign', presign)
    const basePath = '/api/media/' + ticket.mediaId
    try {
      const completeBody: CompleteInput = { parts: [] }
      if (ticket.method === 'put' && ticket.url && media.size <= MOMENT_MULTIPART_THRESHOLD) {
        await this.putChunk(ticket.url, media.path, media.mime, 0, media.size, onLoaded, isActive, 1)
      } else if (ticket.method === 'multipart') {
        completeBody.parts = await uploadMomentParts(
          ticket,
          media.size,
          async (batch: PartRequest): Promise<PartBatch> => {
            if (!isActive()) throw new Error('已取消发布')
            return this.requestJson<PartBatch>('POST', basePath + '/parts', batch)
          },
          async (url: string, start: number, length: number, onChunkBytes: (sent: number) => void): Promise<string> => {
            if (!isActive()) throw new Error('已取消发布')
            return this.putChunk(url, media.path, media.mime, start, length, onChunkBytes, isActive, 3)
          },
          onLoaded
        )
      } else {
        throw new Error('Moment 返回的上传方式不受支持')
      }
      if (!isActive()) throw new Error('已取消发布')
      const done = await this.requestJson<CompleteReply>('POST', basePath + '/complete', completeBody)
      return done.mediaId
    } catch (e) {
      // Best-effort abort for incomplete uploading media rows.
      this.requestJson<void>('POST', basePath + '/abort').catch(() => {})
      throw e as Error
    }
  }

  uploadMedia(
    media: PreparedMedia,
    order: number,
    onLoaded: (bytes: number) => void,
    isActive: () => boolean
  ): Promise<string> {
    return retryMomentTransfer(() => {
      onLoaded(0)
      return this.transferOnce(media, order, onLoaded, isActive)
    }, isActive, (err: Error) => err instanceof MomentRequestError ? err.status : 0)
  }
}
