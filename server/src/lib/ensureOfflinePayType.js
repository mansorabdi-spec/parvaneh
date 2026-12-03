import { getPool } from './db.js';

let ready = null;

/**
 * PayType on OfflinePayment:
 *   پوز | غیر از پوز
 * Nullable so older rows stay valid. New offline payments always send a value.
 */
export async function ensureOfflinePayType(existingPool) {
  if (!ready) {
    ready = (async () => {
      const pool = existingPool || await getPool();
      const exists = await pool.request().query(`
        SELECT OBJECT_ID(N'dbo.OfflinePayment', N'U') AS TableId
      `);
      if (!exists.recordset[0]?.TableId) return;

      await pool.request().query(`
        IF COL_LENGTH(N'dbo.OfflinePayment', N'PayType') IS NULL
        BEGIN
          ALTER TABLE dbo.OfflinePayment
          ADD PayType NVARCHAR(50) NULL;
        END
      `);
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}
