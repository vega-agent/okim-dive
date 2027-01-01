export const agencies = ['Not certified', 'PADI', 'SSI', 'NAUI', 'SDI', 'CMAS', 'Other']
export const levels = ['Not certified', 'Open Water', 'Advanced Open Water', 'Rescue Diver', 'Divemaster or above', 'Other']

// Compare exactly what the form displays, including legacy free-text certifications.
export function profileQualifications(profile: Record<string, unknown>) {
  const agency = String(profile.agency ?? 'Not certified')
  const level = String(profile.level ?? 'Not certified')
  return {
    agency: agencies.includes(agency) ? agency : 'Other',
    agencyOther: agencies.includes(agency) ? (agency === 'Other' ? String(profile.agencyOther ?? '').trim() : '') : agency,
    level: levels.includes(level) ? level : 'Other',
    levelOther: levels.includes(level) ? (level === 'Other' ? String(profile.levelOther ?? '').trim() : '') : level,
    dives: Number(profile.dives ?? 0),
  }
}
