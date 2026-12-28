import { Photos } from '../entry/src/main/ets/core/Library.ts'

const get = (data) => ({ success: true, data })
const row = (id, type = 'photo') => ({
  id,
  type,
  filename: 'IMG_09.' + (type === 'video' ? 'mp4' : 'jpg'),
  time: Date.UTC(2024, 11, 25, 23, 57) / 1000,
  folder_id: 3,
  filesize: 1278,
  additional: { thumbnail: { unit_id: id + 800, cache_key: id + '_1701' }, video_meta: { duration: 3000 } }
})
const book = [row(16), row(21, 'video'), row(22, 'live')]
function fake(replies = []) {
  const seen = []
  const api = new Photos('example.com:5001', {
    async post(url, headers, body) {
      seen.push({ url, headers, params: Object.fromEntries(new URLSearchParams(body)) })
      return replies.shift() || get({ list: book })
    }
  })
  return { api, seen }
}
const granted = () => get({ sid: 'test-session', synotoken: 'test-nonce' })
const fail = (code) => ({ success: false, error: { code } })

export { get, row, book, fake, granted, fail }
