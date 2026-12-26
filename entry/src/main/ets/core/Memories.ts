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

// Desktop cards can only consume explicit selections. The history card stays
// empty on a date without a match, even if the account has other favourites.
export function cardQueue(picks: Selection[], today: Date, history: boolean): Selection[] {
  const anniversary: Selection[] = []
  const rest: Selection[] = []
  for (const pick of picks) {
    if (yearsAgo(pick.stamp, today)) anniversary.push(pick)
    else if (!history) rest.push(pick)
  }
  const day = calendarDay(today)
  return rotate(anniversary, day).concat(rotate(rest, day))
}

export class Memories {
  today: Frame[] = []
  history: Frame[] = []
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

export function memories(frames: Frame[], anniversaries: Frame[], team: boolean, now: Date): Memories {
  const result = new Memories()
  const seen = new Set<string>()
  const videos: Frame[] = []
  const photos: Frame[] = []
  const past: Frame[] = []
  const valid = anniversaries.filter((f: Frame) => yearsAgo(f.stamp, now) > 0)
  for (const frame of frames.concat(valid)) {
    if (frame.team !== team || seen.has(frame.key())) continue
    seen.add(frame.key())
    if (yearsAgo(frame.stamp, now)) past.push(frame)
    else if (frame.video()) videos.push(frame)
    else photos.push(frame)
  }
  result.history = shuffleDates(past, now)
  result.today = shuffleDates(photos.length ? photos : videos, now)
  if (!result.today.length && result.history.length > 1) {
    result.today = result.history.slice(1).concat(result.history.slice(0, 1))
  }
  return result
}

export function canAddPair(a: Frame | undefined, b: Frame | undefined, picks: Selection[]): boolean {
  if (!a || !b || a.video() || b.video() || a.key() === b.key() || picks.length > 22) return false
  const first = a.key()
  const second = b.key()
  return !picks.some((pick: Selection) => pick.key === first || pick.key === second)
}
