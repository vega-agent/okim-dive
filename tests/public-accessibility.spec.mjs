import { test, expect } from '@playwright/test';

// Use the least favourable backdrop under the translucent header and footer.
async function textContrast(locator, surface, backdrop = 0) {
  const ratio = await locator.evaluate(async (el, { surface, backdrop }) => {
    await Promise.all(el.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished));
    const rgb = value => value.match(/[\d.]+/g).map(Number);
    const luminance = ([r, g, b]) => [r, g, b].reduce((sum, channel, index) => {
      const c = channel / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
    const [r, g, b, alpha = 1] = rgb(getComputedStyle(surface ? el.closest(surface) : el).backgroundColor);
    const background = [r, g, b].map(c => c * alpha + backdrop * (1 - alpha));
    const bg = luminance(background);
    const [red, green, blue, opacity = 1] = rgb(getComputedStyle(el).color);
    const fg = luminance([red, green, blue].map((c, i) => c * opacity + background[i] * (1 - opacity)));
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  }, { surface, backdrop });
  expect.soft(ratio, locator.toString()).toBeGreaterThanOrEqual(4.5);
}

test('public navigation and actions retain readable contrast', async ({ page }) => {
  await page.goto('/trips');
  const active = page.locator('.nav-link.active');
  const toggle = page.locator('.lang-toggle');
  if (await active.isVisible()) {
    await expect.soft(active).toHaveAttribute('aria-current', 'page');
    await textContrast(active, '.navbar');
  }
  await toggle.hover();
  await textContrast(toggle);
  await textContrast(page.locator('.trip-badge').first());
  await textContrast(page.locator('.trip-card .btn-primary').first());
  const footerLink = page.locator('.footer-links a').first();
  await footerLink.hover();
  await textContrast(footerLink, '.footer', 255);
  await expect(page.locator('.navbar')).toHaveClass(/is-scrolled/);
  if (await active.isVisible()) await textContrast(active, '.navbar');
});

test('reverse tabbing keeps enquiry fields visible below the header', async ({ page }) => {
  await page.goto('/contact');
  const name = page.locator('#name');
  await page.locator('#email').focus();
  await name.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().top - 12));
  await page.keyboard.press('Shift+Tab');
  await expect(name).toBeFocused();
  await expect.soft(name).not.toHaveCSS('outline-style', 'none');
  await expect.poll(() => name.evaluate(el =>
    el.getBoundingClientRect().top - document.querySelector('.navbar').getBoundingClientRect().bottom
  )).toBeGreaterThanOrEqual(4);
  await page.locator('#message').focus();
  await page.keyboard.press('Tab');
  const consent = page.locator('.contact-form [name=consent]');
  await expect(consent).toBeFocused();
  await expect(consent).not.toHaveCSS('outline-style', 'none');
});

test('tabbing to the message keeps all five lines above the bottom bar', async ({ page }) => {
  if (page.viewportSize().width > 968) await page.setViewportSize({ width: 844, height: 390 });
  await page.goto('/contact');
  await page.locator('html.motion-ready').waitFor();
  await page.locator('#certification').focus();
  const message = page.locator('#message');
  // Put the first line in view while the lower lines are still behind the bar.
  await message.evaluate(el => {
    const bar = document.querySelector('.mobile-nav').getBoundingClientRect();
    window.scrollBy({ top: el.getBoundingClientRect().top - bar.top + 60, behavior: 'instant' });
  });
  expect(await message.evaluate(el => el.getBoundingClientRect().bottom >
    document.querySelector('.mobile-nav').getBoundingClientRect().top)).toBe(true);
  await page.keyboard.press('Tab');
  await expect(message).toBeFocused();
  await expect.poll(() => message.evaluate(el => {
    const field = el.getBoundingClientRect();
    return field.top >= document.querySelector('.navbar').getBoundingClientRect().bottom &&
      field.bottom <= document.querySelector('.mobile-nav').getBoundingClientRect().top;
  })).toBe(true);
});
