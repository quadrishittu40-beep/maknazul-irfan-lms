import { Router } from "express";

import {
  certificatePdf,
  profilePdf,
  resultsPdf,
  reportCardPdf,
  courseResultSheetPdf,
  performanceSummaryPdf,
  admissionLetterPdf,
  schemePdf,
  calendarPdf,
  examDocketPdf,
  receiptPdf,
  admissionReceiptPdf,
  termFeeReceiptPdf,
  receiptByReferencePdf,
  registrationReceiptPdf,
  financeReportPdf,
  idCardPdf,
  idCardJson
} from "../controllers/pdf.controller";

import { requireAuth } from "../middleware/auth";

const router = Router();

/* Public: receipt for the admission fee paid at sign-up (before an account exists) */
router.get("/receipt/reg/:reference", registrationReceiptPdf);

router.use(requireAuth);
router.get("/finance-report", financeReportPdf);

router.get("/certificate/:id", certificatePdf);
router.get("/profile", profilePdf);
router.get("/results", resultsPdf);
router.get("/reportcard", reportCardPdf);
router.get("/course-results/:courseId", courseResultSheetPdf);
router.get("/performance", performanceSummaryPdf);
router.get("/admission-letter", admissionLetterPdf);
router.get("/scheme/:courseId", schemePdf);
router.get("/calendar", calendarPdf);
router.get("/exam-docket", examDocketPdf);
router.get("/receipt/ref/:reference", receiptByReferencePdf);
router.get("/receipt/admission/:id", admissionReceiptPdf);
router.get("/receipt/termfee/:id", termFeeReceiptPdf);
router.get("/receipt/:id", requireAuth, receiptPdf);
router.get("/idcard", idCardPdf);
router.get("/idcard-data", idCardJson);

export default router;
