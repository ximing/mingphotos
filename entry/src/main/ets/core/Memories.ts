import type { Frame, Selection } from './Library'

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

// Change the visible group daily without querying the NAS.
export function momentQueue(pool: Selection[], now: Date): Selection[] {
  const step = pool.length > 5 ? Math.min(5, pool.length - 5) : 1
  const daily = rotate(pool, calendarDay(now) * step)
  return daily.filter((p: Selection) => yearsAgo(p.stamp, now) > 0)
    .concat(daily.filter((p: Selection) => !yearsAgo(p.stamp, now)))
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

// Only original personal timeline photos qualify. Spread bursts across
// dates, prefer anniversaries and avoid repeating the previous batch.
export function desktopCandidates(frames: Frame[], now: Date, previous: Selection[]): Frame[] {
  return moments(frames.filter((f: Frame) => !f.sample), false, now, previous)
}

export function moments(frames: Frame[], team: boolean, now: Date, previous: Selection[] = []): Frame[] {
  const seen = new Set<string>()
  const old = new Set<string>(previous.map((p: Selection) => p.key))
  const fresh: Frame[] = []
  const repeat: Frame[] = []
  const anniversaries: Frame[] = []
  for (const f of frames) {
    if (f.team !== team || f.sharedAlbum || f.portrait || f.video() || !Number.isSafeInteger(f.id) ||
      f.id <= 0 || !Number.isFinite(f.stamp) || f.stamp <= 0 || seen.has(f.key())) continue
    seen.add(f.key())
    if (yearsAgo(f.stamp, now)) anniversaries.push(f)
    else if (old.has(f.key())) repeat.push(f)
    else fresh.push(f)
  }
  return shuffleDates(anniversaries, now).concat(shuffleDates(fresh, now), shuffleDates(repeat, now))
}
