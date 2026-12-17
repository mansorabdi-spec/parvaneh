import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'

const emptyFilters = {
  trackingNo: '',
  q: '',
  status: '',
  licenseTypeId: '',
  autoApproved: '',
  fromDate: '',
  toDate: ''
}

const inputStyle = { padding: '10px', border: '1px solid #d1d5db', borderRadius: '6px', fontSize: '14px', background: 'white', width: '100%' }
const minorButton = { padding: '8px 14px', border: '1px solid #d1d5db', borderRadius: '6px', background: 'white', cursor: 'pointer', fontSize: '13px' }
const thStyle = { border: '1px solid #d1d5db', padding: '12px 8px', textAlign: 'center', fontWeight: 'bold', whiteSpace: 'nowrap' }
const tdStyle = { border: '1px solid #d1d5db', padding: '10px 8px', textAlign: 'center', whiteSpace: 'nowrap' }

function formatAmount(value) {
  if (value === null || value === undefined || value === '') return '-'
  const number = Number(value)
  return Number.isNaN(number) ? String(value) : number.toLocaleString('fa-IR')
}

function formatDateTime(value) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  return `${date.toLocaleDateString('fa-IR')} ${date.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}`
}

function applicantOf(row) {
  return row.companyName || row.personName || '-'
}

export default function AdminAutoReceiptApprovals() {
  const [draft, setDraft] = useState(emptyFilters)
  const [filters, setFilters] = useState(emptyFilters)
  const [page, setPage] = useState(1)
  const [licenseTypes, setLicenseTypes] = useState([])
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api.get('/api/lookups/values?categoryKey=LicenseType')
      .then(({ data }) => setLicenseTypes(Array.isArray(data) ? data : []))
      .catch(() => setLicenseTypes([]))
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    api.get('/api/reports/auto-receipt-approvals', {
      params: {
        page,
        pageSize: 50,
        trackingNo: filters.trackingNo || undefined,
        q: filters.q || undefined,
        status: filters.status || undefined,
        autoApproved: filters.autoApproved || undefined,
        licenseTypeId: filters.licenseTypeId || undefined,
        fromDate: filters.fromDate || undefined,
        toDate: filters.toDate || undefined
      }
    })
      .then(({ data }) => {
        if (!cancelled) setResult(data)
      })
      .catch((err) => {
        if (!cancelled) {
          setResult(null)
          setError(err.response?.data?.message || 'بارگذاری گزارش ناموفق بود.')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [filters, page])

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1

  function applyFilters(event) {
    event.preventDefault()
    setPage(1)
    setFilters({ ...draft })
  }

  return (
    <div className="box" style={{ padding: '24px' }} dir="rtl">
      <div className="box-title" style={{ background: '#0f766e', color: 'white', padding: '12px 16px', borderRadius: '8px 8px 0 0', marginBottom: '16px' }}>
        تایید خودکار فیش غیر از پوز
      </div>
      <p style={{ margin: '0 0 16px', color: '#4b5563', fontSize: '14px' }}>
        همه پرونده‌هایی که OCR فیش بانکی‌شان را خوانده است. با فیلتر زیر فقط پرونده‌هایی را ببینید که وضعیت فیش بانکی‌شان به‌صورت خودکار تایید شده است.
      </p>

      <form onSubmit={applyFilters} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '16px' }}>
        <input
          value={draft.trackingNo}
          onChange={(event) => setDraft((prev) => ({ ...prev, trackingNo: event.target.value }))}
          placeholder="شماره پروانه"
          style={inputStyle}
        />
        <input
          value={draft.q}
          onChange={(event) => setDraft((prev) => ({ ...prev, q: event.target.value }))}
          placeholder="نام، کد ملی، شناسه شرکت یا شماره رسید"
          style={inputStyle}
        />
        <select value={draft.licenseTypeId} onChange={(event) => setDraft((prev) => ({ ...prev, licenseTypeId: event.target.value }))} style={inputStyle}>
          <option value="">همه انواع پروانه</option>
          {licenseTypes.map((item) => (
            <option key={item.Id || item.ID} value={item.Id || item.ID}>{item.Name}</option>
          ))}
        </select>
        <select value={draft.autoApproved} onChange={(event) => setDraft((prev) => ({ ...prev, autoApproved: event.target.value }))} style={inputStyle}>
          <option value="">همه بررسی‌های OCR</option>
          <option value="yes">فیش بانکی تایید خودکار شده</option>
          <option value="no">فیش بانکی تایید خودکار نشده</option>
        </select>
        <select value={draft.status} onChange={(event) => setDraft((prev) => ({ ...prev, status: event.target.value }))} style={inputStyle}>
          <option value="">همه وضعیت‌های فعلی</option>
          <option value="InProgress">در جریان</option>
          <option value="Approved">تایید شده</option>
          <option value="Rejected">رد شده</option>
          <option value="FixDeficiency">رفع نقص</option>
          <option value="Cancelled">ابطال شده</option>
        </select>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          بررسی از تاریخ
          <input type="date" value={draft.fromDate} onChange={(event) => setDraft((prev) => ({ ...prev, fromDate: event.target.value }))} style={{ ...inputStyle, marginTop: 4 }} />
        </label>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          بررسی تا تاریخ
          <input type="date" value={draft.toDate} onChange={(event) => setDraft((prev) => ({ ...prev, toDate: event.target.value }))} style={{ ...inputStyle, marginTop: 4 }} />
        </label>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'end' }}>
          <button type="submit" style={{ ...minorButton, background: '#0f766e', color: 'white', borderColor: '#0f766e' }}>نمایش</button>
          <button
            type="button"
            style={minorButton}
            onClick={() => {
              setDraft(emptyFilters)
              setPage(1)
              setFilters(emptyFilters)
            }}
          >
            پاک کردن
          </button>
        </div>
      </form>

      {error && <div style={{ color: '#b91c1c', marginBottom: 12 }}>{error}</div>}
      <div style={{ marginBottom: 12, fontSize: '14px' }}>
        {loading ? 'در حال بارگذاری...' : `${(result?.total || 0).toLocaleString('fa-IR')} پرونده`}
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
          <thead style={{ background: '#f3f4f6' }}>
            <tr>
              {['شماره پروانه', 'نوع پروانه', 'عملیات', 'متقاضی', 'پلاک', 'مبلغ', 'شماره رسید', 'تاریخ پرداخت', 'نتیجه OCR', 'تایید خودکار فیش', 'تاریخ بررسی', 'وضعیت فعلی', 'پرونده'].map((title) => (
                <th key={title} style={thStyle}>{title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!loading && (result?.rows || []).length === 0 ? (
              <tr>
                <td colSpan={13} style={{ ...tdStyle, color: '#6b7280' }}>پرونده‌ای که OCR بررسی کرده باشد پیدا نشد</td>
              </tr>
            ) : (result?.rows || []).map((row, index) => (
              <tr key={row.historyId || row.requestId} style={{ background: index % 2 === 0 ? 'white' : '#f9fafb' }}>
                <td style={tdStyle}>{row.trackingNo || '-'}</td>
                <td style={tdStyle}>{row.licenseTypeName || '-'}</td>
                <td style={tdStyle}>{row.operationTypeName || '-'}</td>
                <td style={tdStyle}>
                  <div>{applicantOf(row)}</div>
                  <div style={{ color: '#6b7280', fontSize: '12px' }}>{row.companyNationalId || row.nationalCode || ''}</div>
                </td>
                <td style={tdStyle}>{row.plate || '-'}</td>
                <td style={tdStyle}>{formatAmount(row.amount)}</td>
                <td style={tdStyle}>{row.receiptNo || '-'}</td>
                <td style={tdStyle}>{row.payDate || '-'}</td>
                <td style={{ ...tdStyle, whiteSpace: 'normal', minWidth: 180 }} title={row.notes || ''}>{row.reviewResult || '-'}</td>
                <td style={tdStyle}>{row.autoApproved ? 'بله' : 'خیر'}</td>
                <td style={tdStyle}>{formatDateTime(row.approvedAt)}</td>
                <td style={tdStyle}>{row.statusLabel || '-'}</td>
                <td style={tdStyle}>
                  <Link to={`/workflow/request/${row.requestId}`}>مشاهده</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', marginTop: '16px' }}>
          <button type="button" onClick={() => setPage((current) => current - 1)} disabled={page <= 1 || loading} style={minorButton}>قبلی</button>
          <span style={{ fontSize: '14px' }}>صفحه {page.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')}</span>
          <button type="button" onClick={() => setPage((current) => current + 1)} disabled={page >= totalPages || loading} style={minorButton}>بعدی</button>
        </div>
      )}
    </div>
  )
}
