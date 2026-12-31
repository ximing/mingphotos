import { LengthMetrics } from '@kit.ArkUI'
import { MomentApi } from '../core/MomentApi'
import {
  buildCreateChainBody,
  chainPayloadFields,
  CreateChainBody,
  MOMENT_CHAIN_COLORS,
  MOMENT_CHAIN_ICONS,
  MOMENT_VISIBILITIES,
  MomentChain,
  momentColorHex,
  momentErrorText,
  MomentField,
  momentOptionLabel,
  MomentPayload,
  MomentTemplate,
  momentTemplateSymbol,
  momentVisibilityLabel,
  setMomentPayloadValue,
  sortTemplates
} from '../core/MomentModel'
import { MomentChip } from './MomentFields'

@Component
export struct MomentNewChainSheet {
  api?: MomentApi
  onClose: () => void = () => {}
  onCreated: (chain: MomentChain) => void = () => {}
  @State private name: string = ''
  @State private description: string = ''
  @State private chainVisibility: string = 'private'
  @State private color: string = ''
  @State private icon: string = ''
  @State private templates: MomentTemplate[] = []
  @State private selectedKey: string = 'daily'
  @State private payload: MomentPayload = {}
  @State private loading: boolean = true
  @State private saving: boolean = false
  @State private error: string = ''
  private alive: boolean = false

  aboutToAppear(): void {
    this.alive = true
    this.loadTemplates()
  }

  aboutToDisappear(): void {
    this.alive = false
  }

  private selectedTemplate(): MomentTemplate | undefined {
    return this.templates.find((t: MomentTemplate) => t.key === this.selectedKey)
  }

  private async loadTemplates(): Promise<void> {
    if (!this.api) {
      this.loading = false
      return
    }
    this.loading = true
    this.error = ''
    try {
      const list = await this.api.templates()
      if (!this.alive) return
      this.templates = sortTemplates(list)
      if (this.templates.length > 0 && !this.templates.some((t: MomentTemplate) => t.key === this.selectedKey)) {
        this.selectedKey = this.templates[0].key
      }
    } catch (e) {
      if (this.alive) this.error = momentErrorText(e as Error)
    } finally {
      if (this.alive) this.loading = false
    }
  }

  private selectTemplate(key: string): void {
    if (this.selectedKey === key) return
    this.selectedKey = key
    this.payload = {}
  }

  private pickDate(fieldKey: string): void {
    const existing = String(this.payload[fieldKey] ?? '')
    const initial = /^\d{4}-\d{2}-\d{2}$/.test(existing) ? new Date(existing + 'T12:00:00') : new Date()
    this.getUIContext().showDatePickerDialog({
      selected: Number.isFinite(initial.getTime()) ? initial : new Date(),
      start: new Date(1900, 0, 1),
      end: new Date(2100, 11, 31),
      onDateAccept: (d: Date) => {
        const formatted = String(d.getFullYear()) + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
          String(d.getDate()).padStart(2, '0')
        this.payload = setMomentPayloadValue(this.payload, fieldKey, formatted)
      }
    })
  }

  private async submit(): Promise<void> {
    if (this.saving || !this.api) return
    this.error = ''
    let body: CreateChainBody
    try {
      body = buildCreateChainBody(
        this.name,
        this.description,
        this.selectedKey,
        this.chainVisibility,
        this.color,
        this.icon,
        this.payload
      )
    } catch (e) {
      this.error = (e as Error).message || '请检查时光链信息'
      return
    }
    this.saving = true
    try {
      const created = await this.api.createChain(body)
      if (!this.alive) return
      this.onCreated(created)
    } catch (e) {
      if (this.alive) this.error = momentErrorText(e as Error)
    } finally {
      if (this.alive) this.saving = false
    }
  }

  @Builder
  chainMetaField(field: MomentField) {
    Column({ space: 6 }) {
      Text(field.label + '（选填）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      if (field.type === 'enum') {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          ForEach(field.options ?? [], (option: string) => {
            MomentChip({
              label: momentOptionLabel(option),
              selected: this.payload[field.key] === option,
              tap: () => {
                this.payload = setMomentPayloadValue(this.payload, field.key,
                  this.payload[field.key] === option ? undefined : option)
              }
            })
          }, (option: string) => option)
        }
      } else if (field.type === 'date') {
        Row({ space: 8 }) {
          TextInput({ text: String(this.payload[field.key] ?? ''), placeholder: 'YYYY-MM-DD' })
            .layoutWeight(1).height(44).fontSize(15).fontColor($r('app.color.text_primary'))
            .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
            .caretColor($r('app.color.brand_accent')).borderRadius(10)
            .onChange((text: string) => {
              this.payload = setMomentPayloadValue(this.payload, field.key, text.trim() ? text.trim() : undefined)
            })
          Button('选择日期').height(44).fontSize(13)
            .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
            .onClick(() => this.pickDate(field.key))
        }.width('100%')
      } else {
        TextInput({ text: String(this.payload[field.key] ?? ''), placeholder: field.label })
          .height(44).fontSize(15).fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
          .caretColor($r('app.color.brand_accent')).borderRadius(10)
          .onChange((text: string) => {
            this.payload = setMomentPayloadValue(this.payload, field.key, text.trim() ? text.trim() : undefined)
          })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column() {
      Row({ space: 12 }) {
        Button({ type: ButtonType.Circle }) {
          SymbolGlyph($r('sys.symbol.arrow_left')).fontSize('21vp').fontColor([$r('app.color.icon_accent')])
        }.width(40).height(40).backgroundColor($r('app.color.bg_chip')).accessibilityText('返回')
          .enabled(!this.saving).onClick(() => this.onClose())
        Text('新建时光链').fontSize(20).fontWeight(FontWeight.Bold)
          .fontColor($r('app.color.text_primary')).layoutWeight(1)
        Button(this.saving ? '创建中…' : '创建')
          .height(38).fontSize(14).fontWeight(FontWeight.Medium).padding({ left: 16, right: 16 })
          .backgroundColor($r('app.color.brand_accent')).fontColor($r('app.color.brand_on_accent'))
          .enabled(!this.saving).onClick(() => this.submit())
      }.width('100%').padding({ left: 16, right: 16, top: 10, bottom: 10 })

      Scroll() {
        Column({ space: 16 }) {
          if (this.error) {
            Text(this.error).fontSize(14).lineHeight(21).fontColor($r('app.color.error_text'))
              .width('100%').padding(12).borderRadius(12).backgroundColor($r('app.color.bg_surface'))
          }

          Column({ space: 12 }) {
            Text('名称').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).width('100%')
            TextInput({ text: this.name, placeholder: '例如：宝宝成长、全家旅行' })
              .maxLength(100).height(46).fontSize(15).fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
              .caretColor($r('app.color.brand_accent')).borderRadius(12)
              .onChange((v: string) => { this.name = v; this.error = '' })

            Text('简介（选填）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).width('100%')
            TextArea({ text: this.description, placeholder: '想在这条时光链里记录什么？' })
              .maxLength(2000).height(84).fontSize(15).fontColor($r('app.color.text_primary'))
              .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
              .caretColor($r('app.color.brand_accent')).borderRadius(12).padding(12)
              .onChange((v: string) => { this.description = v })
          }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))

          Column({ space: 10 }) {
            Row() {
              Column({ space: 2 }) {
                Text('选择模板').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.text_primary'))
                Text('创建后无法更换模板').fontSize(12).fontColor($r('app.color.text_muted'))
              }.alignItems(HorizontalAlign.Start).layoutWeight(1)
              if (!this.loading && this.templates.length === 0) {
                Button('重试').height(34).fontSize(13)
                  .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
                  .onClick(() => this.loadTemplates())
              }
            }.width('100%')

            if (this.loading) {
              LoadingProgress().width(28).height(28).color($r('app.color.icon_accent')).margin(12)
            } else if (this.templates.length === 0) {
              Text('暂未获取到模板列表，将默认使用「日常生活」模板。')
                .fontSize(13).fontColor($r('app.color.text_secondary')).width('100%')
            } else {
              Column({ space: 8 }) {
                ForEach(this.templates, (tpl: MomentTemplate) => {
                  Row({ space: 12 }) {
                    Text(momentTemplateSymbol(tpl.icon)).fontSize(22).width(34).textAlign(TextAlign.Center)
                    Column({ space: 3 }) {
                      Row({ space: 6 }) {
                        Text(tpl.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
                        if (tpl.scope === 'user') {
                          Text('自定义').fontSize(11).fontColor($r('app.color.brand_text'))
                            .padding({ left: 6, right: 6, top: 2, bottom: 2 })
                            .borderRadius(6).backgroundColor($r('app.color.bg_chip'))
                        }
                      }
                      if (tpl.description) {
                        Text(tpl.description).fontSize(12).lineHeight(18).fontColor($r('app.color.text_muted'))
                      }
                    }.layoutWeight(1).alignItems(HorizontalAlign.Start)
                    if (this.selectedKey === tpl.key) {
                      SymbolGlyph($r('sys.symbol.checkmark_circle_fill')).fontSize('20vp')
                        .fontColor([$r('app.color.icon_accent')])
                    }
                  }
                  .width('100%').padding(12).borderRadius(12)
                  .backgroundColor(this.selectedKey === tpl.key ? $r('app.color.bg_chip') : $r('app.color.bg_input'))
                  .border({ width: 1, color: this.selectedKey === tpl.key ? $r('app.color.brand_accent') : Color.Transparent })
                  .onClick(() => this.selectTemplate(tpl.key))
                }, (tpl: MomentTemplate) => tpl.key)
              }.width('100%')
            }
          }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))

          if (chainPayloadFields(this.selectedTemplate()?.manifest).length > 0) {
            Column({ space: 12 }) {
              Text('模板信息').fontSize(16).fontWeight(FontWeight.Bold)
                .fontColor($r('app.color.text_primary')).width('100%')
              ForEach(chainPayloadFields(this.selectedTemplate()?.manifest), (field: MomentField) => {
                this.chainMetaField(field)
              }, (field: MomentField) => this.selectedKey + ':' + field.key)
            }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
          }

          Column({ space: 12 }) {
            Text('可见性').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary')).width('100%')
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(MOMENT_VISIBILITIES, (vis: string) => {
                MomentChip({
                  label: momentVisibilityLabel(vis),
                  selected: this.chainVisibility === vis,
                  tap: () => { this.chainVisibility = vis }
                })
              }, (vis: string) => vis)
            }

            Text('外观颜色（选填）').fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary')).width('100%').margin({ top: 4 })
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(10) } }) {
              ForEach(MOMENT_CHAIN_COLORS, (col: string) => {
                Stack() {
                  Circle().width(32).height(32).fill(momentColorHex(col))
                  if (this.color === col) {
                    SymbolGlyph($r('sys.symbol.checkmark')).fontSize('15vp').fontColor([Color.White])
                  }
                }
                .width(38).height(38).borderRadius(19)
                .border({ width: this.color === col ? 2 : 0, color: $r('app.color.text_primary') })
                .onClick(() => { this.color = this.color === col ? '' : col })
              }, (col: string) => col)
            }

            Text('图标（选填）').fontSize(14).fontWeight(FontWeight.Medium)
              .fontColor($r('app.color.text_primary')).width('100%').margin({ top: 4 })
            Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
              ForEach(MOMENT_CHAIN_ICONS, (ic: string) => {
                MomentChip({
                  label: ic,
                  selected: this.icon === ic,
                  tap: () => { this.icon = this.icon === ic ? '' : ic }
                })
              }, (ic: string) => ic)
            }
          }.width('100%').padding(16).borderRadius(16).backgroundColor($r('app.color.bg_surface'))
        }
        .width('100%').constraintSize({ maxWidth: 640 }).padding({ left: 16, right: 16, top: 8, bottom: 32 })
        .enabled(!this.saving)
      }.layoutWeight(1).width('100%').align(Alignment.Top)
    }.width('100%').height('100%').backgroundColor($r('app.color.bg_page')).onClick(() => {
      try { this.getUIContext().getFocusController().clearFocus() } catch (_) {}
    })
  }
}
