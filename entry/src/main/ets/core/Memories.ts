import type { Frame, Selection } from './Library'
import type { PhotoYear } from './Gallery'

export const batchSize: number = 5
export const poolLimit: number = batchSize * 3 * 3
const refreshMinutes: number[] = [510, 750, 1110] // 08:30, 12:30, 18:30 in form_config.json

// Photos stores the capture wall clock on a UTC-shaped timeline. Compare its
// UTC fields to the user's local calendar, including across DST boundaries.
export function calendarDay(now: Date): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86400000
}

export function yearsAgo(stamp: number, now: Date): number {
  if (!Number.isFinite(stamp) || stamp <= 0) return 0
  const captured = new Date(stamp * 1000)
  if (captured.getUTCMonth() !== now.getMonth() || captured.getUTCDate() !== now.getDate()) return 0
  return Math.max(0, now.getFullYear() - captured.getUTCFullYear())
}

function rotate<T>(items: T[], day: number): T[] {
  if (items.length < 2) return items.slice()
  const start = day % items.length
  return items.slice(start).concat(items.slice(0, start))
}

// Use wall time rather than the number of callbacks. Duplicated, delayed and
// skipped updates cannot advance the deck twice. Overnight stays on dinner.
export function momentSlot(now: Date): number {
  const minutes = now.getHours() * 60 + now.getMinutes()
  let slot = calendarDay(now) * refreshMinutes.length - 1
  for (const at of refreshMinutes) if (minutes >= at) slot++
  return slot
}

export function nextMoment(now: Date): number {
  const next = new Date(now)
  for (const at of refreshMinutes) {
    next.setHours(0, at, 0, 0)
    if (next.getTime() > now.getTime()) return next.getTime()
  }
  next.setDate(next.getDate() + 1)
  next.setHours(0, refreshMinutes[0], 0, 0)
  return next.getTime()
}

function position(size: number, now: Date): number {
  const step = size > batchSize ? batchSize : 1
  return size > 0 ? (momentSlot(now) * step % size + size) % size : 0
}

// Anchor newly downloaded groups on the current slot, including mid-day
// refills. The manifest order alone is sufficient after a process restart.
export function alignPool<T>(pool: T[], now: Date): T[] {
  return rotate(pool, pool.length - position(pool.length, now))
}

export function momentQueue(pool: Selection[], now: Date): Selection[] {
  const queue = rotate(pool, position(pool.length, now))
  const group = queue.slice(0, batchSize)
  // Prioritize anniversaries within their own group, never pin one in all nine.
  return group.filter((p: Selection) => yearsAgo(p.stamp, now) > 0)
    .concat(group.filter((p: Selection) => !yearsAgo(p.stamp, now)), queue.slice(batchSize))
}

// Use the date index's counts to jump to at most two older pages. No scan
// through intervening pages. Favor the same month in past years, then vary
// the year and month across successive three-day refreshes.
export function archiveOffsets(years: PhotoYear[], page: number, now: Date): number[] {
  let cursor = 0
  const byYear: number[][] = []
  const season: number[] = []
  const seed = Math.floor(calendarDay(now) / 3)
  for (const year of years) {
    const offsets: number[] = []
    for (const month of year.months) {
      const start = Math.max(page, cursor)
      cursor += month.count
      if (start >= cursor) continue
      const offset = start + (seed % Math.ceil((cursor - start) / page)) * page
      offsets.push(offset)
      if (year.year < now.getFullYear() && month.month === now.getMonth() + 1) season.push(offset)
    }
    if (offsets.length) byYear.push(rotate(offsets, seed))
  }
  if (cursor <= page) return []
  const choices = rotate(season, seed).slice(0, 1)
  const groups = rotate(byYear, seed)
  for (const group of groups) if (!group.includes(choices[0])) choices.push(group[0])
  for (const group of groups) for (const offset of group) choices.push(offset)
  const result: number[] = []
  for (const offset of choices) {
    const start = Math.max(page, Math.min(offset, cursor - page))
    if (result.every((taken: number) => Math.abs(taken - start) >= page)) result.push(start)
    if (result.length === 2) break
  }
  return result
}

// Spread shots taken on the same date through different rounds of the deck.
// One burst should not hide every other year of family photos.
function shuffleDates(frames: Frame[], today: Date): Frame[] {
  const groups = new Map<number, Frame[]>()
  for (const frame of frames) {
    const key = Math.floor(frame.stamp / 86400)
    const group = groups.get(key)
    if (group) group.push(frame)
    else groups.set(key, [frame])
  }
  const buckets = Array.from(groups.values())
  const day = calendarDay(today)
  const first = rotate(buckets, day)
  const result: Frame[] = []
  let active = first.map((group: Frame[]) => rotate(group, day))
  for (let i = 0; active.length > 0; i++) {
    const next: Frame[][] = []
    for (const group of active) {
      result.push(group[i])
      if (group.length > i + 1) next.push(group)
    }
    active = next
  }
  return result
}

// Mix sources by group. Each gets a spot while it has candidates. Fill
// missing spots from the others, keeping the personal timeline first.
export function desktopCandidates(frames: Frame[], now: Date, previous: Selection[],
  received: Frame[] = [], team: Frame[] = []): Frame[] {
  const personal = moments(frames.filter((f: Frame) => !f.sample), false, now, previous)
  const space = moments(team.filter((f: Frame) => !f.sample), true, now, previous)
  const known = new Set<string>()
  for (const f of personal.concat(space)) if (f.cache) known.add(photoVersion(f))
  const eligible = received.filter((f: Frame) => {
    if (!f.sharedAlbum || f.sample || f.video() || f.portrait) return false
    if (!f.cache) return true
    const key = photoVersion(f)
    if (known.has(key)) return false
    known.add(key)
    return true
  })
  // Album lists often cover the same dates. Interleave the independent
  // rankings so the first invitation cannot fill all available positions.
  const albums: Frame[] = []
  const albumIds = new Set<number>(eligible.map((f: Frame) => f.sharedAlbum))
  const groups = Array.from(albumIds).map((id: number) =>
    ranked(eligible.filter((f: Frame) => f.sharedAlbum === id), now, previous))
  for (let i = 0; albums.length < eligible.length; i++) {
    let added = false
    for (const group of groups) {
      if (i < group.length) {
        albums.push(group[i])
        added = true
      }
    }
    if (!added) break
  }
  const result: Frame[] = []
  let own = 0
  let shared = 0
  let other = 0
  while (own < personal.length || shared < space.length || other < albums.length) {
    const take = batchSize - (shared < space.length ? 1 : 0) - (other < albums.length ? 1 : 0)
    for (let i = 0; i < take && own < personal.length; i++) result.push(personal[own++])
    if (shared < space.length) result.push(space[shared++])
    if (other < albums.length) result.push(albums[other++])
  }
  return result
}

function photoVersion(f: Frame): string {
  return f.key() + ':' + f.stamp + ':' + f.unitId + ':' + f.cache
}

export function moments(frames: Frame[], team: boolean, now: Date, previous: Selection[] = []): Frame[] {
  return ranked(frames.filter((f: Frame) => f.team === team && !f.sharedAlbum), now, previous)
}

function ranked(frames: Frame[], now: Date, previous: Selection[]): Frame[] {
  const seen = new Set<string>()
  const old = new Set<string>(previous.map((p: Selection) => p.key))
  const fresh: Frame[] = []
  const repeat: Frame[] = []
  const anniversaries: Frame[] = []
  for (const f of frames) {
    if (f.portrait || f.video() || !Number.isSafeInteger(f.id) ||
      f.id <= 0 || !Number.isFinite(f.stamp) || f.stamp <= 0 || seen.has(f.selectionKey())) continue
    seen.add(f.selectionKey())
    if (yearsAgo(f.stamp, now)) anniversaries.push(f)
    else if (old.has(f.selectionKey())) repeat.push(f)
    else fresh.push(f)
  }
  return shuffleDates(anniversaries, now).concat(shuffleDates(fresh, now), shuffleDates(repeat, now))
}
