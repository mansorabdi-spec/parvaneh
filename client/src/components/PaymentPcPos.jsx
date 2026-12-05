import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { readLocalPos } from '../lib/localPos'
import { toast } from 'react-toastify'

function resultLines(data) {
  if (!data) return []
  const pan = data.pan ? String(data.pan).replace(/D/gi, '*') : ''
  const rows = [
    ['کد پاسخ', data.responseCode],
    ['مبلغ', data.amount ? `${Number(data.amount).toLocaleString('fa-IR')} ریال` : ''],
    ['شماره مرجع', data.rrn],
    ['شماره پیگیری', data.stan],
    ['پایانه', data.terminalId],
    ['کارت', pan],
  ]
  return rows.filter(([, value]) => value)
}

export default function PaymentPcPos({ requestId, amount, disabled, onPaid, onBusyChange, children }) {
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState(null)

  useEffect(() => {
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  const applyResult = async (data) => {
    if (data.outcome === 'success' || data.paid) {
      const successText = data.printFailed
        ? 'پرداخت انجام شد اما رسید چاپ نشد.'
        : (data.message || 'پرداخت با موفقیت انجام شد.')
      setStatus({
        tone: 'success',
        text: successText,
        lines: resultLines(data),
        shouldInquiry: false
      })
      toast.success(successText, { position: 'top-center' })
      if (onPaid) {
        try { await onPaid() } catch { /* سابقه را بعداً می‌توان تازه کرد */ }
      }
      return
    }
    setStatus({
      tone: data.outcome === 'unknown' || data.shouldInquiry ? 'warn' : 'error',
      text: data.message || 'نتیجهٔ پرداخت از کارتخوان مشخص نشد',
      lines: resultLines(data),
      transactionId: data.transactionId || null,
      shouldInquiry: Boolean(data.shouldInquiry)
    })
  }

  const watchPayment = async (transactionId) => {
    const started = Date.now()
    while (Date.now() - started < 240000) {
      try {
        const res = await api.get(`/api/payments/pos/transactions/${transactionId}`, {
          timeout: 5000,
          validateStatus: () => true
        })
        const data = res.data || {}
        if (res.status >= 400 && !data.outcome) {
          setStatus({
            tone: 'error',
            text: data.message || `خواندن نتیجهٔ تراکنش ناموفق بود (${res.status})`,
            transactionId,
            shouldInquiry: false
          })
          return
        }
        if (data.outcome === 'pending') {
          if (data.message) {
            setStatus((prev) => ({ ...prev, tone: 'wait', text: data.message, transactionId }))
          }
        } else if (data.outcome) {
          await applyResult(data)
          return
        }
      } catch {
        // کارتخوان ممکن است هنوز در حال پایان تراکنش باشد.
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    setStatus({
      tone: 'warn',
      text: 'مهلت انتظار تمام شد. اگر پرداخت روی کارتخوان انجام شده، استعلام بگیرید.',
      transactionId,
      shouldInquiry: true
    })
  }

  const pay = async () => {
    if (!requestId) {
      toast.error('شناسه پرونده برای پرداخت با Pc Pos مشخص نیست.', { position: 'top-center' })
      return
    }
    setBusy(true)
    setStatus({ tone: 'wait', text: 'در حال پیدا کردن کارتخوان این رایانه...', shouldInquiry: false })
    const local = await readLocalPos()
    setStatus({ tone: 'wait', text: 'در حال فرستادن مبلغ به کارتخوان...', shouldInquiry: false })
    try {
      const res = await api.post('/api/payments/pos/purchase', {
        requestId: Number(requestId),
        ...(local ? { deviceNo: local.deviceNo } : {}),
      }, { timeout: 180000, validateStatus: () => true })
      const data = res.data || {}
      const ok = res.status >= 200 && res.status < 300
      if (data.outcome === 'pending' && data.transactionId) {
        const amountText = Number(data.amount || amount || 0).toLocaleString('fa-IR')
        setStatus({
          tone: 'wait',
          text: data.message || `مبلغ ${amountText} ریال روی کارتخوان است. کارت را بکشید و رمز را وارد کنید. نتیجهٔ تراکنش بعد از پایان کار همین‌جا می‌آید.`,
          shouldInquiry: false,
          transactionId: data.transactionId
        })
        await watchPayment(data.transactionId)
        return
      }
      if (!ok && !data.outcome) {
        setStatus({ tone: 'error', text: data.message || 'خطای سرور', shouldInquiry: false })
        return
      }
      await applyResult(data)
    } catch {
      setStatus({
        tone: 'warn',
        text: 'ارتباط با سرور قطع شد. اگر مبلغ روی کارتخوان آمده، پرداخت را همان‌جا تمام کنید؛ نتیجه را بعداً استعلام کنید.',
        shouldInquiry: false
      })
    } finally {
      setBusy(false)
    }
  }

  const inquire = async () => {
    if (!status?.transactionId) return
    setBusy(true)
    setStatus((prev) => ({ ...prev, tone: 'wait', text: 'در حال استعلام آخرین وضعیت دستگاه...' }))
    try {
      const res = await api.post('/api/payments/pos/inquiry', {
        transactionId: status.transactionId
      }, { timeout: 180000, validateStatus: () => true })
      const data = res.data || {}
      if (res.status >= 400 && !data.outcome) {
        setStatus((prev) => ({
          ...prev,
          tone: 'error',
          text: data.message || 'استعلام وضعیت پرداخت ناموفق بود',
          shouldInquiry: true
        }))
        return
      }
      await applyResult(data)
    } catch {
      setStatus((prev) => ({
        ...prev,
        tone: 'warn',
        text: 'استعلام به کارتخوان نرسید. اگر پرداخت انجام شده، کمی بعد دوباره استعلام بگیرید.',
        shouldInquiry: true
      }))
    } finally {
      setBusy(false)
    }
  }

  const button = status?.shouldInquiry ? (
    <button
      type="button"
      className="btn"
      disabled={busy || !requestId}
      onClick={inquire}
      style={{ background: busy ? '#9ca3af' : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)', color: '#fff', fontWeight: 'bold', border: 'none', flex: '1 1 180px' }}
    >
      {busy ? 'در حال استعلام...' : 'استعلام وضعیت پرداخت'}
    </button>
  ) : status?.tone === 'success' ? null : (
    <button
      type="button"
      className="btn"
      disabled={disabled || !requestId || busy}
      onClick={pay}
      style={{ background: busy ? '#9ca3af' : 'linear-gradient(135deg, #10b981 0%, #059669 100%)', color: '#fff', fontWeight: 'bold', border: 'none', flex: '1 1 180px' }}
    >
      {busy
        ? (status?.tone === 'wait' ? 'منتظر نتیجه کارتخوان...' : 'در حال ارتباط با دستگاه...')
        : 'پرداخت از طریق Pc Pos'}
    </button>
  )

  const statusBox = status ? (
    <div
      style={{
        marginBottom: '12px',
        padding: '12px',
        borderRadius: '10px',
        textAlign: 'center',
        fontWeight: 600,
        background: status.tone === 'success' ? '#d1fae5' : status.tone === 'wait' ? '#eff6ff' : status.tone === 'warn' ? '#fff7ed' : '#fef2f2',
        color: status.tone === 'success' ? '#065f46' : status.tone === 'wait' ? '#1d4ed8' : status.tone === 'warn' ? '#c2410c' : '#b91c1c'
      }}
    >
      {status.text}
      {status.lines?.length > 0 && (
        <div style={{ marginTop: '8px', fontWeight: 600, lineHeight: 1.8 }}>
          {status.lines.map(([label, value]) => (
            <div key={label}>{label}: {value}</div>
          ))}
        </div>
      )}
    </div>
  ) : null

  return (
    <>
      {statusBox}
      {children(button)}
    </>
  )
}
