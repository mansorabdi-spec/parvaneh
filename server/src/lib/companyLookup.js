/**
 * Find an existing CompanyInfo row by national id or registration number.
 * Prefers the row that already has a CEO (ManagerNationalCode).
 */
export async function findExistingCompany(pool, sql, { nationalId, registrationNo }) {
  const nid = String(nationalId || '').trim();
  const reg = String(registrationNo || '').trim();

  if (!nid && !reg) {
    return null;
  }

  const result = await pool.request()
    .input('NationalId', sql.NVarChar(100), nid)
    .input('RegistrationNo', sql.NVarChar(100), reg)
    .query(`
      SELECT TOP 1
        NationalId,
        NationalCode,
        RegistrationNo,
        ManagerNationalCode
      FROM CompanyInfo
      WHERE
        (
          @NationalId <> N''
          AND LTRIM(RTRIM(NationalId)) = LTRIM(RTRIM(@NationalId))
        )
        OR (
          @RegistrationNo <> N''
          AND LTRIM(RTRIM(RegistrationNo)) = LTRIM(RTRIM(@RegistrationNo))
        )
      ORDER BY
        CASE WHEN @NationalId <> N'' AND LTRIM(RTRIM(NationalId)) = LTRIM(RTRIM(@NationalId)) THEN 0 ELSE 1 END,
        CASE WHEN NULLIF(LTRIM(RTRIM(ManagerNationalCode)), N'') IS NOT NULL THEN 0 ELSE 1 END,
        ISNULL(UpdatedAt, CreatedAt) DESC,
        NationalId
    `);

  return result.recordset?.[0] || null;
}
