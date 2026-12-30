import { Router } from 'express';
import { authRequired, requireRole } from '../../middleware/auth.js';
import { requirePageAccess } from '../../middleware/pageAccess.js';
import {
  getActivityLicenseReports,
  getVehicleDetailReport,
  getComprehensiveReportMeta,
  postComprehensiveReport,
  exportComprehensiveReport,
  getAutoReceiptApprovals,
  exportAutoReceiptApprovals,
  getNonPosReceiptSamples
} from '../../controllers/reports.controller.js';

const router = Router();

// Admin-only endpoints for reports
router.get('/activity-licenses', authRequired, requireRole('Admin'), getActivityLicenseReports);
router.get('/activity-licenses/:vehicleId', authRequired, requireRole('Admin'), getVehicleDetailReport);

router.get('/comprehensive/meta', authRequired, requirePageAccess('admin_reports_comprehensive'), getComprehensiveReportMeta);
router.post('/comprehensive', authRequired, requirePageAccess('admin_reports_comprehensive'), postComprehensiveReport);
router.post('/comprehensive/export', authRequired, requirePageAccess('admin_reports_comprehensive'), exportComprehensiveReport);
router.get('/auto-receipt-approvals', authRequired, requirePageAccess('admin_reports_auto_receipt'), getAutoReceiptApprovals);
router.get('/auto-receipt-approvals/export', authRequired, requirePageAccess('admin_reports_auto_receipt'), exportAutoReceiptApprovals);
router.get('/auto-receipt-approvals/samples', authRequired, requirePageAccess('admin_reports_auto_receipt'), getNonPosReceiptSamples);

export default router;
