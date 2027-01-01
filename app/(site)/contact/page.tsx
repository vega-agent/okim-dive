// M3: the form submits via server action to the inquiries table.
import { publicMetadata } from '@/lib/public-metadata'
import SiteFooter from '@/components/site-footer'
import { getContactTripOptions } from '@/lib/contact-trips'
import { isStaticContactInterest } from '@/lib/contact-options'
import { tiomanEnquiryInterest } from '@/lib/trip-sales'
import { readPublicWhatsApp, socialLinks } from '@/lib/public-contact'
import ContactForm from '@/components/contact-form'

export const dynamic = 'force-dynamic'

export const metadata = publicMetadata('contact', {
  title: 'Contact - Okim Dive',
  description: 'Tell us where you are in your diving journey. Ask about courses, Tioman diving, or an organised trip with Okim Dive.',
})

export default async function ContactPage({searchParams: searchParamsPromise}: {searchParams: Promise<{interest?: string | string[]}>}) {
  const [searchParams, trips, whatsapp] = await Promise.all([searchParamsPromise, getContactTripOptions(), readPublicWhatsApp()])
  const requested = typeof searchParams.interest === 'string' ? searchParams.interest : ''
  const interest = isStaticContactInterest(requested) || trips?.some(trip => trip.value === requested) ? requested : ''
  const withdrawn = trips !== null && !interest && (requested.startsWith('trip:') || requested === tiomanEnquiryInterest)

  const methods = [
    ...(whatsapp ? [{ title: 'WhatsApp', icon: '💬', href: 'https://wa.me/' + whatsapp.slice(1), detail: whatsapp }] : []),
    { title: 'Instagram', icon: '📸', href: socialLinks.instagram, detail: '@okim_dive' },
    { title: 'Facebook', icon: '👥', href: socialLinks.facebook, detail: 'View Page' },
    { title: 'XiaoHongShu', icon: '📕', href: socialLinks.xiaohongshu, detail: 'View Page' },
  ]

  return (
    <>
      {/* Hero Section */}
      <section className="page-hero contact-hero">
        <div className="hero-bg"></div>
        <div className="hero-content">
          <h1 className="hero-title">Contact Us</h1>
          <p className="hero-subtitle">Tell us where you are in your diving journey.</p>
        </div>
      </section>

      <main className="ocean-journey">
        {/* Contact Form */}
        <section className="contact-form-section">
          <div className="container">
            <div className="form-content">
              <div className="watercolor-decoration bottom-right"></div>
              <h2 className="section-title">Send Us a Message</h2>
              <p className="form-intro">Tell us about your experience, what you would like to learn or explore, and the dates you have in mind. We will help you understand the next step.</p>
              <ContactForm key={requested} initialInterest={interest} trips={trips} withdrawn={withdrawn} />
            </div>
          </div>
        </section>

        {/* Contact Methods */}
        <section className="contact-methods">
          <div className="container">
            <h2 className="section-title">Other Ways to Reach Us</h2>
            <div className="methods-grid">
              {methods.map(({ title, icon, href, detail }) => (
                <a key={title} className="method-card card-link" href={href} target="_blank" rel="noopener noreferrer">
                  <span className="method-icon" aria-hidden="true">{icon}</span>
                  <h3>{title}</h3>
                  <span className="method-info">{detail}</span>
                  <span className="card-link-arrow" aria-hidden="true">↗</span>
                </a>
              ))}
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  )
}