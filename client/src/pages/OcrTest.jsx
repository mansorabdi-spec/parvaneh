import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'

export default function OcrTest() {
  const [file, setFile] = useState(null)
  const [preview, setPreview] = useState('')
  const [text, setText] = useState('')
  const [seconds, setSeconds] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(null)

  useEffect(() => {
    let cancelled = false
    api.get('/api/ocr-test/health')
      .then(({ data }) => {
        if (!cancelled) setReady(data?.ready === true)
      })
      .catch(() => {
        if (!cancelled) setReady(false)
      })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!file || file.type === 'application/pdf') {
      setPreview('')
      return undefined
    }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  async function onSubmit(event) {
    event.preventDefault()
    if (!file) {
      setError('ابتدا یک عکس انتخاب کنید.')
      return
    }
    setBusy(true)
    setError('')
    setText('')
    setSeconds(null)
    try {
      const body = new FormData()
      body.append('file', file)
      const response = await api.post('/api/ocr-test', body, { timeout: 15 * 60 * 1000 })
      setText(response.data?.text || '')
      setSeconds(response.data?.seconds ?? null)
    } catch (err) {
      const data = err.response?.data
      setError(data?.detail ? `${data.error}\n${data.detail}` : data?.error || data?.message || 'خواندن عکس ناموفق بود.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div dir="rtl" style={{ maxWidth: 820, margin: '0 auto', padding: '8px 4px 24px' }}>
      <h1 style={{ marginBottom: 8 }}>تست تشخیص متن عکس</h1>
      <p style={{ marginTop: 0, color: '#64748b' }}>
        صفحه موقت. عکس را انتخاب کنید تا سامانه پروانه سرویس تشخیص متن را صدا بزند و متن را نشان دهد.
      </p>
      <p style={{ marginTop: 0 }}>
        وضعیت سرویس:{' '}
        {ready === null && 'در حال بررسی'}
        {ready === true && <strong style={{ color: '#15803d' }}>آماده</strong>}
        {ready === false && <strong style={{ color: '#b91c1c' }}>در دسترس نیست</strong>}
      </p>
      <form onSubmit={onSubmit} style={{ display: 'grid', gap: 12 }}>
        <input
          type="file"
          accept="image/*,.pdf"
          onChange={(event) => {
            setFile(event.target.files?.[0] || null)
            setText('')
            setError('')
            setSeconds(null)
          }}
        />
        {preview && (
          <img
            src={preview}
            alt="پیش‌نمایش عکس"
            style={{ maxWidth: '100%', maxHeight: 320, objectFit: 'contain', background: '#f8fafc', border: '1px solid #e2e8f0' }}
          />
        )}
        {file?.type === 'application/pdf' && <div>فایل انتخاب‌شده: {file.name}</div>}
        <button type="submit" disabled={busy || !file} style={{ width: 180, padding: '10px 16px' }}>
          {busy ? 'در حال خواندن...' : 'خواندن متن'}
        </button>
      </form>
      {error && (
        <pre style={{ whiteSpace: 'pre-wrap', color: '#b91c1c', background: '#fef2f2', padding: 12, marginTop: 16 }}>
          {error}
        </pre>
      )}
      {text && (
        <section style={{ marginTop: 16 }}>
          <h2 style={{ fontSize: '1.05rem' }}>
            متن خوانده‌شده{seconds != null ? ` (${seconds} ثانیه)` : ''}
          </h2>
          <pre style={{ whiteSpace: 'pre-wrap', background: '#f8fafc', border: '1px solid #e2e8f0', padding: 16, minHeight: 120 }}>
            {text}
          </pre>
        </section>
      )}
    </div>
  )
}
