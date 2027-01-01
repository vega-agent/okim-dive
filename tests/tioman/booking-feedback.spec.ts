import { acceptBookingPolicy, acceptBookingPrivacy } from '../support/accept-booking-policy.mjs'
import { expect, test, type Locator } from '@playwright/test'
import { randomUUID } from 'node:crypto'

// Visibility alone passes even if the message is a screen above the viewport.
async function readable(target: Locator) {
  await expect(target).toBeInViewport({ ratio: 1 })
  await expect
    .poll(() =>
      target.evaluate((el) => {
        const box = el.getBoundingClientRect()
        return (
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + 2)) &&
          el.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 2))
        )
      }),
    )
    .toBe(true)
}

async function checkDeparture(summary: Locator, locale: string, dates: string) {
  const label = locale === 'zh' ? '行程日期' : 'Travel dates'
  const row = summary.locator('div').filter({ has: summary.page().getByText(label, { exact: true }) })
  await expect(row.locator('dd')).toHaveText(dates)
  await readable(row)
  await expect(summary.locator('.trip-payment-row time')).toHaveCount(2)
  if (locale === 'en') expect(await summary.innerText()).not.toMatch(/\p{Script=Han}/u)
}

for (const width of [320, 390, 1280])
  for (const locale of ['en', 'zh']) {
    test.describe('feedback ' + width + ' ' + locale, () => {
      const phone = width < 968
      test.use({ viewport: { width, height: width === 320 ? 568 : 844 }, hasTouch: phone, isMobile: phone })
      const activate = (button: Locator) => (phone ? button.tap() : button.press('Enter'))

      test('enquiry acknowledges delivery in view', async ({ page }) => {
        const { openTiomanBrowserDb } = await import('../support/tioman-browser.mjs')
        const pool = await openTiomanBrowserDb()
        const email = randomUUID() + '@example.com'
        try {
          await page.goto('/contact')
          if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
          await page.locator('#name').fill('Test Diver')
          await page.locator('#email').fill(email)
          await page.locator('#interest').selectOption('general-question')
          await page.locator('#message').fill('   ')
          await page.locator('[name=consent]').check()
          await activate(page.locator('.contact-form button[type=submit]'))
          const alert = page.locator('.contact-form [role=alert]')
          await expect(alert).toBeFocused()
          await readable(alert)
          await expect(page.locator('#email')).toHaveValue(email)
          await page.locator('#message').fill('When is the next trip?')
          await activate(page.locator('.contact-form button[type=submit]'))
          const message = page.locator('.form-success p')
          await readable(message)
          await expect(message).toBeFocused()
          await page.screenshot({ path: test.info().outputPath('enquiry.png') })
          await page.locator('.form-success button').click()
          await expect(page.locator('#name')).toBeFocused()
          await readable(page.locator('#name'))
          await expect(page.locator('#email')).toHaveValue('')
        } finally {
          await pool.query('delete from inquiries where email=$1', [email])
          await pool.end()
        }
      })

      for (const member of [false, true])
        test((member ? 'member' : 'guest') + ' sees first reservation', async ({ page }) => {
          const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
          const pool = await openTiomanBrowserDb()
          const id = 'feedback-' + randomUUID()
          test.info().annotations.push({type:'trip',description:id})
          const session = member ? await openTiomanSession(page, 'customer') : undefined
          if (session) test.info().annotations.push({ type: 'customer', description: session.customerId })
          const year = new Date().getUTCFullYear() + 1
          const zh = locale === 'zh'
          // The same name is used for two departures. Malaysian midnight falls on the previous UTC day.
          let dates = member
            ? (zh ? `${year}年12月20–23日` : `20–23 Dec ${year}`)
            : (zh ? `${year}年12月31日–${year + 1}年1月2日` : `31 Dec ${year} – 2 Jan ${year + 1}`)
          const tx = await pool.connect()
          try {
            await tx.query('begin')
            await tx.query(
              `insert into trips(id,slug,title_en,title_zh,published,status,price_amount,deposit_value,balance_due_date,travel_start,travel_end,capacity,currency,req_insurance,req_medical)
          values ($1,$1,'Island departure','海岛行程',true,'open',1000,300,current_date+20,$3,$4,$2,'MYR',true,false)`,
              [id, member ? 2 : 1, member ? year+'-12-19 16:30' : year+'-12-30 16:30',
                member ? year+'-12-22 16:30' : (year+1)+'-01-01 16:30'],
            )
            await tx.query(
              'insert into trip_deposits(id,trip_id,sort,amount,due_date,due_days) values ($1,$1,0,300,current_date+10,30)',
              [id],
            )
            for (const kind of ['refund', 'terms', 'privacy'])
              await tx.query(
                'insert into policy_versions(id,kind,version,body_en,body_zh) values($1,$2,999,$3,$4)',
                [id + kind, kind, kind === 'refund' ? 'Fixture refund' : 'Fixture terms', kind === 'refund' ? '测试退款' : '测试条款'],
              )
            await tx.query('commit')
            const withProfile = session && width === 390
            if (withProfile) {
              const { equipmentFromProfile } = await import('../../src/lib/diver-equipment')
              const equipment = equipmentFromProfile(null)
              equipment.bcd = 'M'
              equipment.fitNote = 'F'.repeat(200)
              equipment.otherNote = 'E'.repeat(200)
              await tx.query('update customers set diver_profile=$1 where id=$2', [
                { equipment, agency: 'PADI', level: 'Open Water', dives: 40 },
                session.customerId,
              ])
            }
            await page.goto('/book/' + id)
            if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
            const card = page.locator('.booking-card')
            if (!member) {
              await expect(card.locator('#guest-email')).toBeVisible()
              if (width === 390) await readable(card.locator('#guest-email'))
              await expect(card.locator('#booking-email')).toBeHidden()
              await card.locator('.checkout-login summary').click()
              await expect(card.locator('#booking-email')).toBeVisible()
              await card.locator('.checkout-login summary').click()
              await card.locator('#guest-email').fill(id + '@example.com')
            }
            await card.locator('#b-name').fill('Test Diver')
            await card.locator('[name=cert_agency]').selectOption('PADI')
            await card.locator('[name=cert_level]').selectOption('Open Water')
            await card.locator('#b-dives').fill('40')
            await card.locator('#b-emergency-name').fill('Emergency')
            await card.locator('#b-emergency-phone').fill('12345678')
            await card.locator('#b-dob').fill('1990-01-01')
            await card.locator('[name=insurance]').check()
            const consent = card.locator('[name=accept_policy]')
            const dialog = card.locator('#booking-policy-dialog')
            const review = card.locator('#booking-policies')
            const checkLanguage = async (section: Locator) => {
              if (locale === 'en') expect(await section.innerText()).not.toMatch(/[\u3400-\u9fff]/u)
              else await expect(section).toContainText(/[\u3400-\u9fff]/u)
            }
            await checkLanguage(card.locator('.checkout-review'))
            await expect(card.locator('.my-disclaimer')).toContainText('Okim Dive')
            await expect(card.locator('.my-disclaimer')).not.toContainText('Iris')
            if (!phone && !member) {
              await review.press('Enter')
              await expect(dialog.locator('.policy-body')).toBeFocused()
              // Reopen before the browser delivers the previous dialog's queued close event.
              await dialog.evaluate(async el => {
                const checkbox = el.closest('form')!.querySelector<HTMLInputElement>('[name=accept_policy]')!
                ;(el as HTMLDialogElement).requestClose()
                await Promise.resolve()
                checkbox.focus()
                checkbox.click()
              })
              await expect(dialog.locator('.policy-body')).toBeFocused()
              await expect(consent).not.toBeChecked()
              await page.keyboard.press('Escape')
              await expect(consent).toBeFocused()
              await expect(consent).not.toHaveCSS('outline-style', 'none')
            }
            if (phone) await consent.tap()
            else await consent.press('Space')
            await expect(dialog).toBeVisible()
            await expect(consent).not.toBeChecked()
            await checkLanguage(dialog)
            await expect(dialog.locator('.policy-body')).toBeFocused()
            await readable(dialog.locator('.policy-next'))
            await activate(dialog.locator('.policy-next'))
            await readable(dialog.locator('.policy-accept'))
            await checkLanguage(dialog)
            await expect(dialog.locator('.policy-body')).toBeFocused()
            await expect(dialog.locator('#policy-title')).toContainText('999')
            await activate(dialog.locator('.policy-back'))
            await expect(dialog.locator('.policy-next')).toBeVisible()
            await page.keyboard.press('Escape')
            await expect(dialog).toBeHidden()
            await expect(consent).not.toBeChecked()
            await expect(consent).toBeFocused()
            await acceptBookingPolicy(page, {
              viaButton: member,
              refund: locale === 'zh' ? /测试退款/ : /Fixture refund/,
              terms: locale === 'zh' ? /测试条款/ : /Fixture terms/,
            })
            await expect(card.locator('[name=accept_deposits]')).not.toBeChecked()
            await consent.uncheck()
            await expect(dialog).toBeHidden()
            await acceptBookingPolicy(page)
            await acceptBookingPrivacy(page)
            await card.locator('[name=accept_deposits]').check()
            const plan = card.locator('[name=gearPlan]')
            await expect(plan).toHaveCount(3)
            const items = card.locator('.gear-items')
            const item = (en: string, zh: string) =>
              items.getByRole('button', { name: locale === 'zh' ? zh : en, exact: true })
            const bringMask = item('Bring Mask', '自带面镜')
            const rentMask = item('Rent Mask', '租用面镜')
            const bringOther = item('Bring Other', '自带其他')
            const rentBcd = item('Rent BCD', '租用浮力调节装置')
            const switches = items.locator('.gear-switch')
            await expect(switches).toHaveCount(12)
            // The thumb sits under the chosen heading, or in the middle for no gear.
            const maskPosition = () => switches.first().evaluate(el => {
              const track = el.getBoundingClientRect()
              const thumb = el.querySelector('svg')!.getBoundingClientRect()
              return Math.round(100 * (thumb.x + thumb.width / 2 - track.x) / track.width)
            })
            const choices = items.locator('button[aria-pressed]')
            await expect(choices).toHaveCount(24)
            expect(await choices.allTextContents()).toEqual(Array(24).fill(''))
            for (const label of locale === 'zh' ? ['自带', '租用'] : ['Bring', 'Rent']) {
              const headings = items.getByText(label, { exact: true }).filter({ visible: true })
              await expect(headings).toHaveCount(width < 640 ? 1 : 2)
            }
            expect(await plan.evaluateAll(inputs => inputs.every(input => {
              const { width, height } = input.getBoundingClientRect()
              return width >= 44 && height >= 44 && width < 110
            }))).toBe(true)
            const note = card.locator('.checkout-gear textarea')
            const shoe = page.getByRole('textbox', { name: locale === 'zh' ? '鞋码' : 'Footwear size', exact: true })
            const unit = page.getByRole('combobox', { name: locale === 'zh' ? '鞋码标准' : 'Shoe size system' })
            const bcd = page.getByRole('combobox', { name: locale === 'zh' ? 'BCD 大致尺码' : 'Approximate BCD size' })
            const suit = page.getByRole('combobox', { name: locale === 'zh' ? '湿衣大致尺码' : 'Approximate wetsuit size' })
            const savedNote = 'F'.repeat(200) + '\n' + 'E'.repeat(200)
            const enteredNote = locale === 'zh' ? '脚比较宽，需要宽版脚蹼。' : 'Wide feet, please check fin fit.'
            if (width === 1280) expect((await card.boundingBox())!.width).toBeGreaterThan(1150)
            await expect(bringMask).toBeVisible()
            await expect(bringOther).toBeVisible()
            expect(await choices.evaluateAll(buttons =>
              buttons.every(b => b.clientWidth >= 44 && b.clientHeight >= 44),
            )).toBe(true)
            if (locale === 'en') expect(await items.innerText()).not.toMatch(/\p{Script=Han}/u)
            if (withProfile) {
              await expect(card.locator('[name=gearPlan]:checked')).toHaveValue('rent')
              await expect.poll(maskPosition).toBe(75)
              await expect(items.locator('[aria-pressed=true]')).toHaveCount(12)
              await expect(bcd).toHaveValue('M')
              await expect(note).toHaveValue(savedNote)
              await note.fill('Temporary edit')
              await plan.first().check()
              await card.locator('.gear-reset').click()
              await expect(card.locator('[name=gearPlan]:checked')).toHaveValue('rent')
              await expect(note).toHaveValue(savedNote)
            } else {
              await expect(items.locator('select')).toHaveCount(0)
              await expect(card.locator('[name=gearPlan]:checked')).toHaveCount(0)
              await expect.poll(maskPosition).toBe(50)
              await expect(items.locator('[aria-pressed=true]')).toHaveCount(0)
              expect(await plan.first().evaluate((el) => (el as HTMLInputElement).validity.valueMissing)).toBe(
                true,
              )
              await activate(bringMask)
              await expect(bringMask).toHaveAttribute('aria-pressed', 'true')
              await expect.poll(maskPosition).toBe(25)
              expect(await plan.first().evaluate(el => (el as HTMLInputElement).validity.valid)).toBe(true)
              await activate(rentMask)
              await expect(bringMask).toHaveAttribute('aria-pressed', 'false')
              await expect(rentMask).toHaveAttribute('aria-pressed', 'true')
              await expect.poll(maskPosition).toBe(75)
              await activate(rentMask)
              await expect(items.locator('[aria-pressed=true]')).toHaveCount(0)
              await expect.poll(maskPosition).toBe(50)
              await expect(card.locator('[name=gearPlan]:checked')).toHaveValue('none')
            }
            await page.screenshot({ path: test.info().outputPath('details.png'), fullPage: true })
            const summary = card.locator('.checkout-review .booking-summary')
            await summary.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
            await checkDeparture(summary, locale, dates)
            await page.screenshot({ path: test.info().outputPath('review.png') })
            const choose = async (value: string) => {
              const input = card.locator('input[name=gearPlan][value=' + value + ']')
              if (phone) await input.tap()
              else await input.check()
              await expect(switches.filter({ visible: true })).toHaveCount(12)
            }
            await choose('own')
            await expect(items.locator('[aria-pressed=true]')).toHaveCount(12)
            await expect(bringMask).toHaveAttribute('aria-pressed', 'true')
            await expect(card.locator('.checkout-gear select')).toHaveCount(0)
            await choose('rent')
            await expect(rentMask).toHaveAttribute('aria-pressed', 'true')
            await expect(items.locator('select')).toHaveCount(3)
            await expect(items.locator('.gear-item').filter({ has: bcd })).toContainText(locale === 'zh' ? '浮力调节装置' : 'BCD')
            await expect(items.locator('.gear-item').filter({ has: suit })).toContainText(locale === 'zh' ? '湿衣' : 'Wetsuit')
            await expect(items.locator('.gear-item').filter({ has: shoe })).toContainText(locale === 'zh' ? '脚蹼' : 'Fins')
            await expect(note).toHaveCount(1)
            await expect(note).toHaveAccessibleName(locale === 'zh' ? '备注（选填）' : 'Note (optional)')
            if (width === 1280) {
              await items.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
              await readable(review)
              await review.click()
              await dialog.locator('.policy-close').click()
              await expect(consent).toBeChecked()
              await expect(review).toBeFocused()
              await readable(review)
            }
            if (!withProfile) await note.fill(enteredNote)
            await suit.selectOption('L')
            await shoe.fill('8.5')
            await unit.selectOption('UK')
            await activate(item('Rent Fins', '租用脚蹼'))
            await expect(items.locator('.gear-item').filter({ has: shoe })).toContainText(locale === 'zh' ? '潜水靴' : 'Boots')
            await expect(shoe).toHaveValue('8.5')
            await expect(unit).toHaveValue('UK')
            await activate(item('Rent Fins', '租用脚蹼'))
            await shoe.fill('42 EU')
            expect.soft(await shoe.evaluate((el) => (el as HTMLInputElement).validity.valid)).toBe(false)
            await choose('own')
            expect.soft(JSON.parse(await card.locator('[name=equipment]').inputValue()).footwear).toBe('Unsure')
            await expect(note).toHaveValue(withProfile ? savedNote : enteredNote)
            await choose('rent')
            await expect(shoe).toHaveValue('42 EU')
            await expect(suit).toHaveValue('L')
            await shoe.fill('42')
            await choose('none')
            await expect(items.locator('[aria-pressed=true]')).toHaveCount(0)
            await expect(choices).toHaveCount(24)
            await expect(card.locator('.gear-notices')).toHaveCount(0)
            const cleared = JSON.parse(await card.locator('[name=equipment]').inputValue())
            expect(Object.values(cleared.choices)).toEqual(Array(12).fill('none'))
            if (withProfile) await choose('rent')
            await bringOther.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
            await activate(bringOther)
            await expect(bringOther).toBeFocused()
            await readable(bringOther)
            if (!withProfile) {
              await activate(rentBcd)
              await expect(card.locator('.checkout-gear select')).toHaveCount(1)
            }
            await expect(card.locator('[name=gearPlan]:checked')).toHaveCount(0)
            await choose('rent')
            if (width === 390 && !member) {
              await page.locator('.mobile-nav a[href="/trips"]').click()
              await page.waitForURL('**/trips')
              await page.goBack()
              await expect(card.locator('[name=gearPlan]:checked')).toHaveValue('rent')
              for (const key of ['insurance', 'accept_privacy', 'accept_policy', 'accept_deposits']) {
                await expect(card.locator('[name=' + key + ']')).not.toBeChecked()
                if (key === 'accept_policy') await acceptBookingPolicy(page)
                else await card.locator('[name=' + key + ']').check()
              }
            }
            await card
              .getByRole('button', { name: locale === 'zh' ? '恢复逐件选择' : 'Restore choices' })
              .click()
            await expect(bringMask).toBeFocused()
            await expect(bringOther).toHaveAttribute('aria-pressed', 'true')
            await expect(rentBcd).toHaveAttribute('aria-pressed', 'true')
            await expect(note).toHaveValue(withProfile ? savedNote : enteredNote)
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            if (member) {
              await card.locator('#b-emergency-name').fill('   ')
              await activate(card.locator('.checkout-form button[type=submit]'))
              const alert = card.locator('[role=alert]')
              await expect(alert).toBeFocused()
              await readable(alert)
              await card.locator('#b-emergency-name').fill('Emergency')
            }
            const submit = card.locator('.checkout-form button[type=submit]')
            let title = zh ? '海岛行程' : 'Island departure'
            const reviewAgain = async (screenshot: string) => {
              await activate(submit)
              const warning = card.locator('.checkout-review [role=alert]')
              await expect(warning).toBeFocused()
              await expect(submit).toBeEnabled()
              await expect(card.locator('.booking-title')).toHaveText(title)
              await expect(summary).toContainText(dates)
              await readable(warning)
              await readable(card.locator('.checkout-review h3'))
              await checkDeparture(summary, locale, dates)
              await page.screenshot({ path: test.info().outputPath(screenshot) })
              await activate(warning.getByRole('button'))
              await expect(card.locator('.booking-title')).toBeFocused()
              await readable(card.locator('.booking-title'))
              expect((await tx.query('select id from bookings where product_id=$1', [id])).rowCount).toBe(0)
              await expect(card.locator('#b-name')).toHaveValue('Test Diver')
              await expect(note).toHaveValue(enteredNote)
              for (const key of ['insurance', 'accept_privacy', 'accept_policy', 'accept_deposits'])
                await expect(card.locator('[name=' + key + ']')).not.toBeChecked()
              await card.locator('[name=insurance]').check()
              await acceptBookingPrivacy(page)
              await acceptBookingPolicy(page)
              await card.locator('[name=accept_deposits]').check()
            }
            if (!member && width === 390) {
              dates = zh ? `${year}年12月31日–${year + 1}年1月3日` : `31 Dec ${year} – 3 Jan ${year + 1}`
              await tx.query("update trips set travel_end=travel_end + interval '1 day' where id=$1", [id])
              await reviewAgain('changed.png')
            }
            if (member && width === 1280 && zh) {
              title = '海岛潜水行程'
              await tx.query('update trips set title_zh=$2 where id=$1', [id, title])
              await reviewAgain('changed.png')
            }
            if (member && width === 1280 && !zh) {
              // Twice the server rejects A, then Iris restores A before the browser receives that rejection.
              for (const attempt of [1, 2]) {
                await tx.query("update trips set title_en='Temporary name' where id=$1", [id])
                await page.route('**/book/' + id, async route => {
                  const response = await route.fetch()
                  await tx.query('update trips set title_en=$2 where id=$1', [id, title])
                  await route.fulfill({ response })
                }, { times: 1 })
                await reviewAgain('restored-' + attempt + '.png')
              }
            }
            if (!member && width === 1280) {
              // Lose the response after commit. Exact retry revalidates the page with a newer offer.
              await page.route('**/book/' + id, async route => {
                await route.fetch()
                await route.abort()
              }, { times: 1 })
              await activate(submit)
              await expect(card.locator('.checkout-review [role=alert]')).toBeFocused()
              expect((await tx.query('select id from bookings where product_id=$1', [id])).rowCount).toBe(1)
              await tx.query(`update trips set title_en='Later name', title_zh='新名称', price_amount=1300,
                travel_end=travel_end + interval '1 day' where id=$1`, [id])
            }
            await activate(submit)
            const reference = card.locator('.booking-id')
            await readable(reference)
            const heading = card.locator('[role=status] > h3')
            await readable(heading)
            await expect(heading).toBeFocused()
            await expect(card.locator('.booking-title')).toHaveText(title)
            await expect(card.locator('.booking-price')).toHaveText('MYR 1,000.00')
            const confirmed = card.locator('[role=status] .booking-summary')
            await checkDeparture(confirmed, locale, dates)
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
            test.info().annotations.push({ type: 'booking', description: await reference.innerText() })
            const rows = (await tx.query(
              `select id,status,policy_version_id,declarations->>'termsVersionId' as terms,accepted_at is not null as accepted
               from bookings where product_id=$1`, [id],
            )).rows
            expect(rows).toEqual([{
              id: await reference.innerText(), status: 'awaiting_deposit',
              policy_version_id: id + 'refund', terms: id + 'terms', accepted: true,
            }])
            const equipment = (await tx.query('select equipment from bookings where product_id=$1', [id])).rows[0]
              .equipment
            expect(equipment.choices).toMatchObject({
              other: 'own',
              bcd: 'rent',
              mask: withProfile ? 'rent' : 'none',
            })
            expect(equipment.otherNote).toBe(withProfile ? savedNote : enteredNote)
            expect(equipment.fitNote).toBe('')
            expect(equipment.wetsuit).toBe(withProfile ? 'L' : 'Unsure')
            expect(equipment.footwear).toBe(withProfile ? '42' : 'Unsure')
            if (withProfile) {
              const profile = (
                await tx.query('select diver_profile from customers where id=$1', [session.customerId])
              ).rows[0].diver_profile
              expect(profile.equipment.choices.other).toBe('rent')
              expect(profile.equipment.fitNote).toBe('F'.repeat(200))
              expect(profile.equipment.otherNote).toBe('E'.repeat(200))
              expect(equipment.bcd).toBe('M')
            }
            await expect(card.locator('.booking-pay-steps')).toBeVisible()
            await page.screenshot({ path: test.info().outputPath('confirmation.png') })
            if (!member && width === 1280) {
              await page.locator('[data-lang-toggle]').click()
              await expect(card.locator('.booking-title')).toHaveText(zh ? 'Island departure' : '海岛行程')
              await checkDeparture(confirmed, zh ? 'en' : 'zh',
                zh ? `31 Dec ${year} – 2 Jan ${year + 1}` : `${year}年12月31日–${year + 1}年1月2日`)
            }
            // A newer incomplete notice cannot obscure a reservation or a full departure.
            await tx.query("insert into policy_versions(id,kind,version,body_en,body_zh) values ($1,'privacy',1000,'Unavailable','')", [id+'unavailable'])
            await page.reload()
            await expect(reference).toHaveCount(0)
            if (!member && width === 1280) await expect(card.locator('.booking-title')).toHaveText(zh ? 'Later name' : '新名称')
            await expect(card.locator(member ? 'a[href="/myokim"]' : 'a[href="/trips/' + id + '"]')).toBeVisible()
            if (member) {
              await card.locator('a[href="/myokim"]').click()
              const disclaimer = page.locator('.my-booking-group .my-disclaimer')
              await expect(disclaimer).toContainText('Okim Dive')
              await expect(disclaimer).not.toContainText('Iris')
              await checkLanguage(disclaimer)
              await page.locator('#my-tab-profile').click()
              const declaration = page.locator('#profile .my-disclaimer').last()
              await expect(declaration).toContainText('Okim Dive')
              await expect(declaration).not.toContainText('Iris')
              await checkLanguage(declaration)
            }
          } finally {
            try {
              await tx.query('rollback')
              await tx.query('begin')
              const ids = '(select id from bookings where product_id=$1)'
              for (const table of ['invoices', 'booking_stages'])
                await tx.query('delete from ' + table + ' where booking_id in ' + ids, [id])
              await tx.query('delete from audit_log where entity_id in ' + ids, [id])
              await tx.query('delete from bookings where product_id=$1', [id])
              await tx.query('delete from trip_deposits where trip_id=$1', [id])
              await tx.query('delete from trips where id=$1', [id])
              await tx.query('delete from policy_versions where id=any($1)', [[id + 'terms', id + 'refund', id + 'privacy', id + 'unavailable']])
              await tx.query('commit')
            } finally {
              tx.release()
              await pool.end()
              await session?.cleanup()
            }
          }
        })
    })
  }
