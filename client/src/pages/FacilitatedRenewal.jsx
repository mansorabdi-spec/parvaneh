import React, { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api } from '../lib/api.js'
import { renewalCompletionPath, renewalPaymentPath } from '../lib/facilitatedRenewal.js'

const TITLES = { activity: 'پروانه فعالیت', employment: 'پروانه اشتغال' }

const money = (n) => `${Number(n || 0).toLocaleString('fa-IR')} ریال`

function expiryText(days) {
  if (days == null) return ''
  if (days === 0) return 'امروز منقضی می‌شود'
  const n = Math.abs(days).toLocaleString('fa-IR')
  return days < 0 ? `${n} روز از انقضا گذشته است` : `${n} روز تا انقضا`
}

function plateText(p) {
  if (!p?.plateThreeDigits) return '-'
  return `${p.plateSerial2} ${p.plateLetter} ${p.plateThreeDigits} | ایران ${p.plateRegion2}`
}

const box = { border: '1px solid #e5e7eb', borderRadius: 10, padding: 20, marginBottom: 16, background: '#fff' }
const row = { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '4px 0' }

export default function FacilitatedRenewal({ kind }) {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.get(`/api/issue/facilitated/renewal/${kind}`)
      setData(res.data)
    } catch (e) {
      setData(null)
      setError(e?.response?.data?.message || 'خطا در دریافت پرونده‌های قابل تمدید')
    } finally {
      setLoading(false)
    }
  }, [kind])

  useEffect(() => {
    setError('')
    load()
  }, [load])

  const startPayment = async (item) => {
    if (busyId) return
    setBusyId(item.sourceRequestId)
    setError('')
    try {
      const { data: created } = await api.post(`/api/issue/facilitated/renewal/${kind}`, {
        sourceRequestId: item.sourceRequestId,
        amount: item.amount
      })
      navigate(created.status === 'PaidAwaitingCompletion'
        ? renewalCompletionPath(kind, created.requestId)
        : renewalPaymentPath(created.trackingNo, created.requestId))
    } catch (e) {
      setError(e?.response?.data?.message || 'ثبت درخواست تمدید انجام نشد')
      setBusyId(null)
      if (e?.response?.status === 409) load()
    }
  }

  const items = data?.items || []

  return (
    <div className="card" dir="rtl" style={{ maxWidth: 900, margin: '0 auto', padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>تمدید تسهیل‌شده {TITLES[kind]}</h2>
      <p style={{ color: '#4b5563', lineHeight: 1.9 }}>
        ابتدا مبلغ تمدید را پرداخت کنید. پس از پرداخت، اطلاعات و مدارک پرونده را تکمیل کنید تا برای تایید به کارشناسان مربوطه ارسال شود.
      </p>

      {error && <div role="alert" style={{ background: '#fee2e2', color: '#991b1b', padding: 12, borderRadius: 8, marginBottom: 16 }}>{error}</div>}
      {loading && <p>در حال بررسی پرونده‌ها و محاسبه مبلغ...</p>}

      {!loading && data && items.length === 0 && (
        <div style={{ ...box, background: '#f9fafb', textAlign: 'center', lineHeight: 1.9 }}>
          <strong>{TITLES[kind]} واجد شرایط تمدید برای شما یافت نشد.</strong>
          <div style={{ color: '#6b7280' }}>
            تمدید از {Number(data.windowDays).toLocaleString('fa-IR')} روز مانده به تاریخ انقضای پروانه امکان‌پذیر است.
          </div>
          <Link to="/">بازگشت به صفحه اصلی</Link>
        </div>
      )}

      {!loading && items.map(item => (
        <div key={item.sourceRequestId} style={box}>
          <h3 style={{ marginTop: 0 }}>شماره پروانه: {item.trackingNo}</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 24 }}>
            <div>
              <div style={row}><span>دارنده</span><span>{item.holderName || '-'}</span></div>
              <div style={row}><span>کد / شناسه ملی</span><span>{item.holderCode || '-'}</span></div>
              <div style={row}><span>پلاک</span><span>{plateText(item.plate)}</span></div>
              <div style={row}><span>ظرفیت</span><span>{item.capacityTon != null ? `${item.capacityTon} تن` : '-'}</span></div>
              <div style={row}><span>تاریخ انقضا</span><span>{item.expiryDate} ({expiryText(item.daysUntilExpiry)})</span></div>
            </div>

            {item.state === 'blocked' ? (
              <div style={{ background: '#fef3c7', color: '#92400e', padding: 12, borderRadius: 8, alignSelf: 'start' }}>{item.message}</div>
            ) : (
              <div style={{ background: '#f8fafc', padding: 12, borderRadius: 8 }}>
                <div style={row}><span>تعرفه تمدید</span><span>{money(item.amount)}</span></div>
                <div style={row}><span>مالیات بر ارزش افزوده (۱۰٪)</span><span>{money(item.vat)}</span></div>
                <div style={{ ...row, fontWeight: 700, borderTop: '1px solid #e5e7eb', marginTop: 6, paddingTop: 8 }}>
                  <span>{item.state === 'awaitingCompletion' ? 'مبلغ پرداخت‌شده' : 'مبلغ قابل پرداخت'}</span>
                  <span>{money(item.total)}</span>
                </div>
                {item.state === 'awaitingCompletion' && (
                  <p style={{ color: '#0369a1' }}>پرداخت انجام شده و پرونده در انتظار تکمیل است.</p>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ width: '100%', marginTop: 12, padding: '10px 16px', background: '#0284c7', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer', opacity: busyId ? 0.6 : 1 }}
                  disabled={!!busyId}
                  onClick={() => {
                    if (item.state === 'awaitingCompletion') navigate(renewalCompletionPath(kind, item.renewalRequestId))
                    else if (item.state === 'awaitingPayment') navigate(renewalPaymentPath(item.trackingNo, item.renewalRequestId))
                    else startPayment(item)
                  }}
                >
                  {item.state === 'awaitingCompletion'
                    ? 'تکمیل پرونده'
                    : busyId === item.sourceRequestId ? 'در حال ثبت...' : 'ادامه و پرداخت'}
                </button>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}
