'use client'

// M2 port of scripts/site/site-motion.js — same reveal behavior,
// and scrolled-nav handling, with prefers-reduced-motion fallback preserved.
import { useEffect } from 'react'
import { usePathname } from 'next/navigation'

const courseRows = '.faq-topic > summary, .faq-item > summary, .course-pricing summary'
const motionTargets = `.card-link, ${courseRows}`

const revealSelectors = [
  '.hero-content',
  '.page-hero .hero-content',
  '.intro-content',
  '.section-title',
  '.feature-card',
  '.quick-link-card',
  '.course-card',
  '.journey-node',
  '.trip-card',
  '.card-link',
  '.process-step',
  '.form-content',
  '.trip-planning-note',
  // Home pilot (motion pass 2026-11-20): gentle rise for the journey sections.
  '.pilot-philosophy .pilot-reading',
  '.pilot-chooser h2',
  '.pilot-enquiry',
]

export default function SiteMotion() {
  const pathname = usePathname()

  useEffect(() => {
    document.documentElement.classList.add('motion-ready')

    function setupNavigation() {
      const navbar = document.querySelector('.navbar')
      if (!navbar) return () => {}
      const updateNav = () => {
        navbar.classList.toggle('is-scrolled', window.scrollY > 16)
        document.documentElement.style.setProperty('--nav-height', `${navbar.getBoundingClientRect().height}px`)
      }
      updateNav()
      window.addEventListener('scroll', updateNav, { passive: true })
      window.addEventListener('resize', updateNav, { passive: true })
      const resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(updateNav) : null
      resizeObserver?.observe(navbar)
      return () => {
        window.removeEventListener('scroll', updateNav)
        window.removeEventListener('resize', updateNav)
        resizeObserver?.disconnect()
      }
    }

    return setupNavigation()
  }, [])

  // Touch browsers may defer :active until release. Native links still own navigation.
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)')
    const events = new AbortController()
    const options = { signal: events.signal, passive: true }
    const targets = document.querySelectorAll<HTMLElement>(motionTargets)
    if (!targets.length) return
    targets.forEach(card => {
      const release = () => card.removeAttribute('data-pressed')
      card.addEventListener('pointerdown', event => {
        if (!event.isPrimary || event.pointerType !== 'touch') return
        const bounds = reduce.matches ? null : card.getBoundingClientRect()
        card.dataset.pressed = ''
        if (!bounds || !card.animate) return
        const ripple = document.createElement('span')
        ripple.className = 'touch-ripple'
        ripple.style.left = `${event.clientX - bounds.left}px`
        ripple.style.top = `${event.clientY - bounds.top}px`
        card.append(ripple)
        // Cleanup also runs when motion preferences change before the first frame.
        const wave = ripple.animate([
          { transform: 'translate(-50%, -50%) scale(.12)', opacity: 1 },
          { transform: 'translate(-50%, -50%) scale(1)', opacity: 0 },
        ], { duration: 400, easing: 'ease-out' })
        wave.onfinish = wave.oncancel = () => ripple.remove()
      }, options)
      card.addEventListener('pointerup', release, options)
      card.addEventListener('pointercancel', () => {
        release()
        card.querySelectorAll('.touch-ripple').forEach(ripple => ripple.remove())
      }, options)
      card.addEventListener('lostpointercapture', release, options)
    })
    return () => events.abort()
  }, [pathname])

  useEffect(() => {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

    // Home pilot (UI-Refactor port): the painted waterline gets a single bounded
    // crossing animation, cancelled if the visitor switches to reduced motion.
    // No continuous ambient animation. Section reveals run below as usual.
    let waterlineCleanup = () => {}
    if (document.querySelector('.home-pilot')) {
      const waterline = document.querySelector('.pilot-waterline') as HTMLElement | null
      if (waterline && !reduceMotion.matches && 'IntersectionObserver' in window) {
        let crossing: Animation | null = null
        const waterlineObserver = new IntersectionObserver((entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting || waterline.dataset.crossed) return
            waterline.dataset.crossed = 'true'
            crossing = waterline.animate([
              { opacity: .35, transform: 'translateY(-24px)' },
              { opacity: 1, transform: 'translateY(0)' },
            ], { duration: 900, easing: 'cubic-bezier(.2,.65,.3,1)', fill: 'forwards' })
            waterlineObserver.unobserve(waterline)
          })
        }, { threshold: 0 })
        waterlineObserver.observe(waterline)
        const onPreferenceChange = () => {
          if (!reduceMotion.matches) return
          crossing?.cancel()
          waterline.dataset.crossed = 'true'
        }
        if (typeof reduceMotion.addEventListener === 'function') {
          reduceMotion.addEventListener('change', onPreferenceChange)
        }
        waterlineCleanup = () => {
          waterlineObserver.disconnect()
          crossing?.cancel()
          if (typeof reduceMotion.removeEventListener === 'function') {
            reduceMotion.removeEventListener('change', onPreferenceChange)
          }
        }
      }
    }

    // Re-prepare reveals for newly mounted page content after client navigation.
    const elements = document.querySelectorAll(revealSelectors.join(','))
    elements.forEach((element, index) => {
      if (element.classList.contains('motion-reveal')) return
      element.classList.add('motion-reveal')
      if (element.matches('.feature-card, .quick-link-card, .course-card, .trip-card, .card-link')) {
        ;(element as HTMLElement).style.setProperty('--reveal-delay', `${Math.min(index % 4, 3) * 70}ms`)
      }
      if (reduceMotion.matches) element.classList.add('is-visible')
    })
    if (reduceMotion.matches || !('IntersectionObserver' in window)) {
      elements.forEach((element) => element.classList.add('is-visible'))
      return waterlineCleanup
    }
    const touch = window.matchMedia('(hover: none) and (pointer: coarse)')
    const compact = window.matchMedia('(max-width: 640px)')
    const observer = new IntersectionObserver((entries, currentObserver) => {
      let stagger = 0
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return
        const target = entry.target as HTMLElement
        const discover = touch.matches ? target.matches(motionTargets) : compact.matches && target.matches(courseRows)
        if (discover && !reduceMotion.matches) {
          target.style.setProperty('--cue-delay', `${stagger++ * 150}ms`)
          target.classList.add('touch-cue')
        }
        target.classList.add('is-visible')
        currentObserver.unobserve(entry.target)
      })
    }, { rootMargin: '0px 0px -10% 0px', threshold: 0.08 })
    elements.forEach((element) => {
      if (!element.classList.contains('is-visible')) observer.observe(element)
    })
    // Animate the document icon once without moving the checkout controls.
    document.querySelectorAll('.booking-policy').forEach(button => observer.observe(button))
    if (touch.matches || compact.matches) {
      document.querySelectorAll(courseRows).forEach(row => observer.observe(row))
    }
    const stopReveals = () => {
      if (!reduceMotion.matches) return
      observer.disconnect()
      elements.forEach(element => element.classList.add('is-visible'))
      document.querySelectorAll('.touch-cue').forEach(row => {
        row.classList.remove('touch-cue')
      })
      document.querySelectorAll('.touch-ripple').forEach(ripple => ripple.remove())
    }
    reduceMotion.addEventListener?.('change', stopReveals)
    return () => {
      reduceMotion.removeEventListener?.('change', stopReveals)
      waterlineCleanup()
      observer.disconnect()
    }
  }, [pathname])

  return null
}
