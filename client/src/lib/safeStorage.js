/**
 * Firefox throws NS_ERROR_FAILURE when localStorage/sessionStorage is blocked
 * or its database is corrupt. That exception during render unmounts React.
 * Chrome still exposes working storage in the same situation.
 */

function createMemoryStorage() {
  const items = new Map()
  return {
    get length() {
      return items.size
    },
    key(index) {
      const keys = Array.from(items.keys())
      return keys[index] ?? null
    },
    getItem(key) {
      const stored = items.get(String(key))
      return stored === undefined ? null : stored
    },
    setItem(key, value) {
      items.set(String(key), String(value))
    },
    removeItem(key) {
      items.delete(String(key))
    },
    clear() {
      items.clear()
    },
  }
}

function isQuotaError(error) {
  const name = error?.name || ''
  return name === 'QuotaExceededError'
    || name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || error?.code === 22
    || error?.code === 1014
}

let warned = false

function warnUnavailable() {
  if (warned) return
  warned = true
  console.warn('ذخیره‌سازی مرورگر در دسترس نیست؛ داده‌های این نشست فقط تا بستن زبانه می‌مانند.')
}

function bindStorage(nativeName) {
  const memory = createMemoryStorage()
  let useMemory = false

  function attempt(run) {
    if (useMemory) return run(memory)

    let native
    try {
      native = window[nativeName]
      if (!native) throw new Error('Storage unavailable')
    } catch (error) {
      if (isQuotaError(error)) throw error
      useMemory = true
      warnUnavailable()
      return run(memory)
    }

    try {
      return run(native)
    } catch (error) {
      if (isQuotaError(error)) throw error
      useMemory = true
      warnUnavailable()
      return run(memory)
    }
  }

  return {
    get length() {
      return attempt((storage) => storage.length)
    },
    key(index) {
      return attempt((storage) => storage.key(index))
    },
    getItem(key) {
      return attempt((storage) => storage.getItem(key))
    },
    setItem(key, value) {
      return attempt((storage) => storage.setItem(key, value))
    },
    removeItem(key) {
      return attempt((storage) => storage.removeItem(key))
    },
    clear() {
      return attempt((storage) => storage.clear())
    },
  }
}

export const safeLocalStorage = bindStorage('localStorage')
export const safeSessionStorage = bindStorage('sessionStorage')
