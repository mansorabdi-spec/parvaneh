/**
 * superadmin edits requests from همه درخواست‌ها, same as Admin.
 * Operational RolePermissions were never copied when the role was created,
 * so save endpoints such as /api/persons/upsert rejected the deputy admin.
 */
export async function ensureSuperadminRolePermissions(pool) {
  await pool.request().query(`
    IF OBJECT_ID(N'dbo.RolePermissions', N'U') IS NULL
      RETURN;

    INSERT INTO dbo.RolePermissions (RoleName, PermissionKey, CanView, CanEdit)
    SELECT N'superadmin', a.PermissionKey, a.CanView, a.CanEdit
    FROM dbo.RolePermissions a
    WHERE a.RoleName = N'Admin'
      AND NOT EXISTS (
        SELECT 1
        FROM dbo.RolePermissions s
        WHERE s.RoleName = N'superadmin'
          AND s.PermissionKey = a.PermissionKey
      );

    UPDATE s
    SET CanView = a.CanView,
        CanEdit = a.CanEdit
    FROM dbo.RolePermissions s
    INNER JOIN dbo.RolePermissions a
      ON a.PermissionKey = s.PermissionKey
     AND a.RoleName = N'Admin'
    WHERE s.RoleName = N'superadmin'
      AND (s.CanView <> a.CanView OR s.CanEdit <> a.CanEdit);
  `);
}
