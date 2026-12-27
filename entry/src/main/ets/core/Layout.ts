import type { Hinge } from './Discovery'

// The cutout often overlaps the status bar. Use the largest depth on each
// edge, and recompute from scratch on rotation or navigation mode changes.
export class SafeInsets {
  top: number = 0
  bottom: number = 0
  left: number = 0
  right: number = 0

  include(top: number, bottom: number, left: number, right: number): void {
    this.top = Math.max(this.top, top)
    this.bottom = Math.max(this.bottom, bottom)
    this.left = Math.max(this.left, left)
    this.right = Math.max(this.right, right)
  }
}

// All measurements refer to the current window in vp, including in split screen.
export class LoginLayout {
  side: number = 0
  top: number = 0
  gap: number = 0
  inset: number = 0
  banner: number = 0
  spacing: number = 12
  compact: boolean = false
  spacious: boolean = false
  paired: boolean = false
  narrow: boolean = false
  tallArt: boolean = false
}

export function loginLayout(width: number, height: number, hinge: Hinge): LoginLayout {
  const box = new LoginLayout()
  if (hinge.top > 0) {
    box.top = hinge.top
    box.gap = hinge.bottom - hinge.top
  } else if (hinge.left > 0) {
    box.side = hinge.left
    box.gap = hinge.right - hinge.left
  } else if (width >= 684 && height >= 500 && width >= height * 0.88) {
    // Leave the form a comfortable width on both unfolded phones and large tablets.
    box.side = width - Math.min(650, Math.max(360, Math.round(width * 0.47)))
  }
  const pane = width - box.side - (box.side ? box.gap : 0)
  const available = height - box.top - (box.top ? box.gap : 0)
  box.inset = Math.round(Math.max(12, Math.min(72, pane * (box.side && pane >= 425 ? 0.085 : 0.055))))
  box.paired = pane >= 584 && available < 500 && !box.side
  if (box.paired) box.inset = Math.min(box.inset, Math.floor((pane - 560) / 2))
  box.narrow = pane - box.inset * 2 < 270
  box.compact = available < (box.side ? 565 : 710)
  box.spacious = !box.compact && pane >= 420 && (box.side > 0 || available >= 760)
  box.spacing = box.spacious ? 16 : box.compact ? 9 : 12
  box.tallArt = box.side > 0 && box.side < height * 0.9
  if (!box.side && !box.top && !box.paired) {
    // Short windows scroll the banner away with the fields, including with a keyboard open.
    const form = (box.spacious ? 632 : box.compact ? 520 : 564) + (box.narrow ? 70 : 0)
    box.banner = Math.round(Math.min(pane * 0.53, Math.max(94, height - form)))
  }
  return box
}

export function videoColumns(width: number): number {
  return Math.max(1, Math.min(6, Math.floor(width / 236)))
}

export function storyHeight(width: number, height: number): number {
  if (width >= 620) return Math.min(width * 0.30, 335)
  // Preserve legible dates and room for the card actions on a short screen.
  return Math.max(146, Math.min(width * 0.54, (height - 302) / 2))
}

// Thumbnails are 46 vp with 6 vp between them. The enclosing pane has 10 vp padding on each side.
export function viewerSlots(width: number, height: number, hinge: Hinge): number {
  const space = width - hinge.right
  if (hinge.top ? height - hinge.bottom <= 245 : height < (width >= 720 ? 520 : 590)) return 0
  return Math.max(0, Math.min(7, Math.floor((space - 14) / 52)))
}
