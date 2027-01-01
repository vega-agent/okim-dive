import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { publicMetadata } from '../../src/lib/public-metadata.ts'
import { openTiomanBrowserDb } from '../support/tioman-browser.mjs'

// A link crawler only sees the response. Do not execute scripts or follow redirects.
async function readHead(page, path, agent = 'WhatsApp/2.24') {
  const response = await page.request.get(path, { headers: { 'user-agent': agent }, maxRedirects: 0 })
  const html = (await response.text()).split('</head>')[0]
  const tags = await page.evaluate(source => {
    const { head } = new DOMParser().parseFromString(source, 'text/html')
    return Object.fromEntries([...head.querySelectorAll('meta, title, link[rel=canonical]')].map(el => [
      el.getAttribute('property') || el.name || el.rel || el.localName, el.content || el.href || el.textContent,
    ]))
  }, html)
  return { status: response.status(), ...tags }
}

function checkCard(tags, url) {
  expect(tags.status).toBe(200)
  expect(tags.title).toContain('Okim Dive')
  expect(tags.description).toMatch(/\S/)
  expect(tags.canonical).toBe(url)
  expect(tags['og:url']).toBe(url)
  expect(tags['og:type']).toBe('website')
  expect(tags['twitter:card']).toBe('summary_large_image')
  for (const kind of ['og', 'twitter']) {
    expect(tags[kind + ':title']).toBe(tags.title)
    expect(tags[kind + ':description']).toBe(tags.description)
    expect(tags[kind + ':image']).toBe(tags['og:image'])
    expect(tags[kind + ':image:alt']).toMatch(/\S/)
  }
}

function expectNoCard(tags) {
  expect(tags.status).toBeLessThan(500)
  expect(Object.keys(tags).filter(key => /^(canonical$|og:|twitter:)/.test(key))).toEqual([])
}

test('absolute URLs require an explicit origin and never use a hosted loopback address', () => {
  const copy = { title: 'Test', description: 'Test' }
  const { OKIM_PUBLIC_ORIGIN, VERCEL } = process.env
  try {
    process.env.VERCEL = '1'
    for (const value of ['', 'invalid', 'http://localhost:3100', 'http://example.org',
      'https://example.org/path', 'https://example.org/?test', 'https://user@example.org']) {
      process.env.OKIM_PUBLIC_ORIGIN = value
      const meta = publicMetadata('about', copy)
      expect(meta.alternates).toBeUndefined()
      expect(meta.openGraph.url).toBeUndefined()
      expect(meta.openGraph.images).toBeUndefined()
      expect(meta.twitter.images).toBeUndefined()
    }
    process.env.OKIM_PUBLIC_ORIGIN = 'https://example.org/'
    const meta = publicMetadata('about', copy)
    expect(meta.alternates.canonical).toBe('https://example.org/about')
    expect(meta.openGraph.images[0].url).toBe('https://example.org/share/about.jpg')
  } finally {
    for (const [key, value] of Object.entries({ OKIM_PUBLIC_ORIGIN, VERCEL })) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('public pages have clean URLs and readable images before hydration', async ({ page, baseURL }) => {
  for (const path of ['/', '/about', '/courses', '/trips', '/contact']) {
    const tags = await readHead(page, path + '?interest=course-open-water&utm_source=test')
    checkCard(tags, new URL(path, baseURL).href)
    const image = new URL(tags['og:image'])
    expect(image.origin).toBe(baseURL)
    expect(image.pathname).toBe('/share/' + (path.slice(1) || 'home') + '.jpg')
    const response = await page.request.get(image.href)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toBe('image/jpeg')
    const info = await sharp(await response.body()).metadata()
    expect([info.width, info.height]).toEqual([1200, 630])
    expect(tags['og:image:width']).toBe('1200')
    expect(tags['og:image:height']).toBe('630')
  }
  expect((await page.request.get('/share/unknown.jpg')).status()).toBe(404)
})

test('trip previews follow publication, edits, empty summaries and sample status', async ({ page, baseURL }) => {
  const pool = await openTiomanBrowserDb()
  const id = 'share-' + randomUUID()
  console.log('Metadata fixture', id)
  const path = '/trips/' + id
  try {
    await pool.query(`insert into trips (id,slug,published,status,title_en,title_zh,summary_en,price_amount,deposit_value)
      values ($1,$1,true,'open','Reef & Bay','珊瑚湾','Watch the reef at dusk.',0,0)`, [id])
    const tags = await readHead(page, path + '?interest=registered', 'facebookexternalhit/1.1')
    checkCard(tags, baseURL + path)
    expect(tags.title).toBe('Reef & Bay - Okim Dive')
    expect(tags.description).toBe('Watch the reef at dusk.')
    expect(tags['og:image']).toBe((await readHead(page, '/trips'))['og:image'])
    await page.addInitScript(() => localStorage.setItem('okim-language', 'zh'))
    await page.goto(path)
    await expect(page).toHaveTitle('珊瑚湾 - Okim Dive')
    await page.locator('.lang-toggle').click()
    await expect(page).toHaveTitle('Reef & Bay - Okim Dive')
    await pool.query("update trips set title_en='Moon Reef', summary_en='   ' where id=$1", [id])
    const edited = await readHead(page, path, 'Twitterbot/1.0')
    checkCard(edited, baseURL + path)
    expect(edited.title).toBe('Moon Reef - Okim Dive')
    expect(edited.description).not.toBe(tags.description)
    await pool.query("update trips set sample=true, summary_en='Demo copy' where id=$1", [id])
    const sample = await readHead(page, path)
    expectNoCard(sample)
    expect(sample.robots).toContain('noindex')
    expect(JSON.stringify(sample)).not.toMatch(/Moon Reef|Demo copy/)
    await pool.query('update trips set published=false, sample=false where id=$1', [id])
    const withdrawn = await readHead(page, path)
    expect(withdrawn.status).toBe(404)
    expectNoCard(withdrawn)
    await pool.query("update trips set published=true, sales_mode='historical_demo' where id=$1", [id])
    const historical = await readHead(page, path)
    expect(historical.status).toBe(404)
    expectNoCard(historical)
    for (const status of ['completed', 'cancelled', 'draft']) {
      await pool.query("update trips set status=$2, sales_mode='scheduled' where id=$1", [id, status])
      for (const url of [path, '/book/' + id]) {
        const unavailable = await readHead(page, url)
        expect(unavailable.status).toBe(404)
        expectNoCard(unavailable)
        expect(unavailable.robots).toContain('noindex')
        expect(JSON.stringify(unavailable)).not.toMatch(/Moon Reef|珊瑚湾|Demo copy/)
      }
    }
  } finally {
    try { await pool.query('delete from trips where id=$1', [id]) } finally { await pool.end() }
  }
})

test('public preview metadata does not propagate to private routes', async ({ page }) => {
  for (const path of ['/book/no-trip', '/myokim', '/myokim/join/invalid', '/tioman/roster', '/portal', '/invoice/invalid', '/receipt/invalid']) {
    const tags = await readHead(page, path)
    expectNoCard(tags)
    if (path.includes('join') || path.includes('roster')) expect(tags.robots).toMatch(/noindex, nofollow/)
  }
})

test('saved Chinese preference and navigation keep the tab title in sync', async ({ page, baseURL }) => {
  await page.addInitScript(() => localStorage.setItem('okim-language', 'zh'))
  await page.goto('/courses')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page).toHaveTitle('潜水课程 - Okim Dive')
  for (const [path, title] of [['/contact', '联系方式'], ['/trips', '潜水旅行'], ['/courses', '潜水课程']]) {
    await page.locator(`.nav-menu a[href="${path}"]`).click()
    await expect(page).toHaveTitle(title + ' - Okim Dive')
    await expect(page.locator('head link[rel=canonical]')).toHaveAttribute('href', baseURL + path)
    await expect(page.locator('head meta[property="og:title"]')).toHaveAttribute('content', /^[^\u3400-\u9fff]+$/)
  }
  await page.locator('.lang-toggle').click()
  await expect(page).toHaveTitle('Dive Courses - Okim Dive')
  await expect(page.locator('main')).not.toContainText(/[\u3400-\u9fff]/)
})
