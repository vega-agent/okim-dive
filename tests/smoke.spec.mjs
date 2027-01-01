import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';

// M2: smoke targets the migrated Next.js routes (were pages/*.html).
const routes = ['/', '/about', '/courses', '/trips', '/contact'];

test('retired gallery URLs return 404 without redirects', async ({ request }) => {
  // Next's local server does not apply Vercel redirects.
  const { redirects } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  for (const url of ['/gallery', '/gallery.html']) {
    expect(redirects.some(rule => rule.source === url || rule.destination === url)).toBe(false);
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status(), url).toBe(404);
  }
});

for (const route of routes) {
  test(`${route} loads without overflow or console errors`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });

    const response = await page.goto(route);
    expect(response?.status()).toBe(200);
    await expect(page.locator('body')).toBeVisible();
    // M3: trip cards are server-rendered from Postgres; wait for hydration.
    if (route === '/trips') await page.locator('.trip-card').first().waitFor({ state: 'attached', timeout: 10_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
    expect(errors).toEqual([]);
  });
}

test('course and About illustrations load at card size without downloading the original PNGs', async ({ page }) => {
  const originals = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/^\/assets\/images\/(course-(open-water|advanced-open-water|scuba-refresher)|about-(mission|values|promise))\.png$/.test(path)) {
      originals.push(path);
    }
  });

  const side = await page.evaluate(() => 117 * window.devicePixelRatio);
  for (const [route, selector] of [['/courses', '.course-icon img'], ['/about', '.principle-graphic img']]) {
    await page.goto(route);
    const icons = page.locator(selector);
    await expect(icons).toHaveCount(3);
    for (const icon of await icons.all()) {
      await icon.scrollIntoViewIfNeeded();
      // naturalWidth reports CSS pixels for responsive sources. Inspect the decoded file.
      const pixels = await icon.evaluate(async image => {
        await image.decode();
        const bitmap = await createImageBitmap(image);
        const dimensions = [bitmap.width, bitmap.height];
        bitmap.close();
        return dimensions;
      });
      expect(pixels).toEqual([side, side]);
      await expect(icon).toHaveCSS('width', '117px');
      await expect(icon).toHaveCSS('height', '117px');
    }
  }
  expect(originals).toEqual([]);
});

test('homepage actions clear the mobile bar in both languages', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-mobile');
  await page.goto('/');
  for (const language of ['en', 'zh-CN']) {
    if (language === 'zh-CN') await page.locator('[data-lang-toggle]').click();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    for (const [width, height] of [[320, 568], [390, 844], [667, 375]]) {
      await page.setViewportSize({ width, height });
      const bar = await page.locator('.mobile-nav').boundingBox();
      const actions = await page.locator('.pilot-hero .pilot-actions').boundingBox();
      expect(actions.y + actions.height).toBeLessThan(bar.y);
    }
  }
});

test('mobile navigation opens and closes with Escape', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-mobile', 'Mobile navigation is only visible in the mobile viewport.');
  await page.goto('/');
  const bar = page.locator('.mobile-nav');
  const toggle = bar.getByRole('button', { name: 'More' });
  const menu = page.locator('#mobile-more');
  await expect(bar.getByRole('link')).toHaveText(['Home', 'Courses', 'Trips', 'My Okim']);
  await expect(menu).toBeHidden();
  await toggle.click();
  await expect(menu.getByRole('link')).toHaveText(['About Us', 'Contact']);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(toggle).toBeFocused();
});
test('Contact uses whole-card links with balanced desktop and phone layouts', async ({ page }) => {
  await page.goto('/contact');
  const cards = page.locator('.methods-grid > a.method-card');
  const count = await cards.count();
  expect([3, 4]).toContain(count);
  await expect(cards.locator('button, a, .btn')).toHaveCount(0);
  for (const width of [1280, 768, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await cards.first().scrollIntoViewIfNeeded();
    const columns = await cards.evaluateAll(nodes => new Set(nodes.map(node => node.offsetLeft)).size);
    expect(columns).toBe(width === 390 ? 1 : width === 768 && count === 4 ? 2 : count);
  }
  for (const card of await cards.all()) {
    await expect(card).toHaveAttribute('target', '_blank');
    await expect(card).toHaveAttribute('href', /^https:\/\//);
    await card.focus();
    await expect(card).toBeFocused();
  }
});

for (const [name, route, selector] of [['Home', '/', '.pilot-path'], ['Contact', '/contact', '.method-card']]) {
  test(`${name} card motion settles and respects reduced motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(route);
    const card = page.locator(selector).first();
    await expect(page.locator(selector + ':not(.card-link)')).toHaveCount(0);
    await expect(page.locator('.card-link:is(.btn, .pilot-button, button)')).toHaveCount(0);
    await card.hover();
    await expect(card.locator('h3')).toHaveCSS('text-decoration-line', 'none');
    await expect(card).toHaveCSS('translate', '0px -4px');
    await expect.poll(() => card.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('card-bubbles');
    await expect.poll(() => card.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    await page.mouse.down();
    await expect(card).toHaveCSS('scale', '0.98');
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await card.hover();
    await expect(card).toHaveCSS('translate', 'none');
    await expect(card.locator('.card-link-arrow')).toHaveCSS('translate', 'none');
    await expect.poll(() => card.evaluate(el => getComputedStyle(el, '::after').animationName)).toBe('none');
  });

  test(`${name} touch feedback clears on release and scroll cancellation`, async ({ page }) => {
    await page.goto(route);
    const card = page.locator(selector).first();
    await expect(card).toHaveClass(/motion-reveal/);
    for (const end of ['pointerup', 'pointercancel']) {
      await card.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true });
      await expect(card).toHaveAttribute('data-pressed', '');
      await card.dispatchEvent(end, { pointerType: 'touch', isPrimary: true });
      await expect(card).not.toHaveAttribute('data-pressed', '');
    }
  });
}

test.describe('Touch discovery', () => {
  test.use({ hasTouch: true, reducedMotion: 'no-preference' });
  for (const [route, selector] of [['/', '.pilot-path'], ['/contact', '.method-card'], ['/courses', '.faq-item:visible > summary'], ['/courses', '.course-pricing summary']]) {
    test(`${route} ${selector} plays one cue per row and clears touch ripples`, async ({ page }) => {
      await page.goto(route);
      const row = page.locator(selector).last();
      await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(row).toHaveClass(/touch-cue/);
      await expect.poll(() => row.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect(row).not.toBeInViewport();
      await row.scrollIntoViewIfNeeded();
      await expect(row).toBeInViewport();
      expect(await row.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);

      const bounds = await row.boundingBox();
      const point = { pointerType: 'touch', isPrimary: true, clientX: bounds.x + 55, clientY: bounds.y + 40 };
      await row.dispatchEvent('pointerdown', point);
      const wave = row.locator('.touch-ripple');
      await expect(wave).toHaveCount(1);
      const box = await wave.boundingBox();
      expect(Math.abs(box.x + box.width / 2 - point.clientX)).toBeLessThan(12);
      await row.dispatchEvent('pointercancel', point);
      await expect(row.locator('.touch-ripple')).toHaveCount(0);
      if (route === '/courses') {
        const answer = row.locator('..').locator('p, .package-details').first();
        await row.tap();
        await expect(answer).toBeVisible();
        await expect.poll(() => row.evaluate(el => getComputedStyle(el, '::before').animationName)).toBe('disclosure-bubbles');
        await expect(row.locator('.touch-ripple')).toHaveCount(0);
        await row.tap();
        await expect(answer).toBeHidden();
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await row.dispatchEvent('pointerdown', point);
      await expect(row.locator('.touch-ripple')).toHaveCount(0);
      await expect(row).not.toHaveClass(/touch-cue/);
      await row.dispatchEvent('pointerup', point);
    });
  }
});
