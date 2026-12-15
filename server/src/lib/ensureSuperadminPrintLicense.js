/**
 * superadmin prints approved licenses from همه درخواست‌ها.
 * The print screens are gated by the print_license page permission.
 */
export async function ensureSuperadminPrintLicense(pool) {
  await pool.request().query(`
    IF NOT EXISTS (SELECT 1 FROM Pages WHERE PageKey = N'print_license')
    BEGIN
      INSERT INTO Pages (PageKey, PagePath, PageTitle, Description, IsActive)
      VALUES (
        N'print_license',
        N'/print-license',
        N'چاپ پروانه',
        N'چاپ پروانه فعالیت',
        1
      );
    END

    DECLARE @RoleId INT = (SELECT Id FROM Roles WHERE Name = N'superadmin');
    DECLARE @PageId INT = (SELECT Id FROM Pages WHERE PageKey = N'print_license');

    IF @RoleId IS NOT NULL AND @PageId IS NOT NULL
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM RolePagePermissions
        WHERE RoleId = @RoleId AND PageId = @PageId
      )
      BEGIN
        INSERT INTO RolePagePermissions (RoleId, PageId, CanAccess)
        VALUES (@RoleId, @PageId, 1);
      END
      ELSE
      BEGIN
        UPDATE RolePagePermissions
        SET CanAccess = 1
        WHERE RoleId = @RoleId AND PageId = @PageId;
      END
    END
  `);
}
