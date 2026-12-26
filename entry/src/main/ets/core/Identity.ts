import { endpoint, localIp } from './Library'

export interface Address {
  host: string
  ip: string
  account: string
  owner: string
}

export function addressFor(host: string, ip: string, account: string): Address {
  const origin = endpoint(host)
  const route = localIp(ip)
  const name = account.trim()
  if (!name) throw new Error('请输入账号和密码')
  // 0.2.x used this exact tuple in all three local stores.
  return { host: origin, ip: route, account: name, owner: JSON.stringify([origin, route, name]) }
}

export function readAddress(text: string): Address | undefined {
  try {
    const saved = JSON.parse(text) as Address
    const address = addressFor(saved.host, saved.ip, saved.account)
    if (saved.owner === undefined) return address
    // A retained key may point to a previous route, never to a different
    // HTTPS origin, port or user. Reject malformed keys, including "demo".
    const parts = JSON.parse(saved.owner) as string[]
    if (!Array.isArray(parts) || (parts.length !== 3 && parts.length !== 4) ||
      parts[0] !== address.host || parts[2] !== address.account || localIp(parts[1]) !== parts[1] ||
      (parts.length === 4 && (typeof parts[3] !== 'string' || !/^\d+$/.test(parts[3]))) ||
      JSON.stringify(parts) !== saved.owner) return undefined
    address.owner = saved.owner
    return address
  } catch (_) { return undefined }
}

// Called only after successful authentication. A missing or inconsistent
// address must not silently discard (or adopt) orphaned local data.
export async function selectAddress(next: Address, previous: Address | undefined, owners: string[],
  ask: (step: string) => Promise<string>): Promise<Address | undefined> {
  if (!previous && !owners.length) return next
  if (previous && previous.host === next.host && previous.account === next.account &&
    owners.every((owner: string) => owner === previous.owner)) {
    const choice = previous.ip === next.ip ? 'keep' : await ask('route')
    if (choice === 'keep') {
      return { host: next.host, ip: next.ip, account: next.account, owner: previous.owner }
    }
    if (choice !== 'different') return undefined
  }
  if (await ask('replace') !== 'clear') return undefined
  // Returning to the original IP can produce the same legacy key even
  // though the user identified a different NAS. Force all stores to reset.
  let serial = Date.now()
  while (owners.includes(next.owner) || previous?.owner === next.owner) {
    next.owner = JSON.stringify([next.host, next.ip, next.account, String(serial++)])
  }
  return next
}
