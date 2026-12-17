/* Staff (teachers, bursar, admin) see their own paid salaries and download their own payslips. */
import { Router } from "express";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { maskAccount, num, payslipPdf, periodLabel } from "../services/payroll.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("TEACHER", "BURSAR", "ADMIN"));

router.get("/", async (req: any, res) => {
  try {
    const lines = await prisma.payrollLine.findMany({
      where: { userId: req.user.id, status: "PAID" },
      include: { run: { select: { period: true } } },
      orderBy: { run: { period: "desc" } },
      take: 60
    });
    return success(res, {
      payslips: lines.map((l) => ({
        id: l.id,
        period: l.run.period,
        label: periodLabel(l.run.period),
        basic: num(l.basic),
        allowances: num(l.allowances),
        bonus: num(l.bonus),
        deductions: num(l.deductions),
        net: num(l.net),
        paidAt: l.paidAt,
        reference: l.reference || "",
        account: maskAccount(l.accountNumber),
        bankName: l.bankName || ""
      }))
    });
  } catch (e) {
    console.error("my-pay list error:", e);
    return failure(res, "Unable to load your payslips.", 500);
  }
});

router.get("/:lineId/payslip.pdf", async (req: any, res) => {
  try {
    const line = await prisma.payrollLine.findFirst({
      where: { id: String(req.params.lineId), userId: req.user.id, status: "PAID" },
      include: { run: { select: { period: true } } }
    });
    if (!line) return failure(res, "Payslip not found.", 404);
    const buf = await payslipPdf(line as any, line.run.period);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="payslip-${line.run.period}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(buf);
  } catch (e) {
    console.error("my-pay pdf error:", e);
    return failure(res, "Unable to create the payslip.", 500);
  }
});

export default router;
