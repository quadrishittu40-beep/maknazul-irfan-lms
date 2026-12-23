import { Router } from "express";
import { success, failure } from "../utils/http";
import { initializeCertificatePayment, verifyCertificatePayment } from "../services/payment.service";

import {
  listMyCertificates,
  getMyCertificate,
  listAllCertificates,
  issueCertificate
} from "../controllers/certificate.controller";

import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";

const router = Router();

/* =========================================================
   STUDENT CERTIFICATES
========================================================= */

router.get(
  "/my",
  requireAuth,
  requireRole("STUDENT"),
  listMyCertificates
);

router.get(
  "/my/:id",
  requireAuth,
  requireRole("STUDENT"),
  getMyCertificate
);

/* Pay the certificate fee online (Paystack) */
router.post("/my/:id/pay", requireAuth, requireRole("STUDENT"), async (req: any, res) => {
  try {
    return success(res, await initializeCertificatePayment(req.user.id, String(req.params.id)));
  } catch (e) {
    return failure(res, e instanceof Error ? e.message : "Unable to start the payment.", 400);
  }
});

router.get("/verify/:reference", requireAuth, requireRole("STUDENT"), async (req: any, res) => {
  try {
    const c = await verifyCertificatePayment(req.user.id, String(req.params.reference));
    return success(res, { paid: c.feeStatus === "PAID" });
  } catch (e) {
    return failure(res, e instanceof Error ? e.message : "Unable to verify the payment.", 400);
  }
});

/* =========================================================
   ADMIN CERTIFICATES
========================================================= */

router.get(
  "/admin/all",
  requireAuth,
  requireRole("ADMIN"),
  listAllCertificates
);

router.post(
  "/admin",
  requireAuth,
  requireRole("ADMIN"),
  issueCertificate
);

export default router;