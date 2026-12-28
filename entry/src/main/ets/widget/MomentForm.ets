import { Want } from '@kit.AbilityKit'
import { FormExtensionAbility, formBindingData, formInfo, formProvider } from '@kit.FormKit'
import { cardAspect, CardBinding, Picks } from './Picks'
import { CardSource } from './CardSource'

interface CardAction {
  action?: string
  current?: string
}

interface CardMessage extends CardAction {
  params?: CardAction
}

export default class MomentForm extends FormExtensionAbility {
  private previews: Map<string, boolean> = new Map()
  private initial: Map<string, CardBinding> = new Map()

  private filling?: CardSource

  // Run only on a real automatic card. Swipes, autoplay, manager previews and
  // manual-card callbacks never start network work.
  private refill(book: Picks, id: string): void {
    if (this.filling || this.previews.has(id) || !book.momentCard(id)) return
    const source = new CardSource(this.context.filesDir, this.context.cacheDir)
    this.filling = source
    book.refresh(source, (): boolean => this.filling === source).finally(() => {
      if (this.filling === source) this.filling = undefined
    })
  }

  private closeInitial(id: string): void {
    this.initial.get(id)?.close()
    this.initial.delete(id)
  }

  onAddForm(want: Want): formBindingData.FormBindingData {
    const book = new Picks(this.context.filesDir)
    const id = String(want.parameters?.[formInfo.FormParam.IDENTITY_KEY] ?? '')
    const name = want.parameters?.[formInfo.FormParam.NAME_KEY]
    const manual = name === 'HistoryCard'
    const location = want.parameters?.[formInfo.FormParam.FORM_LOCATION_KEY]
    const offDesktop = location !== undefined && Number(location) !== formInfo.FormLocation.DESKTOP
    if (want.parameters?.[formInfo.FormParam.TEMPORARY_KEY] === true || offDesktop ||
      (!manual && name !== 'MemoryCard')) {
      this.previews.set(id, manual)
    } else {
      this.previews.delete(id)
      const aspect = cardAspect(Number(want.parameters?.[formInfo.FormParam.DIMENSION_KEY]),
        Number(want.parameters?.[formInfo.FormParam.WIDTH_KEY]), Number(want.parameters?.[formInfo.FormParam.HEIGHT_KEY]))
      book.track(id, false, manual, aspect)
    }
    this.closeInitial(id)
    const built: CardBinding = book.openBinding(id, manual)
    this.initial.set(id, built)
    if (!this.previews.has(id) && built.missing.length) book.update(id, manual)
    this.refill(book, id)
    return built.data
  }

  onCastToNormalForm(id: string): void {
    this.closeInitial(id)
    const preview = this.previews.get(id)
    this.previews.delete(id)
    if (preview !== undefined) {
      const book = new Picks(this.context.filesDir)
      book.track(id, false, preview)
      book.update(id)
      this.refill(book, id)
    } else {
      // The card extension can have been re-created since the preview.
      this.onUpdateForm(id)
    }
  }

  onUpdateForm(id: string): void {
    this.closeInitial(id)
    if (!/^\d+$/.test(id)) return
    const root = this.context.filesDir
    const book = new Picks(root)
    if (this.previews.has(id) || book.registered(id)) {
      book.update(id, this.previews.get(id))
      this.refill(book, id)
      return
    }
    // An unknown ID must not turn a curated card into an automatic one.
    formProvider.getPublishedRunningFormInfoById(id).then((info: formInfo.RunningFormInfo) => {
      if (info.formLocation !== undefined && info.formLocation !== formInfo.FormLocation.DESKTOP) return
      if (info.formId !== id || (info.formName !== 'HistoryCard' && info.formName !== 'MemoryCard')) return
      const current = new Picks(root)
      current.track(id, false, info.formName === 'HistoryCard', cardAspect(info.dimension))
      current.update(id)
      this.refill(current, id)
    }).catch(() => {})
  }

  onFormEvent(id: string, message: string): void {
    this.closeInitial(id)
    try {
      // MatePad API 24 wraps the card payload in a message event. Older
      // senders can supply the action parameters directly.
      const event = JSON.parse(message) as CardMessage
      const params = event.action === 'message' ? event.params : event
      if ((params?.action === 'next' || params?.action === 'batch' || params?.action === 'previous') && typeof params.current === 'string' &&
        /^(?:a\d+_)?[dsp]\d+$/.test(params.current)) {
        new Picks(this.context.filesDir).advance(id, params.current, params.action)
      }
    } catch (_) {}
  }

  onRemoveForm(id: string): void {
    this.closeInitial(id)
    this.previews.delete(id)
    new Picks(this.context.filesDir).track(id, true)
  }

  onStop(): void {
    this.filling?.close()
    this.filling = undefined
    for (const id of Array.from(this.initial.keys())) {
      this.closeInitial(id)
    }
  }
}
