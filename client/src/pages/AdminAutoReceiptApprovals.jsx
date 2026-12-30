import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import ManualDateInput from '../components/ManualDateInput.jsx'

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

function sampleStatus(row) {
  if (row.checkStatus === 'Uploaded') return 'در انتظار بررسی'
  if (row.checkStatus === 'OcrFailed') return 'تصویر خوانده نشد'
  if (row.checkStatus === 'ServiceUnavailable') return 'سرویس OCR در دسترس نبود'
  if (row.autoApproved) return 'استخراج و تایید شد'
  if (row.amountMatched && row.receiptMatched && row.dateMatched) return 'استخراج شد'
  if (row.checkStatus === 'Extracted') return 'استخراج ناقص'
  return row.checkStatus || '-'
}

function yesNo(value) {
  if (value === true || value === 1) return 'بله'
  if (value === false || value === 0) return 'خیر'
  return '-'
}

function fileSizeLabel(bytes) {
  const value = Number(bytes)
  if (!value) return '-'
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toLocaleString('fa-IR', { maximumFractionDigits: 1 })} مگابایت`
  return `${Math.max(1, Math.round(value / 1024)).toLocaleString('fa-IR')} کیلوبایت`
}

export default function AdminAutoReceiptApprovals() {
  const [draft, setDraft] = useState(emptyFilters)
  const [filters, setFilters] = useState(emptyFilters)
  const [page, setPage] = useState(1)
  const [licenseTypes, setLicenseTypes] = useState([])
  const [result, setResult] = useState(null)
  const [samples, setSamples] = useState(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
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

  useEffect(() => {
    let cancelled = false
    api.get('/api/reports/auto-receipt-approvals/samples', { params: { page: 1, pageSize: 50 } })
      .then(({ data }) => {
        if (!cancelled) setSamples(data)
      })
      .catch(() => {
        if (!cancelled) setSamples(null)
      })
    return () => { cancelled = true }
  }, [filters, page])

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1

  function applyFilters(event) {
    event.preventDefault()
    setPage(1)
    setFilters({ ...draft })
  }

  async function exportExcel() {
    try {
      setExporting(true)
      setError('')
      const response = await api.get('/api/reports/auto-receipt-approvals/export', {
        params: {
          trackingNo: draft.trackingNo || undefined,
          q: draft.q || undefined,
          status: draft.status || undefined,
          autoApproved: draft.autoApproved || undefined,
          licenseTypeId: draft.licenseTypeId || undefined,
          fromDate: draft.fromDate || undefined,
          toDate: draft.toDate || undefined
        },
        responseType: 'blob'
      })
      const blob = new Blob([response.data], { type: 'application/vnd.ms-excel' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `تایید_خودکار_فیش_${new Date().toISOString().slice(0, 10)}.xls`
      link.click()
      URL.revokeObjectURL(link.href)
      if (response.headers?.['x-export-truncated'] === '1') {
        setError('خروجی اکسل حداکثر ۱۰٬۰۰۰ ردیف اول را شامل می‌شود.')
      }
    } catch (err) {
      let message = 'خطا در خروجی اکسل'
      const data = err.response?.data
      if (data instanceof Blob) {
        try {
          const text = await data.text()
          message = JSON.parse(text).message || message
        } catch {
          message = 'خطا در خروجی اکسل'
        }
      } else if (err.response?.data?.message) {
        message = err.response.data.message
      }
      setError(message)
    } finally {
      setExporting(false)
    }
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
          <option value="PaidAwaitingCompletion">در انتظار تکمیل</option>
          <option value="Cancelled">ابطال شده</option>
        </select>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          بررسی از تاریخ
          <ManualDateInput
            value={draft.fromDate}
            onChange={(value) => setDraft((prev) => ({ ...prev, fromDate: value }))}
            placeholder="1404/01/01"
            style={{ ...inputStyle, marginTop: 4 }}
          />
        </label>
        <label style={{ fontSize: '13px', color: '#374151' }}>
          بررسی تا تاریخ
          <ManualDateInput
            value={draft.toDate}
            onChange={(value) => setDraft((prev) => ({ ...prev, toDate: value }))}
            placeholder="1404/12/29"
            style={{ ...inputStyle, marginTop: 4 }}
          />
        </label>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'end' }}>
          <button type="submit" style={{ ...minorButton, background: '#0f766e', color: 'white', borderColor: '#0f766e' }}>نمایش</button>
          <button
            type="button"
            style={{ ...minorButton, background: '#10b981', color: 'white', borderColor: '#10b981' }}
            onClick={exportExcel}
            disabled={exporting || loading}
          >
            {exporting ? 'در حال تهیه خروجی...' : 'خروجی اکسل'}
          </button>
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

      <div style={{ marginTop: 32 }}>
        <h3 style={{ margin: '0 0 8px', fontSize: 16 }}>نمونه فایل‌های آپلودشده غیر از پوز</h3>
        <p style={{ margin: '0 0 12px', color: '#4b5563', fontSize: 13 }}>
          از این به بعد مشخصات هر تصویر فیش غیر از پوز و نتیجه استخراج در جدول موقت ذخیره می‌شود. ۵۰ مورد آخر را اینجا ببینید تا بعداً محدودیت آپلود بر اساس فایل‌های واقعی تنظیم شود.
        </p>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead style={{ background: '#f3f4f6' }}>
              <tr>
                {['زمان آپلود', 'شماره پروانه', 'نوع', 'ابعاد', 'حجم', 'نتیجه', 'مبلغ', 'رسید', 'تاریخ', 'خوانده‌شده', 'جمع‌بندی'].map((title) => (
                  <th key={title} style={thStyle}>{title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(samples?.rows || []).length === 0 ? (
                <tr>
                  <td colSpan={11} style={{ ...tdStyle, color: '#6b7280' }}>هنوز فایل غیر از پوزی ثبت نشده است</td>
                </tr>
              ) : samples.rows.map((row, index) => (
                <tr key={row.id} style={{ background: index % 2 === 0 ? 'white' : '#f9fafb' }}>
                  <td style={tdStyle}>{formatDateTime(row.createdAt)}</td>
                  <td style={tdStyle}>{row.trackingNo || '-'}</td>
                  <td style={tdStyle}>{(row.imageKind || '-').toUpperCase()}</td>
                  <td style={tdStyle}>{row.width && row.height ? `${row.width}×${row.height}` : '-'}</td>
                  <td style={tdStyle}>{fileSizeLabel(row.fileBytes)}</td>
                  <td style={tdStyle}>{sampleStatus(row)}</td>
                  <td style={tdStyle}>{yesNo(row.amountMatched)}</td>
                  <td style={tdStyle}>{yesNo(row.receiptMatched)}</td>
                  <td style={tdStyle}>{yesNo(row.dateMatched)}</td>
                  <td style={{ ...tdStyle, whiteSpace: 'normal', minWidth: 180 }}>
                    <div>مبلغ: {row.extractedAmounts || '-'}</div>
                    <div>رسید: {row.extractedReceiptNos || '-'}</div>
                    <div>تاریخ: {row.extractedPayDates || '-'}</div>
                  </td>
                  <td style={{ ...tdStyle, whiteSpace: 'normal', minWidth: 220 }}>{row.conclusion || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
