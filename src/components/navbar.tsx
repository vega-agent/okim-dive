'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

const links = [
  { href: '/', label: 'Home' },
  { href: '/about', label: 'About Us' },
  { href: '/courses', label: 'Courses' },
  { href: '/trips', label: 'Trips' },
  { href: '/contact', label: 'Contact' },
]

const shortcuts = [
  { href: '/', label: 'Home', path: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z' },
  { href: '/courses', label: 'Courses', path: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14' },
  { href: '/trips', label: 'Trips', path: 'M12 3v12M9 6 4 14h5ZM15 5l5 9h-5ZM2 17h20l-4 4H6Z' },
  { href: '/myokim', label: 'My Okim', path: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0Z' },
]
const secondary = links.filter(link => !shortcuts.some(item => item.href === link.href))

function Icon({ path }: { path: string }) {
  return <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={path} /></svg>
}

export default function Navbar() {
  const pathname = usePathname()
  const current = (href: string) => pathname === href || pathname.startsWith(href + '/')
  return (
    <>
      <nav className="navbar">
        <div className="nav-container">
          <Link href="/" className="nav-logo">
            <img src="/assets/brand/okim-dive-logo-transparent.webp" alt="OKIM Dive" className="logo-image" width={900} height={300} decoding="async" />
          </Link>
          <ul className="nav-menu" id="primary-navigation">
            {links.map((link) => (
              <li key={link.href}>
                <Link href={link.href} aria-current={pathname === link.href ? 'page' : undefined}
                  className={`nav-link${pathname === link.href ? ' active' : ''}`}>{link.label}</Link>
              </li>
            ))}
            <li>
              <Link href="/myokim" prefetch={false} aria-current={pathname === '/myokim' ? 'page' : undefined}
                className={`nav-link nav-link-my${pathname === '/myokim' ? ' active' : ''}`}>My Okim</Link>
            </li>
          </ul>
          <button className="lang-toggle" type="button" data-lang-toggle aria-pressed="false" aria-label="切换到简体中文">中文</button>
        </div>
      </nav>
      <nav className="mobile-nav" key={pathname}>
        {shortcuts.map(({ href, label, path }) => (
          <Link key={href} href={href} prefetch={false} aria-current={current(href) ? 'page' : undefined}>
            <Icon path={path} />
            {label}
          </Link>
        ))}
        <button type="button" popoverTarget="mobile-more" className={secondary.some(link => current(link.href)) ? 'active' : undefined}>
          <Icon path="M4 12h1M11.5 12h1M19 12h1" />
          More
        </button>
        <div id="mobile-more" popover="auto" onClick={event => event.currentTarget.hidePopover()}>
          {secondary.map(({ href, label }) => (
            <Link key={href} href={href} prefetch={false} aria-current={current(href) ? 'page' : undefined}>{label}</Link>
          ))}
        </div>
      </nav>
    </>
  )
}
