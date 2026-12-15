import { safeLocalStorage, safeSessionStorage } from './safeStorage.js'

function readTokenPayload() {
  try {
    const token = safeLocalStorage.getItem('token') || safeSessionStorage.getItem('token')
    if (!token) return null
    const base64Url = token.split('.')[1]
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(base64))
  } catch {
    return null
  }
}

export function isAdminRoleName(name) {
  return String(name || '').trim().toLowerCase() === 'admin'
}

export function canEditCompanies() {
  const payload = readTokenPayload()
  if (!payload) return false
  const names = [payload.role, ...(Array.isArray(payload.roles) ? payload.roles : [])]
    .map((n) => String(n || '').trim().toLowerCase())
  return names.includes('admin') || names.includes('superadmin')
}

/** True when the signed-in user is superadmin and does not also have the Admin role. */
export function viewerIsSuperAdminOnly() {
  const payload = readTokenPayload()
  if (!payload) return false
  const names = [payload.role, ...(Array.isArray(payload.roles) ? payload.roles : [])].filter(Boolean)
  return names.includes('superadmin') && !names.some(isAdminRoleName)
}
