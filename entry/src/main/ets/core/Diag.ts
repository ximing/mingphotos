const MAX_DIAG_ENTRIES = 80
const MAX_DIAG_LENGTH = 180
const ring: string[] = []

function pad2(n: number): string {
  return n < 10 ? '0' + String(n) : String(n)
}

export function sanitizeDiag(text: string): string {
  let out = text.replace(/[\r\n\t]+/g, ' ').trim()
  if (!out) return ''
  // Strip full URL query strings to prevent leaking sid, id, cache_key, or tokens.
  out = out.replace(/(https?:\/\/[^\s?#]+)\?[^\s]*/gi, '$1?[redacted]')
  out = out.replace(/(\/webapi\/entry\.cgi)\?[^\s]*/gi, '$1?[redacted]')
  // Redact JSON-style sensitive fields.
  out = out.replace(/("?(?:passwd|password|otp_code|otp|synotoken|sid|x-syno-token|passphrase|x-syno-sharing|cookie|authorization)"?\s*:\s*")[^"]*(")/gi, '$1[redacted]$2')
  // Redact header or key=value sensitive pairs.
  out = out.replace(/(\b(?:passwd|password|otp_code|otp|synotoken|sid|x-syno-token|passphrase|x-syno-sharing|cookie|authorization)\b\s*[:=]\s*['"]?)[^&\s,;'"}\]]+/gi, '$1[redacted]')
  // Redact session cookie id=... fragments.
  out = out.replace(/((?:^|[\s;&,?])id=)[^&\s,;'"}\]]+/gi, '$1[redacted]')
  if (out.length > MAX_DIAG_LENGTH) {
    out = out.slice(0, MAX_DIAG_LENGTH - 3) + '...'
  }
  return out
}

export function recordDiag(tag: string, op: string, detail: string): void {
  const now = new Date()
  const stamp = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds())
  const cleanTag = sanitizeDiag(tag) || 'app'
  const cleanOp = sanitizeDiag(op) || 'event'
  const cleanDetail = sanitizeDiag(detail)
  const entry = stamp + ' [' + cleanTag + '] ' + cleanOp + (cleanDetail ? ': ' + cleanDetail : '')
  ring.push(entry)
  if (ring.length > MAX_DIAG_ENTRIES) {
    ring.shift()
  }
}

export function readDiag(): string[] {
  return ring.slice()
}

export function clearDiag(): void {
  ring.length = 0
}
