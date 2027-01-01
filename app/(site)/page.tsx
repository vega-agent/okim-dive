import { publicMetadata } from '@/lib/public-metadata'
import Image from 'next/image'
import Link from 'next/link'
import SiteFooter from '@/components/site-footer'

export const metadata = publicMetadata('home', {
  title: 'Okim Dive - Scuba Diving Adventures in Tioman',
  description: 'Scuba diving courses in Tioman and dive trips in Malaysia and beyond.',
})

// Keep reading and keyboard order aligned with the visible layout, even before hydration.
function Philosophy({ layout }: { layout: 'desktop' | 'mobile' }) {
  const titleId = `pilot-philosophy-${layout}`
  return (
    <section className={`pilot-philosophy philosophy-${layout}`} aria-labelledby={titleId}>
      <div className="pilot-reading">
        <h2 id={titleId}>
          {layout === 'desktop'
            ? <>Learn with care.<br />Explore with wonder.</>
            : 'Learn with care. Explore with wonder.'}
        </h2>
        <p>Look closer at the reefs, the light, and the life beneath the surface. With patient guidance and room for curiosity, there is always more to discover.</p>
        <Link className="pilot-text-link" href="/about">About Okim Dive <span aria-hidden="true">↗</span></Link>
      </div>
    </section>
  )
}

const paths = [
  { title: 'Learn', course: 'Open Water Diver', href: '/courses#open-water', art: '/assets/images/course-open-water.png',
    description: 'Start with the foundations and gain the skills you need to feel comfortable underwater.' },
  { title: 'Return', course: 'Scuba Refresher', href: '/courses#refresher', art: '/assets/images/course-scuba-refresher.png',
    description: 'Been away from diving? Rebuild your comfort and confidence with guidance at your own pace.' },
  { title: 'Explore', course: 'Dive Trips', href: '/trips', art: '/assets/backgrounds/generated/about-hero-watercolor.webp',
    description: 'Discover Tioman and the waters beyond.' },
]

export default function HomePage() {
  return (
    <>
      <div className="home-pilot">
        <main id="main-content">
          <section className="pilot-hero" aria-labelledby="pilot-title">
            <div className="pilot-hero-art" aria-hidden="true"></div>
            <div className="pilot-hero-copy">
              <h1 id="pilot-title">Explore the Ocean With Wonder</h1>
              <p>Join us for a dive, a trip, or the next step in your own journey beneath the surface.</p>
              <div className="pilot-actions">
                <Link href="/courses" className="pilot-button pilot-primary">Explore Courses</Link>
                <Link href="/trips" className="pilot-button pilot-secondary">View Trips</Link>
              </div>
            </div>
          </section>

          <div className="pilot-ocean">
            <div className="pilot-waterline" aria-hidden="true"></div>
            <Philosophy layout="desktop" />

            <section className="pilot-chooser" aria-labelledby="pilot-chooser-title">
              <h2 id="pilot-chooser-title">Find your next dive</h2>
              <div className="pilot-paths">
                {paths.map(path => (
                  <Link key={path.href} href={path.href} className="pilot-path card-link">
                    <Image src={path.art} alt="" width={74} height={74} />
                    <h3>{path.title}</h3>
                    <small>{path.course}</small>
                    <p>{path.description}</p>
                    <span className="card-link-arrow" aria-hidden="true">↗</span>
                  </Link>
                ))}
              </div>
            </section>

            <Philosophy layout="mobile" />

            <section className="pilot-enquiry" aria-labelledby="pilot-enquiry-title">
              <h2 id="pilot-enquiry-title">Where would you like to go next?</h2>
              <Link className="pilot-button pilot-primary" href="/contact?interest=not-sure">Talk to us about your next dive</Link>
            </section>
          </div>
        </main>
      </div>

      <SiteFooter />
    </>
  )
}