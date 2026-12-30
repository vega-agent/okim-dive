'use client'

import { useRef, useState } from 'react'
import { BOOKING_NOTE_LIMIT, ITEMS, SIZES, equipmentFromProfile, type Equipment, type CheckoutGearDraft } from '@/lib/diver-equipment'
import { EquipmentNotices } from './equipment-editor'

const presets = ['own', 'rent', 'none'] as const
type Choice = (typeof presets)[number]
type Props = {
  profile: unknown
  initial?: CheckoutGearDraft
  locale: 'en' | 'zh'
  onChange: (value: CheckoutGearDraft) => void
}

function choices(choice: Choice): Equipment['choices'] {
  return Object.fromEntries(ITEMS.map(([id]) => [id, choice]))
}

function RentalSize({ id, value, update, zh }: {
  id: (typeof ITEMS)[number][0]
  value: Equipment
  update: (change: Partial<Equipment>) => void
  zh: boolean
}) {
  const unsure = zh ? '不确定' : 'Unsure'
  if (id === 'wetsuit' || id === 'bcd') {
    const label = id === 'bcd'
      ? (zh ? 'BCD 大致尺码' : 'Approximate BCD size')
      : (zh ? '湿衣大致尺码' : 'Approximate wetsuit size')
    return (
      <div className="gear-size">
        <select aria-label={label} value={value[id]} onChange={e => update({ [id]: e.target.value })}>
          {SIZES.map(size => (
            <option key={size} value={size}>
              {size === 'Unsure' ? unsure : zh && size === 'Other' ? '其他' : size}
            </option>
          ))}
        </select>
      </div>
    )
  }
  if (id !== 'fins' && id !== 'boots') return null
  // The booking has one footwear size. Keep the input on the first rented pair.
  if (id === 'boots' && value.choices.fins === 'rent') {
    return <span className="gear-same-size">{zh ? '同脚蹼尺码' : 'Same as fins'}</span>
  }
  return (
    <div className="gear-size gear-footwear">
      <input
        aria-label={zh ? '鞋码' : 'Footwear size'}
        inputMode="decimal"
        pattern="[0-9]{1,2}([.]5)?"
        title={zh ? '请填写数字，如 42 或 8.5。不确定可留空。' : 'Use a number such as 42 or 8.5, or leave blank if unsure.'}
        placeholder={unsure}
        value={value.footwear === 'Unsure' ? '' : value.footwear}
        onChange={e => update({ footwear: e.target.value || 'Unsure' })}
      />
      <select
        aria-label={zh ? '鞋码标准' : 'Shoe size system'}
        value={value.footwearUnit}
        onChange={e => update({ footwearUnit: e.target.value })}
      >
        {['EU', 'UK', 'US'].map(unit => <option key={unit}>{unit}</option>)}
      </select>
    </div>
  )
}

export default function CheckoutEquipment({ profile, initial, locale, onChange }: Props) {
  const zh = locale === 'zh'
  const firstItem = useRef<HTMLButtonElement>(null)
  const saved = profile ? equipmentFromProfile(profile) : undefined
  const [draft, setDraft] = useState<CheckoutGearDraft | undefined>(
    () => initial ?? (saved ? { value: saved } : undefined),
  )
  const value = draft?.value ?? { ...equipmentFromProfile(null), choices: choices('none') }
  // An untouched checklist still needs an answer. Explicitly clearing it is a valid answer.
  const preset = draft && presets.find(choice => ITEMS.every(([id]) => value.choices[id] === choice))
  const custom = draft?.custom
  const actions = [
    ['own', zh ? '自带' : 'Bring'],
    ['rent', zh ? '租用' : 'Rent'],
  ] as const
  const needsSize = ['fins', 'boots', 'wetsuit', 'bcd'].some(id => value.choices[id] === 'rent')
  const headings = (
    <>
      {needsSize && <span className="gear-size-heading" aria-hidden="true">{zh ? '尺码' : 'Size'}</span>}
      {actions.map(([choice, label]) => <span key={choice} aria-hidden="true">{label}</span>)}
    </>
  )

  function save(next: CheckoutGearDraft) {
    setDraft(next)
    onChange(next)
  }

  function update(change: Partial<Equipment>) {
    if (draft) save({ ...draft, value: { ...value, ...change } })
  }

  function chooseAll(choice: Choice) {
    // Keep the last individual choices even across successive bulk actions and Back.
    save({ value: { ...value, choices: choices(choice) }, custom: preset ? custom : draft?.value.choices })
  }

  function toggle(id: string, choice: 'own' | 'rent') {
    const next = value.choices[id] === choice ? 'none' : choice
    save({ value: { ...value, choices: { ...value.choices, [id]: next } } })
  }

  const rental = Object.values(value.choices).includes('rent')
  const note = [value.fitNote, value.otherNote].filter(Boolean).join('\n')
  // Keep edits for switching back, but submit only relevant sizing information.
  const submitted = {
    ...value,
    footwear: value.choices.fins === 'rent' || value.choices.boots === 'rent' ? value.footwear : 'Unsure',
    wetsuit: value.choices.wetsuit === 'rent' ? value.wetsuit : 'Unsure',
    bcd: value.choices.bcd === 'rent' ? value.bcd : 'Unsure',
    fitNote: '',
    otherNote: note,
  }
  return (
    <fieldset className="checkout-gear" id="equipment">
      <legend>{zh ? '潜水装备' : 'Dive equipment'} *</legend>
      <div className="gear-plans">
        {presets.map((option, index) => (
          <label key={option}>
            <input
              name="gearPlan"
              type="radio"
              required={!draft}
              value={option}
              checked={preset === option}
              onChange={() => chooseAll(option)}
            />
            {(zh ? ['全部自带', '全部租用', '全部清除'] : ['Bring all', 'Rent all', 'Remove all'])[index]}
          </label>
        ))}
      </div>
      <div className="gear-items">
        <div className="gear-head">
          <div>
            {custom ? (
              <button
                type="button"
                className="gear-reset"
                onClick={() => {
                  save({ value: { ...value, choices: custom } })
                  firstItem.current?.focus()
                }}
              >
                {zh ? '恢复逐件选择' : 'Restore choices'}
              </button>
            ) : (
              <span className="gear-help">{zh ? '再次点按可取消' : 'Tap again to clear'}</span>
            )}
            {headings}
          </div>
          <div>{headings}</div>
        </div>
        {ITEMS.map(([id, en, cn], index) => (
          <div className="gear-item" key={id} data-item={id}>
            <div className="gear-switch" data-choice={value.choices[id]}>
              {actions.map(([choice, label]) => (
                <button
                  key={choice}
                  ref={index === 0 && choice === 'own' ? firstItem : undefined}
                  type="button"
                  aria-label={zh ? label + cn : label + ' ' + en}
                  aria-pressed={value.choices[id] === choice}
                  onClick={() => toggle(id, choice)}
                />
              ))}
              <svg aria-hidden="true" viewBox="0 0 28 28">
                <circle cx="14" cy="14" r="13" />
                <path
                  d={value.choices[id] === 'none' ? 'M10 14h8' : 'M8.5 14l3.5 3.5 7.5-7.5'}
                  fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="gear-details">
              <span>{zh ? cn : en}</span>
              {value.choices[id] === 'rent' && <RentalSize id={id} value={value} update={update} zh={zh} />}
            </div>
          </div>
        ))}
      </div>
      {saved && (
        <button className="gear-reset" type="button" onClick={() => save({ value: saved })}>
          {zh ? '恢复个人资料中的装备设置' : 'Restore saved equipment'}
        </button>
      )}
      {draft && (
        <>
          <input type="hidden" name="equipment" value={JSON.stringify(submitted)} />
          <label className="gear-note">
            {zh ? '备注（选填）' : 'Note (optional)'}
            <textarea
              rows={2}
              maxLength={BOOKING_NOTE_LIMIT}
              placeholder={zh ? '例如，脚较宽，需要宽版脚蹼。' : 'For example, I need fins for wide feet.'}
              value={note}
              onChange={e => update({ fitNote: '', otherNote: e.target.value })}
            />
          </label>
          {rental && (
            <div className="gear-notices">
              <EquipmentNotices locale={locale} />
            </div>
          )}
        </>
      )}
    </fieldset>
  )
}
