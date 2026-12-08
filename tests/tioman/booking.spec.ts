import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

for (const locale of ['en', 'zh'])
  for (const width of [390, 1280]) {
    test('authenticated Tioman booking ' + locale + ' ' + width, async ({ page }, info) => {
      const { openTiomanBrowserDb, openTiomanSession } = await import('../support/tioman-browser.mjs')
      const viewer = await openTiomanSession(page)
      const pool = await openTiomanBrowserDb()
      const id = 'tioman-ui-' + randomUUID()
      const t = (en: string, zh: string) => (locale === 'en' ? en : zh)
      try {
        await pool.query(
          `insert into inquiries(id,name,email,interest,interest_detail,preferred_dates,whatsapp,group_size,certification,message)
        values($1,'Shore organiser','shore@example.com','course','course-open-water','Early June','+60123456789',1,'PADI AOW','Looking for a class')`,
          [id]
        )
        await pool.query(
          `insert into trips(id,slug,title_en,title_zh,price_amount,deposit_value,status,travel_start,travel_end,departure_timezone)
        values($1,$1,'Trip','行程',300,150,'open','2096-06-09T16:30:00Z','2096-06-13','Asia/Kuala_Lumpur')`,
          [id]
        )
        await page.setViewportSize({ width, height: 844 })
        await page.goto('/portal')
        if (locale === 'zh') await page.locator('[data-lang-toggle]').click()
        await page.locator('#portal-tab-trips').click()
        await expect(page.locator('#trip-' + id + ' .portal-trip-facts').first()).toContainText(
          new Date('2096-06-10T00:30:00+08:00').toLocaleDateString(locale === 'en' ? 'en-GB' : 'zh-CN',
            { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' }))
        await page.locator('#portal-tab-actions').click()
        const inbox = page.locator('#inquiries')
        await expect(inbox).toContainText('PADI AOW')
        await expect(inbox).toContainText('Early June')
        await inbox.getByRole('button', { name: t('Create booking', '建立预订'), exact: true }).click()
        const dialog = page.getByRole('dialog', { name: t('New Tioman booking', '新增刁曼岛预订') })
        await expect(dialog).toContainText('PADI AOW')
        await expect(dialog.locator('[name=organiserEmail]')).toHaveValue('shore@example.com')
        await expect(dialog.locator('[name=startDay]')).toHaveValue('')
        await dialog.locator('[name=startDay]').fill('2096-06-11')
        await dialog.locator('[name=endDay]').fill('2096-06-12')
        await dialog.locator('[name=shop]').fill('Island shop')
        await dialog.locator('[name=capacity]').fill('2')
        await dialog.locator('[name=instructorConfirmed]').check()
        await dialog.locator('[name=shopConfirmed]').check()
        await dialog.locator('[name=participantName]').fill('Diving guest')
        await dialog.locator('[name=participantEmail]').fill('guest@example.com')
        await dialog.locator('fieldset.tioman-diver').first().screenshot({ path: info.outputPath('roster.png') })
        await dialog.locator('[name=participantPrice]').fill('1700')
        await dialog.locator('[name=deadline]').fill('2096-06-01')
        const submit = dialog.getByRole('button', { name: t('Save booking', '保存预订'), exact: true })
        await submit.focus()
        await page.keyboard.press('Enter')
        const error = dialog.getByRole('alert')
        await expect(error).toBeFocused()
        await expect(error).toContainText('2096-06-10')
        await expect(dialog.locator('[name=participantName]')).toHaveValue('Diving guest')
        if (locale === 'en') expect(await dialog.innerText()).not.toMatch(/[\u3400-\u9fff]/)
        await page.keyboard.press('Tab')
        expect(await dialog.evaluate((e) => e.contains(document.activeElement))).toBe(true)
        const addInstructor = dialog.getByRole('button', { name: t('Add instructor', '新增教练') })
        for (let n = 0; n < 30 && !(await addInstructor.evaluate((e) => e === document.activeElement)); n++)
          await page.keyboard.press('Tab')
        await expect(addInstructor).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(dialog.locator('[name=instructorId]')).toHaveValue('new')
        await page.keyboard.press('Tab')
        await expect(dialog.locator('[name=delegateName]')).toBeFocused()
        await page.keyboard.type(id)
        await dialog.locator('[name=instructorConfirmed]').check()
        await page.screenshot({ path: info.outputPath('booking-conflict.png') })
        expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true)
        await submit.focus()
        await page.keyboard.press('Enter')
        await expect(dialog).toHaveCount(0)
        await page.reload()
        const panel = page.locator('#tioman-bookings')
        if (!(await panel.evaluate((e) => (e as HTMLDetailsElement).open))) await panel.locator(':scope > summary').click()
        await expect(panel).toContainText('Shore organiser')
        await expect(panel).toContainText('Diving guest')
        await expect(panel).toContainText('850.00')
        await expect(panel).toContainText(t('Subject to shop reconfirmation', '需潜店再次确认'))
        await page.screenshot({ path: info.outputPath('booking-saved.png') })
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const saved = await pool.query(
          `select p.id as party,a.id as activity,d.name from tioman_parties p
        join tioman_activities a on a.id=p.activity_id join tioman_participants d on d.party_id=p.id where source_inquiry_id=$1`,
          [id]
        )
        expect(saved.rowCount).toBe(1)
        expect(saved.rows[0].name).toBe('Diving guest')
        expect(
          (
            await pool.query('select id from audit_log where entity_id=$1 and actor_user_id=$2', [
              saved.rows[0].party,
              viewer.userId,
            ])
          ).rowCount
        ).toBe(1)
        if (locale === 'en' && width === 1280) {
          await page.getByRole('button', { name: 'New Tioman booking', exact: true }).click()
          await dialog.locator('[name=organiserName]').fill('Walk-in organiser')
          await dialog.locator('[name=organiserPhone]').fill('+60123456780')
          await dialog.locator('[name=intakeChannel]').selectOption('walk_in')
          await dialog.getByLabel('Class', { exact: true }).selectOption(saved.rows[0].activity)
          await expect(dialog.locator('[name=shop]')).toHaveCount(0)
          await dialog.locator('[name=extraSpace]').check()
          await dialog.locator('[name=privateConsent]').check()
          await dialog.locator('[name=participantName]').fill('Second diver')
          await dialog.locator('[name=participantEmail]').fill('second@example.com')
          await expect(dialog.locator('[name=participantPrice]')).toHaveValue('1700.00')
          await dialog.locator('[name=deadline]').fill('2096-06-01')
          await submit.click()
          await expect(dialog).toHaveCount(0)
          await expect(panel).toContainText('Second diver')
          const second = panel.locator('.tioman-party').filter({ hasText: 'Walk-in organiser' })
          await second.getByRole('button', { name: 'Set or extend hold' }).click()
          const hold = page.getByRole('dialog', { name: 'Set or extend hold' })
          await hold.locator('[name=deadline]').fill('2096-06-01')
          await hold.locator('[name=shopHoldConfirmed]').check()
          await hold.getByRole('button', { name: 'Save changes' }).click()
          await expect(hold).toHaveCount(0)
          await expect(second).toContainText('Space held')
          await pool.query(
            "update tioman_parties set hold_deadline=current_date-1 where activity_id=$1 and organiser_name='Walk-in organiser'",
            [saved.rows[0].activity]
          )
          await page.reload()
          await expect(panel.locator('summary').first()).toContainText('Overdue holds')
          await expect(second.getByText(/Hold overdue/)).toBeVisible()
          await expect(page.getByRole('heading', { name: 'All caught up' })).toHaveCount(0)
          await panel.getByRole('button', { name: 'Edit class arrangements' }).click()
          const edit = page.getByRole('dialog', { name: 'Edit class arrangements' })
          await edit.locator('[name=startDay]').fill('2096-06-20')
          await edit.locator('[name=endDay]').fill('2096-06-21')
          await edit.locator('[name=instructorConfirmed]').check()
          await edit.locator('[name=shopConfirmed]').check()
          await edit.getByRole('button', { name: 'Save changes' }).click()
          await expect(edit).toHaveCount(0)
          await expect(second).toContainText('Subject to shop reconfirmation')
          await second.getByRole('button', { name: 'Release places' }).click()
          const release = page.getByRole('dialog', { name: 'Release places' })
          await release.getByRole('button', { name: 'Release places' }).click()
          await expect(release).toHaveCount(0)
          await expect(second).toContainText('Released')
          expect(
            (
              await pool.query('select id from tioman_activities where id=$1 and start_day=$2', [
                saved.rows[0].activity,
                '2096-06-20',
              ])
            ).rowCount
          ).toBe(1)
          await page.context().clearCookies()
          for (const viewerRole of ['anonymous', 'diver']) {
            const outsider = viewerRole === 'diver' ? await openTiomanSession(page, 'diver') : null
            try {
              const response = await page.goto('/portal')
              await expect(page).toHaveURL(/portal\/sign-in/)
              expect(await response!.text()).not.toContain('shore@example.com')
              expect(await response!.text()).not.toContain(saved.rows[0].party)
            } finally {
              if (outsider) await outsider.cleanup()
            }
          }
        }
      } finally {
        const conn = await pool.connect()
        try {
          await conn.query('begin')
          for (const table of ['tioman_mutations', 'tioman_participants', 'tioman_parties'])
            await conn.query(
              'delete from ' +
                table +
                ' where activity_id in (select id from tioman_activities where instructor_confirmed_by=$1)',
              [viewer.userId]
            )
          await conn.query('delete from tioman_activities where instructor_confirmed_by=$1', [viewer.userId])
          await conn.query('delete from audit_log where actor_user_id=$1', [viewer.userId])
          await conn.query('delete from tioman_instructors where name=$1', [id])
          await conn.query('delete from inquiries where id=$1', [id])
          await conn.query('delete from trips where id=$1', [id])
          await conn.query('commit')
        } finally {
          conn.release()
          await pool.end()
          await viewer.cleanup()
        }
      }
    })
  }
