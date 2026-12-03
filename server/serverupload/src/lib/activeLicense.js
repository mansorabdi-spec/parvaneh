/**
 * SQL fragment for queries aliased as VehicleRequests vr
 * with LookupValue ot on vr.OperationTypeId.
 *
 * An approved cancellation request stays Status = Approved, so it must not
 * be treated as a live license. The original issuance is then Cancelled,
 * and a new request of the same type is allowed.
 */
export const excludeCancelledLicenseSql = `
  AND ISNULL(ot.Name, N'') NOT LIKE N'%ابطال%'
  AND vr.Status NOT IN (N'Cancelled', N'Revoked')
  AND NOT EXISTS (
    SELECT 1
    FROM VehicleRequests cancelReq
    INNER JOIN LookupValue cancelOp ON cancelOp.Id = cancelReq.OperationTypeId
    WHERE LTRIM(RTRIM(cancelReq.TrackingNo)) = LTRIM(RTRIM(vr.TrackingNo))
      AND cancelOp.Name LIKE N'%ابطال%'
      AND cancelReq.Status IN (N'Approved', N'Completed')
  )
  AND NOT EXISTS (
    SELECT 1
    FROM LicenseCancellationRequests lcr
    WHERE lcr.RequestID = vr.RequestID
      AND lcr.Status = N'Approved'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM LicenseHistory cancelledHist
    WHERE LTRIM(RTRIM(cancelledHist.TrackingNo)) = LTRIM(RTRIM(vr.TrackingNo))
      AND cancelledHist.Status IN (N'Cancelled', N'Revoked')
      AND NOT EXISTS (
        SELECT 1
        FROM LicenseHistory laterActive
        WHERE LTRIM(RTRIM(laterActive.TrackingNo)) = LTRIM(RTRIM(vr.TrackingNo))
          AND laterActive.HistoryID > cancelledHist.HistoryID
          AND laterActive.Status = N'Active'
          AND laterActive.EventType IN (N'Issued', N'Renewed')
      )
  )
`
