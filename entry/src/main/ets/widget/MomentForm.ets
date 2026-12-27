import { Want } from '@kit.AbilityKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { FormExtensionAbility, formBindingData, formInfo, formProvider } from '@kit.FormKit'
import { CardBinding, Picks } from './Picks'

interface CardAction {
  action?: string
  current?: string
}

interface CardMessage extends CardAction {
  params?: CardAction
}

export default class MomentForm extends FormExtensionAbility {
  private previews: Map<string, boolean> = new Map()
  private addFds: Map<string, fs.File> = new Map()

  private closeAddFd(id: string): void {
    const opened = this.addFds.get(id)
    if (!opened) return
    this.addFds.delete(id)
    try { fs.closeSync(opened) } catch (_) {}
  }

  onAddForm(want: Want): formBindingData.FormBindingData {
    const book = new Picks(this.context.filesDir)
    const id = String(want.parameters?.[formInfo.FormParam.IDENTITY_KEY] ?? '')
    const history = want.parameters?.[formInfo.FormParam.NAME_KEY] === 'HistoryCard'
    if (want.parameters?.[formInfo.FormParam.TEMPORARY_KEY] === true) {
      this.previews.set(id, history)
    } else {
      this.previews.delete(id)
      book.track(id, false, history)
    }
    this.closeAddFd(id)
    const built: CardBinding = book.openBinding(id, history)
    if (built.file) this.addFds.set(id, built.file)
    return built.data
  }

  onCastToNormalForm(id: string): void {
    this.closeAddFd(id)
    const preview = this.previews.get(id)
    this.previews.delete(id)
    if (preview !== undefined) {
      const book = new Picks(this.context.filesDir)
      book.track(id, false, preview)
      book.update(id)
    } else {
      // The card extension can have been re-created since the preview.
      this.onUpdateForm(id)
    }
  }

  onUpdateForm(id: string): void {
    this.closeAddFd(id)
    if (!/^\d+$/.test(id)) return
    const root = this.context.filesDir
    const book = new Picks(root)
    if (this.previews.has(id) || book.registered(id)) {
      book.update(id, this.previews.get(id))
      return
    }
    // Do not guess the type of an unknown card. In particular an anniversary
    // card must never silently turn into a general recommendation card.
    formProvider.getPublishedRunningFormInfoById(id).then((info: formInfo.RunningFormInfo) => {
      if (info.formId !== id || (info.formName !== 'HistoryCard' && info.formName !== 'MemoryCard')) return
      const current = new Picks(root)
      current.track(id, false, info.formName === 'HistoryCard')
      current.update(id)
    }).catch(() => {})
  }

  onFormEvent(id: string, message: string): void {
    this.closeAddFd(id)
    try {
      // MatePad API 24 wraps the button payload in a message event. Older
      // senders can supply the action parameters directly.
      const event = JSON.parse(message) as CardMessage
      const params = event.action === 'message' ? event.params : event
      if (params?.action === 'next' && typeof params.current === 'string' && /^[dsp]\d+$/.test(params.current)) {
        new Picks(this.context.filesDir).next(id, params.current)
      }
    } catch (_) {}
  }

  onRemoveForm(id: string): void {
    this.closeAddFd(id)
    this.previews.delete(id)
    new Picks(this.context.filesDir).track(id, true)
  }

  onStop(): void {
    for (const id of Array.from(this.addFds.keys())) {
      this.closeAddFd(id)
    }
  }
}
