import { createHash } from 'node:crypto'
import type { settings } from '@/db/schema'
import { validEmail } from './registration-invitations'

function normalized(entries: unknown[]) {
  return [...new Set(entries.flatMap(entry => typeof entry === 'string' ? [entry.trim().toLowerCase()] : []).filter(Boolean))]
}

export function deploymentInstructors() {
  return normalized((process.env.AUTH_INSTRUCTOR_EMAILS ?? '').split(','))
}

export function storedInstructors(value?: Record<string, unknown>) {
  return Array.isArray(value?.emails) ? normalized(value.emails) : []
}

// Build the owner editor model from the exact row being displayed or locked for update.
export function instructorAccess(row?: typeof settings.$inferSelect) {
  const deployment = deploymentInstructors()
  const stored = storedInstructors(row?.value)
  const overlap = stored.filter(email => deployment.includes(email))
  const revision = createHash('sha256').update(JSON.stringify([stored, row?.updatedAt])).digest('hex')
  return { deployment, stored, overlap, revision }
}

function validInstructorEmail(email: string) {
  if (!validEmail(email)) return false
  const [local, domain] = email.split('@')
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
    /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) &&
    domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

export function instructorEdit(form: FormData) {
  const raw = form.get('emails')
  const revision = form.get('revision')
  if (form.getAll('emails').length !== 1 || typeof raw !== 'string' ||
      form.getAll('revision').length !== 1 || typeof revision !== 'string' || !/^[a-f0-9]{64}$/.test(revision)) return null
  const emails = normalized(raw.split(/[\n,]/))
  if ((!emails.length && raw.trim()) || !emails.every(validInstructorEmail)) return null
  return { emails, revision }
}
