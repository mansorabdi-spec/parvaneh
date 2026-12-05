export async function readLocalPos() {
  try {
    const res = await fetch('http://127.0.0.1:17831/pos', {
      signal: AbortSignal.timeout(1500),
    })
    if (!res.ok) return null
    const data = await res.json()
    const deviceNo = Number(data?.deviceNo)
    if (!Number.isInteger(deviceNo) || deviceNo < 1 || deviceNo > 999) return null
    return { deviceNo }
  } catch {
    return null
  }
}
