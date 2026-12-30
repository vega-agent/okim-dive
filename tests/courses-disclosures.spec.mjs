import { test, expect } from '@playwright/test';

// Courses FAQ disclosures (UI-Refactor port, approved 2026-11-19) — adapted from
// Vega's tests/courses.spec.mjs; CN assertions use the approved M2 audit wording.

for (const viewport of ['desktop', 'mobile']) {
  test.describe(`Courses page ${viewport}`, () => {
    test.use({
      viewport: viewport === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      reducedMotion: 'reduce',
    });

    test('keeps the three course choices and package information visible', async ({ page }) => {
      await page.goto('/courses');
      await expect(page.locator('.course-card')).toHaveCount(3);
      await expect(page.locator('.course-card h3')).toHaveText([
        'Open Water Diver',
        'Advanced Open Water',
        'Scuba Refresher',
      ]);
      await expect(page.locator('.course-card').nth(0).locator('.course-pricing')).toContainText('From RM 1,400');
      await expect(page.locator('.course-card').nth(1).locator('.course-pricing')).toContainText('From RM 1,250');
      await expect(page.locator('.course-card').nth(2).locator('.course-pricing')).toContainText('Pricing on request');
      await expect(page.locator('.course-card details')).toHaveCount(3);
    });

    test('FAQ is eleven disclosures, closed by default, openable', async ({ page }) => {
      await page.goto('/courses');
      const faqs = page.locator('.faq-grid:visible details.faq-item');
      await expect(faqs).toHaveCount(11);
      for (const faq of await faqs.all()) await expect(faq).not.toHaveAttribute('open', '');
      const first = faqs.first();
      await first.locator('summary').click();
      await expect(first).toHaveAttribute('open', '');
      await expect(first.locator('p')).toBeVisible();
      await first.locator('summary').click();
      await expect(first).not.toHaveAttribute('open', '');
    });

    test('keeps FAQ disclosures bilingual after switching languages', async ({ page }) => {
      await page.goto('/courses');
      await page.locator('[data-lang-toggle]').click();
      await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');

      const firstFaq = page.locator('.faq-grid:visible details.faq-item').first();
      await expect(firstFaq.locator('summary')).toHaveText('如果我不擅长游泳，也可以学习潜水吗？');
      await firstFaq.locator('summary').click();
      await expect(firstFaq.locator('p')).toContainText('先和我们聊聊你的经验。');

      await page.locator('[data-lang-toggle]').click();
      await expect(firstFaq.locator('summary')).toHaveText('Can I learn to dive if I’m not a strong swimmer?');
      await expect(firstFaq.locator('p')).toContainText('Talk to us about your experience first.');
    });

    test('shows the Chinese course descriptions and pricing after switching languages', async ({ page }) => {
      await page.goto('/courses');
      await page.locator('[data-lang-toggle]').click();
      const cards = page.locator('.course-card');
      await expect(cards.first().locator('h3')).toHaveText('开放水域潜水员');
      await expect(cards.first()).toContainText('一步一步学好基础');
      await expect(cards.nth(2)).toContainText('价格请洽询');
      await expect(cards.nth(2)).toContainText('重新找回自在与信心');
    });
  });
}

test('all course disclosures keep a visible open indicator and respect reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/courses');
  const rows = page.locator('.course-pricing summary, .faq-grid:visible .faq-item summary');
  await expect(rows).toHaveCount(14);
  for (const row of await rows.all()) {
    const topic = row.locator('xpath=ancestor::details[@name="course-topic"]');
    if (await topic.count() && !await row.isVisible()) await topic.locator(':scope > summary').click();
    await row.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => row.evaluate(el => {
      const icon = getComputedStyle(el, '::after');
      return [el.parentElement.open, icon.content, icon.backgroundColor, icon.rotate,
        getComputedStyle(el, '::before').animationName, el.scrollWidth <= el.clientWidth];
    })).toEqual([true, '"−"', 'rgb(38, 70, 83)', 'none', 'none', true]);
    await page.keyboard.press('Space');
    await expect(row.locator('..')).not.toHaveAttribute('open', '');
  }
});

test('package and FAQ controls respond to hover and opening after discovery settles', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/courses');
  for (const selector of ['.course-pricing summary', '.faq-item:visible summary']) {
    const row = page.locator(selector).first();
    const symbol = () => row.evaluate(el => getComputedStyle(el, '::after').backgroundColor);
    const bubbles = () => row.evaluate(el => getComputedStyle(el, '::before').animationName);
    await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.mouse.move(1, 1);
    await expect(row).toBeInViewport();
    await expect.poll(() => row.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    await row.hover();
    await expect.poll(symbol).toBe('rgb(38, 70, 83)');
    await expect.poll(bubbles).toBe('card-bubbles');
    await row.click();
    await page.mouse.move(1, 1);
    await expect.poll(bubbles).toBe('disclosure-bubbles');
    await expect.poll(() => row.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await symbol()).toBe('rgb(38, 70, 83)');
    await row.click();
  }
});

test('illustrated topics expose all eleven questions, one group at a time', async ({ page }) => {
  await page.goto('/courses');
  const topics = page.locator('.faq-topic');
  await expect(page.locator('.faq-item')).toHaveCount(11);
  await expect(topics).toHaveCount(3);
  for (const width of [320, 390, 768, 968, 969, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const lang of ['en', 'zh-CN']) {
      if (await page.locator('html').getAttribute('lang') !== lang) {
        await page.locator('[data-lang-toggle]').click();
        await expect(page.locator('html')).toHaveAttribute('lang', lang);
      }
      const questions = [];
      for (const [i, count] of [3, 5, 3].entries()) {
        const topic = topics.nth(i);
        const toggle = topic.locator(':scope > summary');
        const circle = () => toggle.evaluate(el => {
          const style = getComputedStyle(el, '::after');
          return [style.boxSizing, style.width, style.height, style.borderRadius];
        });
        if (await topic.getAttribute('open') === null) {
          await toggle.hover();
          expect(await circle()).toEqual(['border-box', '32px', '32px', '50%']);
          await toggle.click();
        }
        expect(await circle()).toEqual(['border-box', '32px', '32px', '50%']);
        await expect(page.locator('.faq-topic[open]')).toHaveCount(1);
        await expect(topic.locator('.faq-art')).toBeVisible();
        const visible = page.locator('.faq-item:visible summary');
        await expect(visible).toHaveCount(count);
        questions.push(...await visible.allTextContents());
        expect(await topic.locator('summary').evaluateAll(rows =>
          rows.every(el => el.offsetHeight >= 48 && el.scrollWidth <= el.clientWidth))).toBe(true);
      }
      expect(new Set(questions).size).toBe(11);
    }
  }
});
