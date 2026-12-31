import { LengthMetrics } from '@kit.ArkUI'
import {
  fieldsForManifest,
  MomentCoords,
  MomentField,
  MomentKind,
  MomentManifest,
  MomentMilestone,
  momentOptionEmoji,
  momentOptionLabel,
  MomentPayload,
  setMomentPayloadValue,
  validCoords
} from '../core/MomentModel'

interface NumberUnitValue {
  value: number
  unit: string
}

interface GeoFieldValue {
  lat: number
  lng: number
  place_name?: string
}

@Component
export struct MomentChip {
  @Prop label: string = ''
  @Prop selected: boolean = false
  @Prop removable: boolean = false
  tap: () => void = () => {}

  build() {
    Row({ space: 5 }) {
      Text(this.label)
        .fontSize(14)
        .fontWeight(this.selected ? FontWeight.Medium : FontWeight.Regular)
        .fontColor(this.selected ? $r('app.color.brand_text') : $r('app.color.text_primary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis })
        .flexShrink(1)
      if (this.removable) {
        SymbolGlyph($r('sys.symbol.xmark')).fontSize('14vp').fontColor([$r('app.color.icon_accent')])
      }
    }
    .padding({ left: 12, right: 12 })
    .constraintSize({ minHeight: 38, maxWidth: '100%' })
    .borderRadius(12)
    .backgroundColor(this.selected ? $r('app.color.bg_chip_active') : $r('app.color.bg_input'))
    .border({ width: 1, color: this.selected ? $r('app.color.brand_accent') : Color.Transparent })
    .accessibilityText((this.removable ? '移除 ' : this.selected ? '已选 ' : '') + this.label)
    .onClick(this.tap)
  }
}

@Component
export struct MomentTemplateForm {
  @Prop manifest: MomentManifest = {}
  @Prop kind: string = 'standard'
  @Prop data: MomentPayload = {}
  @Prop photoCoords: MomentCoords | undefined = undefined
  @Prop photoPlaceName: string = ''
  onChangeKind: (kind: string) => void = () => {}
  onChangeData: (data: MomentPayload) => void = () => {}
  @State private manualLat: string = ''
  @State private manualLng: string = ''

  private setField(key: string, value?: Object): void {
    this.onChangeData(setMomentPayloadValue(this.data, key, value))
  }

  private toggleOption(key: string, option: string): void {
    this.setField(key, this.data[key] === option ? undefined : option)
  }

  private unitOf(field: MomentField): string {
    const item = this.data[field.key] as NumberUnitValue | undefined
    return item?.unit ?? field.options?.[0] ?? ''
  }

  private numberValueOf(field: MomentField): string {
    const item = this.data[field.key] as NumberUnitValue | undefined
    return item && Number.isFinite(item.value) ? String(item.value) : ''
  }

  private geoLabel(key: string): string {
    const item = this.data[key] as GeoFieldValue | undefined
    return item ? item.lat.toFixed(4) + ', ' + item.lng.toFixed(4) : ''
  }

  private pickDateFor(field: MomentField): void {
    const existing = String(this.data[field.key] ?? '')
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(existing) ? new Date(existing + 'T12:00:00') : new Date()
    this.getUIContext().showDatePickerDialog({
      selected: Number.isFinite(parsed.getTime()) ? parsed : new Date(),
      start: new Date(1900, 0, 1),
      end: new Date(2100, 11, 31),
      onDateAccept: (d: Date) => {
        const y = String(d.getFullYear())
        const m = String(d.getMonth() + 1).padStart(2, '0')
        const day = String(d.getDate()).padStart(2, '0')
        this.setField(field.key, y + '-' + m + '-' + day)
      }
    })
  }

  private milestoneLabel(entry: MomentMilestone): string {
    const emoji = momentOptionEmoji(entry.icon || '')
    return emoji ? emoji + ' ' + entry.label : entry.label
  }

  @Builder
  geoField(field: MomentField) {
    Column({ space: 8 }) {
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
        if (validCoords(this.photoCoords)) {
          MomentChip({
            label: '使用照片坐标',
            selected: false,
            tap: () => {
              if (!this.photoCoords) return
              const current = this.data[field.key] as GeoFieldValue | undefined
              const next: GeoFieldValue = {
                lat: this.photoCoords.lat,
                lng: this.photoCoords.lng,
                place_name: current?.place_name || this.photoPlaceName || undefined
              }
              this.setField(field.key, next)
            }
          })
        }
        if (this.data[field.key]) {
          MomentChip({
            label: '移除位置',
            removable: true,
            tap: () => { this.setField(field.key) }
          })
        }
      }
      if (this.data[field.key]) {
        Text('坐标：' + this.geoLabel(field.key)).fontSize(12).fontColor($r('app.color.text_muted'))
        TextInput({
          text: (this.data[field.key] as GeoFieldValue)?.place_name ?? '',
          placeholder: '地点名称（选填）'
        })
          .height(44).fontSize(15).fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
          .caretColor($r('app.color.brand_accent')).borderRadius(10)
          .onChange((text: string) => {
            const current = this.data[field.key] as GeoFieldValue | undefined
            if (!current) return
            const nextName = text.trim() ? text : undefined
            if ((current.place_name ?? undefined) === nextName) return
            const next: GeoFieldValue = { lat: current.lat, lng: current.lng, place_name: nextName }
            this.setField(field.key, next)
          })
      } else {
        Row({ space: 8 }) {
          TextInput({ text: this.manualLat, placeholder: '纬度（如 30.259）' })
            .layoutWeight(1).height(42).fontSize(14).type(InputType.NUMBER_DECIMAL)
            .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
            .backgroundColor($r('app.color.bg_input')).borderRadius(10)
            .onChange((v: string) => { this.manualLat = v })
          TextInput({ text: this.manualLng, placeholder: '经度（如 120.155）' })
            .layoutWeight(1).height(42).fontSize(14).type(InputType.NUMBER_DECIMAL)
            .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
            .backgroundColor($r('app.color.bg_input')).borderRadius(10)
            .onChange((v: string) => { this.manualLng = v })
          Button('填入').height(42).fontSize(13)
            .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
            .onClick(() => {
              const lat = Number(this.manualLat.trim())
              const lng = Number(this.manualLng.trim())
              if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 &&
                (lat !== 0 || lng !== 0)) {
                const next: GeoFieldValue = { lat: lat, lng: lng }
                this.setField(field.key, next)
                this.manualLat = ''
                this.manualLng = ''
              }
            })
        }.width('100%')
        Text(validCoords(this.photoCoords) ? '可一键填入所选照片的 GPS 坐标，或手动填写经纬度用于足迹地图。' :
          '所选照片不含 GPS 坐标；如需足迹地图可手动填写经纬度，否则留空。')
          .fontSize(12).lineHeight(18).fontColor($r('app.color.text_muted'))
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  @Builder
  numberUnitField(field: MomentField) {
    Row({ space: 8 }) {
      TextInput({ text: this.numberValueOf(field), placeholder: '数值' })
        .layoutWeight(1).height(44).fontSize(15).type(InputType.NUMBER_DECIMAL)
        .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
        .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent')).borderRadius(10)
        .onChange((text: string) => {
          const val = Number(text)
          const item: NumberUnitValue = { value: val, unit: this.unitOf(field) || 'cm' }
          this.setField(field.key, text.trim() && Number.isFinite(val) ? item : undefined)
        })
      TextInput({ text: this.unitOf(field), placeholder: '单位' })
        .width(92).height(44).fontSize(15)
        .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
        .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent')).borderRadius(10)
        .onChange((text: string) => {
          const num = Number(this.numberValueOf(field))
          if (this.numberValueOf(field) && Number.isFinite(num)) {
            const item: NumberUnitValue = { value: num, unit: text.trim() }
            this.setField(field.key, item)
          }
        })
    }.width('100%')
  }

  @Builder
  renderField(field: MomentField) {
    Column({ space: 8 }) {
      Text(field.label).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
      if (field.type === 'catalog') {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          ForEach(this.manifest.milestoneCatalog ?? [], (entry: MomentMilestone) => {
            MomentChip({
              label: this.milestoneLabel(entry),
              selected: this.data[field.key] === entry.key,
              tap: () => { this.toggleOption(field.key, entry.key) }
            })
          }, (entry: MomentMilestone) => entry.key)
        }
      } else if (field.type === 'enum' || field.type === 'emoji-picker') {
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          ForEach(field.options ?? [], (option: string) => {
            MomentChip({
              label: momentOptionLabel(option),
              selected: this.data[field.key] === option,
              tap: () => { this.toggleOption(field.key, option) }
            })
          }, (option: string) => option)
        }
      } else if (field.type === 'geo') {
        this.geoField(field)
      } else if (field.type === 'number-unit') {
        this.numberUnitField(field)
      } else if (field.type === 'date') {
        Row({ space: 8 }) {
          TextInput({ text: String(this.data[field.key] ?? ''), placeholder: 'YYYY-MM-DD' })
            .layoutWeight(1).height(44).fontSize(15)
            .fontColor($r('app.color.text_primary')).placeholderColor($r('app.color.text_muted'))
            .backgroundColor($r('app.color.bg_input')).caretColor($r('app.color.brand_accent')).borderRadius(10)
            .onChange((text: string) => { this.setField(field.key, text.trim() ? text.trim() : undefined) })
          Button('选择日期').height(44).fontSize(13)
            .backgroundColor($r('app.color.bg_chip')).fontColor($r('app.color.brand_text'))
            .onClick(() => this.pickDateFor(field))
        }.width('100%')
      } else {
        TextInput({ text: String(this.data[field.key] ?? ''), placeholder: field.label })
          .type(field.type === 'number' ? InputType.NUMBER_DECIMAL : InputType.Normal)
          .height(44).fontSize(15).fontColor($r('app.color.text_primary'))
          .placeholderColor($r('app.color.text_muted')).backgroundColor($r('app.color.bg_input'))
          .caretColor($r('app.color.brand_accent')).borderRadius(10)
          .onChange((text: string) => {
            if (field.type === 'number') {
              const num = Number(text)
              this.setField(field.key, text.trim() && Number.isFinite(num) ? num : undefined)
            } else {
              this.setField(field.key, text ? text : undefined)
            }
          })
      }
    }.width('100%').alignItems(HorizontalAlign.Start)
  }

  build() {
    Column({ space: 12 }) {
      if (this.manifest.kinds && this.manifest.kinds.length > 0) {
        Text('记录类型').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.text_primary'))
        Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
          MomentChip({
            label: '普通时刻',
            selected: this.kind === 'standard',
            tap: () => { if (this.kind !== 'standard') this.onChangeKind('standard') }
          })
          ForEach(this.manifest.kinds, (entry: MomentKind) => {
            MomentChip({
              label: entry.publisher?.label || entry.label,
              selected: this.kind === entry.key,
              tap: () => {
                this.onChangeKind(this.kind === entry.key ? 'standard' : entry.key)
              }
            })
          }, (entry: MomentKind) => entry.key)
        }
      }
      ForEach(fieldsForManifest(this.manifest, this.kind), (field: MomentField) => {
        this.renderField(field)
      }, (field: MomentField) => this.kind + ':' + field.key)
    }
    .width('100%').alignItems(HorizontalAlign.Start).padding(16)
    .backgroundColor($r('app.color.bg_surface')).borderRadius(16)
  }
}
