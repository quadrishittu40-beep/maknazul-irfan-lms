/* Staff salary payroll. The bursar prepares, the admin approves, the bursar marks each salary paid. */
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { sendMail } from "../services/mail.service";
import {
  currentPeriodLagos, emailPayslip, naira, netPay, num, payrollSheetPdf, payslipPdf, periodLabel, transfersCsv, validPeriod
} from "../services/payroll.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("BURSAR", "ADMIN"));

const STAFF_ROLES = ["ADMIN", "TEACHER", "BURSAR"];

function money(v: any) {
  return num(v);
}

function lineOut(l: any) {
  return {
    id: l.id, userId: l.userId, staffName: l.staffName, staffRole: l.staffRole, email: l.email,
    basic: money(l.basic), allowances: money(l.allowances), bonus: money(l.bonus), deductions: money(l.deductions), net: money(l.net),
    bankName: l.bankName, accountNumber: l.accountNumber, accountName: l.accountName, note: l.note,
    status: l.status, paidAt: l.paidAt, reference: l.reference
  };
}

function runOut(r: any) {
  const lines = (r.lines || []).map(lineOut);
  return {
    id: r.id, period: r.period, label: periodLabel(r.period), status: r.status, note: r.note,
    approvedAt: r.approvedAt, paidAt: r.paidAt, createdAt: r.createdAt,
    count: lines.length,
    paidCount: lines.filter((l: any) => l.status === "PAID").length,
    total: lines.reduce((s: number, l: any) => s + l.net, 0),
    lines
  };
}

async function loadRun(id: string) {
  return prisma.payrollRun.findUnique({ where: { id }, include: { lines: { orderBy: { staffName: "asc" } } } });
}

/* ---------- staff pay settings ---------- */
router.get("/staff", async (_req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { role: { in: STAFF_ROLES as any }, isActive: true },
      orderBy: [{ role: "asc" }, { firstName: "asc" }],
      select: { id: true, email: true, firstName: true, lastName: true, role: true }
    });
    const pays = await prisma.staffPay.findMany({ where: { userId: { in: users.map((u) => u.id) } } });
    const map = new Map(pays.map((p) => [p.userId, p]));
    const staff = users.map((u) => {
      const p: any = map.get(u.id);
      return {
        userId: u.id, name: `${u.firstName} ${u.lastName}`.trim(), email: u.email, role: u.role,
        basicSalary: p ? money(p.basicSalary) : 0, allowances: p ? money(p.allowances) : 0,
        bankName: p?.bankName || "", accountNumber: p?.accountNumber || "", accountName: p?.accountName || "",
        active: p ? p.active : true, note: p?.note || ""
      };
    });
    return success(res, { staff });
  } catch (e) {
    console.error("payroll staff error:", e);
    return failure(res, "Unable to load the staff list.", 500);
  }
});

const paySchema = z.object({
  basicSalary: z.coerce.number().min(0).max(100000000),
  allowances: z.coerce.number().min(0).max(100000000).default(0),
  bankName: z.string().trim().max(80).optional().default(""),
  accountNumber: z.string().trim().max(20).optional().default(""),
  accountName: z.string().trim().max(120).optional().default(""),
  active: z.boolean().optional().default(true),
  note: z.string().trim().max(200).optional().default("")
});

router.put("/staff/:userId", requireRole("BURSAR"), async (req, res) => {
  const p = paySchema.safeParse(req.body);
  if (!p.success) return failure(res, "Please check the salary and bank details.", 422);
  const d = p.data;
  if (d.accountNumber && !/^\d{10}$/.test(d.accountNumber)) return failure(res, "A Nigerian account number has 10 digits.", 422);
  try {
    const u = await prisma.user.findUnique({ where: { id: String(req.params.userId) }, select: { id: true, role: true } });
    if (!u || !STAFF_ROLES.includes(String(u.role))) return failure(res, "Staff member not found.", 404);
    const data = {
      basicSalary: d.basicSalary, allowances: d.allowances, bankName: d.bankName || null, accountNumber: d.accountNumber || null,
      accountName: d.accountName || null, active: d.active, note: d.note || null
    };
    await prisma.staffPay.upsert({ where: { userId: u.id }, create: { userId: u.id, ...data }, update: data });
    return success(res, { saved: true });
  } catch (e) {
    console.error("payroll staff save error:", e);
    return failure(res, "Unable to save.", 500);
  }
});

/* ---------- payroll runs ---------- */
router.get("/runs", async (_req, res) => {
  try {
    const runs = await prisma.payrollRun.findMany({ orderBy: { period: "desc" }, take: 36, include: { lines: true } });
    return success(res, { runs: runs.map((r) => { const o = runOut(r); (o as any).lines = undefined; return o; }), currentPeriod: currentPeriodLagos() });
  } catch (e) {
    console.error("payroll runs error:", e);
    return failure(res, "Unable to load payrolls.", 500);
  }
});

router.get("/runs/:id", async (req, res) => {
  try {
    const r = await loadRun(String(req.params.id));
    if (!r) return failure(res, "Payroll not found.", 404);
    return success(res, { run: runOut(r) });
  } catch (e) {
    console.error("payroll run error:", e);
    return failure(res, "Unable to load the payroll.", 500);
  }
});

router.post("/runs", requireRole("BURSAR"), async (req: any, res) => {
  const period = String(req.body?.period || currentPeriodLagos());
  if (!validPeriod(period)) return failure(res, "Choose a valid month.", 422);
  try {
    if (await prisma.payrollRun.findUnique({ where: { period }, select: { id: true } })) {
      return failure(res, `A payroll for ${periodLabel(period)} already exists.`, 409);
    }
    const users = await prisma.user.findMany({
      where: { role: { in: STAFF_ROLES as any }, isActive: true },
      select: { id: true, email: true, firstName: true, lastName: true, role: true }
    });
    const pays = await prisma.staffPay.findMany({ where: { userId: { in: users.map((u) => u.id) }, active: true } });
    const payMap = new Map(pays.map((p) => [p.userId, p]));
    const lines = users
      .filter((u) => payMap.has(u.id) && money(payMap.get(u.id)!.basicSalary) > 0)
      .map((u) => {
        const p: any = payMap.get(u.id);
        return {
          userId: u.id, staffName: `${u.firstName} ${u.lastName}`.trim(), staffRole: String(u.role), email: u.email,
          basic: p.basicSalary, allowances: p.allowances, bonus: 0, deductions: 0,
          net: netPay(p.basicSalary, p.allowances, 0, 0),
          bankName: p.bankName, accountNumber: p.accountNumber, accountName: p.accountName
        };
      });
    if (!lines.length) return failure(res, "No staff has a salary yet. Set the salaries first.", 400);
    const run = await prisma.payrollRun.create({ data: { period, preparedById: req.user.id, lines: { create: lines } }, include: { lines: { orderBy: { staffName: "asc" } } } });
    return success(res, { run: runOut(run) }, 201);
  } catch (e) {
    console.error("payroll create error:", e);
    return failure(res, "Unable to prepare the payroll.", 500);
  }
});

router.delete("/runs/:id", requireRole("BURSAR"), async (req, res) => {
  try {
    const r = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) }, select: { status: true } });
    if (!r) return failure(res, "Payroll not found.", 404);
    if (r.status !== "DRAFT") return failure(res, "Only a draft payroll can be deleted.", 400);
    await prisma.payrollRun.delete({ where: { id: String(req.params.id) } });
    return success(res, { deleted: true });
  } catch (e) {
    console.error("payroll delete error:", e);
    return failure(res, "Unable to delete.", 500);
  }
});

const lineSchema = z.object({
  bonus: z.coerce.number().min(0).max(100000000).default(0),
  deductions: z.coerce.number().min(0).max(100000000).default(0),
  note: z.string().trim().max(120).optional().default("")
});

router.patch("/runs/:id/lines/:lineId", requireRole("BURSAR"), async (req, res) => {
  const p = lineSchema.safeParse(req.body);
  if (!p.success) return failure(res, "Please check the amounts.", 422);
  try {
    const run = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) }, select: { status: true } });
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "DRAFT") return failure(res, "This payroll is locked. Ask the admin to send it back for changes.", 400);
    const line = await prisma.payrollLine.findFirst({ where: { id: String(req.params.lineId), runId: String(req.params.id) } });
    if (!line) return failure(res, "Line not found.", 404);
    await prisma.payrollLine.update({
      where: { id: line.id },
      data: { bonus: p.data.bonus, deductions: p.data.deductions, note: p.data.note || null, net: netPay(line.basic, line.allowances, p.data.bonus, p.data.deductions) }
    });
    return success(res, { run: runOut((await loadRun(String(req.params.id)))!) });
  } catch (e) {
    console.error("payroll line error:", e);
    return failure(res, "Unable to save.", 500);
  }
});

/* ---------- approval steps ---------- */
router.post("/runs/:id/submit", requireRole("BURSAR"), async (req, res) => {
  try {
    const run = await loadRun(String(req.params.id));
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "DRAFT") return failure(res, "This payroll was already sent.", 400);
    await prisma.payrollRun.update({ where: { id: run.id }, data: { status: "SUBMITTED", note: null } });
    const total = run.lines.reduce((s, l) => s + num(l.net), 0);
    const admins = await prisma.user.findMany({ where: { role: "ADMIN" as any, isActive: true }, select: { email: true, firstName: true } });
    for (const a of admins) {
      sendMail(a.email, `Payroll for ${periodLabel(run.period)} is waiting for your approval`,
        `Assalamu alaikum ${a.firstName},\n\nThe bursar has prepared the staff payroll for ${periodLabel(run.period)}.\nStaff: ${run.lines.length}\nTotal net pay: ${naira(total)}\n\nPlease log in, open Staff Payroll and approve it.\n\nMAKNAZUL IRFAN ACADEMY`).catch(() => {});
    }
    return success(res, { status: "SUBMITTED" });
  } catch (e) {
    console.error("payroll submit error:", e);
    return failure(res, "Unable to send for approval.", 500);
  }
});

router.post("/runs/:id/approve", requireRole("ADMIN"), async (req: any, res) => {
  try {
    const run = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) } });
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "SUBMITTED") return failure(res, "Only a payroll waiting for approval can be approved.", 400);
    await prisma.payrollRun.update({ where: { id: run.id }, data: { status: "APPROVED", approvedById: req.user.id, approvedAt: new Date() } });
    const bursars = await prisma.user.findMany({ where: { role: "BURSAR" as any, isActive: true }, select: { email: true, firstName: true } });
    for (const b of bursars) {
      sendMail(b.email, `Payroll for ${periodLabel(run.period)} is approved`,
        `Assalamu alaikum ${b.firstName},\n\nThe admin approved the staff payroll for ${periodLabel(run.period)}. You can now pay the staff and mark each salary as paid. Payslips are emailed to each staff member automatically.\n\nMAKNAZUL IRFAN ACADEMY`).catch(() => {});
    }
    return success(res, { status: "APPROVED" });
  } catch (e) {
    console.error("payroll approve error:", e);
    return failure(res, "Unable to approve.", 500);
  }
});

router.post("/runs/:id/reject", requireRole("ADMIN"), async (req, res) => {
  try {
    const run = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) } });
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "SUBMITTED" && run.status !== "APPROVED") return failure(res, "This payroll cannot be sent back.", 400);
    const paid = await prisma.payrollLine.count({ where: { runId: run.id, status: "PAID" } });
    if (paid) return failure(res, "Some salaries are already paid, so it cannot be sent back.", 400);
    const note = String(req.body?.note || "").trim().slice(0, 200) || "Please review and send again.";
    await prisma.payrollRun.update({ where: { id: run.id }, data: { status: "DRAFT", approvedById: null, approvedAt: null, note } });
    return success(res, { status: "DRAFT" });
  } catch (e) {
    console.error("payroll reject error:", e);
    return failure(res, "Unable to send back.", 500);
  }
});

async function settleRun(runId: string) {
  const left = await prisma.payrollLine.count({ where: { runId, status: { not: "PAID" } } });
  if (left === 0) await prisma.payrollRun.update({ where: { id: runId }, data: { status: "PAID", paidAt: new Date() } });
}

router.post("/runs/:id/lines/:lineId/paid", requireRole("BURSAR"), async (req, res) => {
  try {
    const run = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) }, select: { id: true, status: true, period: true } });
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "APPROVED") return failure(res, "The admin must approve the payroll before salaries are paid.", 400);
    const line = await prisma.payrollLine.findFirst({ where: { id: String(req.params.lineId), runId: run.id } });
    if (!line) return failure(res, "Line not found.", 404);
    if (line.status === "PAID") return failure(res, "Already marked as paid.", 400);
    const reference = String(req.body?.reference || "").trim().slice(0, 60) || null;
    const upd = await prisma.payrollLine.update({ where: { id: line.id }, data: { status: "PAID", paidAt: new Date(), reference } });
    await settleRun(run.id);
    const mailed = await emailPayslip(upd as any, run.period);
    return success(res, { paid: true, emailed: mailed });
  } catch (e) {
    console.error("payroll paid error:", e);
    return failure(res, "Unable to mark as paid.", 500);
  }
});

router.post("/runs/:id/pay-all", requireRole("BURSAR"), async (req, res) => {
  try {
    const run = await prisma.payrollRun.findUnique({ where: { id: String(req.params.id) }, select: { id: true, status: true, period: true } });
    if (!run) return failure(res, "Payroll not found.", 404);
    if (run.status !== "APPROVED") return failure(res, "The admin must approve the payroll before salaries are paid.", 400);
    const pending = await prisma.payrollLine.findMany({ where: { runId: run.id, status: { not: "PAID" } } });
    let mailed = 0;
    for (const l of pending) {
      const upd = await prisma.payrollLine.update({ where: { id: l.id }, data: { status: "PAID", paidAt: new Date() } });
      if (await emailPayslip(upd as any, run.period)) mailed++;
    }
    await settleRun(run.id);
    return success(res, { paid: pending.length, emailed: mailed });
  } catch (e) {
    console.error("payroll pay-all error:", e);
    return failure(res, "Unable to mark as paid.", 500);
  }
});

/* ---------- downloads ---------- */
router.get("/runs/:id/sheet.pdf", async (req, res) => {
  try {
    const r = await loadRun(String(req.params.id));
    if (!r) return failure(res, "Payroll not found.", 404);
    const buf = await payrollSheetPdf(r.period, r.status, r.lines as any);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="payroll-${r.period}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(buf);
  } catch (e) {
    console.error("payroll sheet error:", e);
    return failure(res, "Unable to create the PDF.", 500);
  }
});

router.get("/runs/:id/transfers.csv", async (req, res) => {
  try {
    const r = await loadRun(String(req.params.id));
    if (!r) return failure(res, "Payroll not found.", 404);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="salary-transfers-${r.period}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(transfersCsv(r.lines as any));
  } catch (e) {
    console.error("payroll csv error:", e);
    return failure(res, "Unable to create the spreadsheet.", 500);
  }
});

router.get("/lines/:lineId/payslip.pdf", async (req, res) => {
  try {
    const line = await prisma.payrollLine.findUnique({ where: { id: String(req.params.lineId) }, include: { run: { select: { period: true } } } });
    if (!line) return failure(res, "Payslip not found.", 404);
    const buf = await payslipPdf(line as any, line.run.period);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="payslip-${line.run.period}.pdf"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(buf);
  } catch (e) {
    console.error("payslip error:", e);
    return failure(res, "Unable to create the payslip.", 500);
  }
});

export default router;
