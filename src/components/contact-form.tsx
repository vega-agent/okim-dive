'use client'

import { useState } from 'react'
import { focusFormResult } from '@/lib/focus-form-result'
import { useRouter } from 'next/navigation'
import { submitInquiry, type InquiryResult } from '@/lib/contact-action'
import { useHistoryDraft } from '@/lib/use-history-draft'
import { isStaticContactInterest, courseOptions, type ContactTripOption } from '@/lib/contact-options'
import { useLocale, pick } from '@/lib/use-locale'

type ContactFormProps = {
  initialInterest: string
  trips: ContactTripOption[] | null
  withdrawn: boolean
}

export default function ContactForm({ initialInterest, trips, withdrawn }: ContactFormProps) {
  const router = useRouter()
  const locale = useLocale()
  const [interest, setInterest] = useState(initialInterest)
  const [withdrawnInterest, setWithdrawnInterest] = useState('')
  const [state, setState] = useState<'idle' | 'another' | InquiryResult['status']>(withdrawn ? 'withdrawn' : 'idle')
  const [pending, setPending] = useState(false)

  const draft = useHistoryDraft('contact', [
    'name', 'email', 'whatsapp', 'interest', 'dates', 'group_size', 'certification', 'message',
  ], ({ fields }) => {
    const choice = fields.interest
    if (isStaticContactInterest(choice) || trips?.some(trip => trip.value === choice)) {
      setInterest(choice)
      setState('idle')
    } else {
      setInterest('')
      if (choice && trips) setState('withdrawn')
    }
  })
  const saved = draft.initial?.fields

  const onSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const localeInput = form.elements.namedItem('locale') as HTMLInputElement
    localeInput.value = document.documentElement.lang === 'zh-CN' ? 'zh' : 'en'
    setPending(true)
    try {
      const result = await submitInquiry(new FormData(form))
      setState(result.status)
      if (result.status === 'success') {
        draft.discard()
        form.reset()
        setInterest('')
      }
      if (result.status === 'withdrawn') {
        draft.capture(form)
        setWithdrawnInterest(interest)
        setInterest('')
        router.refresh()
        form.querySelector('select')?.focus()
      }
    } catch {
      // Transport failure (offline/server unreachable) — same recovery path.
      setState('error')
    } finally {
      setPending(false)
    }
  }

  if (state === 'success') {
    return (
      <div className="form-success" role="status">
        <p ref={focusFormResult} tabIndex={-1}>Thank you. Your enquiry has been received — we will reply by email.</p>
        <button type="button" className="btn btn-primary" onClick={() => setState('another')}>Send another enquiry</button>
      </div>
    )
  }

  return (
    <form className="contact-form" method="post" onSubmit={onSubmit} onChange={event => draft.capture(event.currentTarget)}>
      <input type="hidden" name="locale" defaultValue="en" />
      <div className="form-group">
        <label htmlFor="name">Full Name *</label>
        <input autoFocus={state === 'another'} type="text" id="name" name="name" defaultValue={saved?.name} autoComplete="name" required />
      </div>
      <div className="form-group">
        <label htmlFor="email">Email Address *</label>
        <input type="email" id="email" name="email" defaultValue={saved?.email} autoComplete="email" required />
      </div>
      <div className="form-group">
        <label htmlFor="whatsapp">WhatsApp Number</label>
        <input type="tel" id="whatsapp" name="whatsapp" defaultValue={saved?.whatsapp} autoComplete="tel" />
      </div>
      <div className="form-group">
        <label htmlFor="interest">What are you interested in? *</label>
        <select id="interest" name="interest" required value={interest} onChange={event => {
          setInterest(event.target.value)
          if (state === 'withdrawn') setState('idle')
        }}>
          <option value="">Select an option</option>
          <optgroup label="Courses">
            {courseOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </optgroup>
          <optgroup label="Trips">
            {trips?.filter(trip => trip.value !== withdrawnInterest).map(trip => (
              <option data-locale-managed key={trip.value} value={trip.value}>
                {pick(locale, trip.titleEn, trip.titleZh || null)}
              </option>
            ))}
            <option value="trip-other">Other trip</option>
          </optgroup>
          <option value="not-sure">Not sure yet</option>
          <option value="general-question">General question</option>
        </select>
        {trips === null && (
          <p role="status">We couldn’t load the trip list. Choose “Other trip” to tell us which trip you have in mind.</p>
        )}
        {state === 'withdrawn' && (
          <p className="form-status form-status-error" role="alert">This trip is no longer listed. Please choose another option.</p>
        )}
      </div>
      <div className="form-group">
        <label htmlFor="dates">Preferred Date or Dates</label>
        <input type="text" id="dates" name="dates" defaultValue={saved?.dates} placeholder="For example, 12–16 October 2027" />
      </div>
      <div className="form-group">
        <label htmlFor="group-size">Number of Divers / Travellers</label>
        <input type="number" id="group-size" name="group_size" defaultValue={saved?.group_size} min={1} inputMode="numeric" />
      </div>
      <div className="form-group">
        <label htmlFor="certification">Certification Level</label>
        <input type="text" id="certification" name="certification" defaultValue={saved?.certification} placeholder="For example, Open Water Diver" />
      </div>
      <div className="form-group">
        <label htmlFor="message">Tell us a little more *</label>
        <textarea id="message" name="message" defaultValue={saved?.message} rows={5} required></textarea>
      </div>
      <div className="form-group form-consent">
        <label><input type="checkbox" name="consent" required /> I agree to Okim Dive using the information I provide to respond to this enquiry. *</label>
      </div>
      {state === 'error' && !pending && (
        <p className="form-status form-status-error" role="alert" ref={focusFormResult} tabIndex={-1}>Your enquiry could not be sent. Please try again, or contact us directly.</p>
      )}
      <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? 'Sending…' : 'Send Enquiry'}</button>
    </form>
  )
}