import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { hashPassword } from "../utils/password";
import { periodInfo } from "../services/termfee.service";
import { previewReminders, sendReminders } from "../services/feereminder.service";
import { emailReport, filterTransactions, listOwing, listTransactions, parseRange, summarise, toCsv } from "../services/bursar.service";

const router = Router();
router.use(requireAuth);

/* =========================================================
   ADMIN ONLY: create and list bursar accounts
========================================================= */
const createSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(100),
  phone: z.string().trim().max(40).optional()
});

router.get("/accounts", requireRole("ADMIN"), async (_req, res) => {
  try {
    const staff = await prisma.user.findMany({
      where: { role: "BURSAR" as any },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, firstName: true, lastName: true, phone: true, role: true, isActive: true, createdAt: true }
    });
    return success(res, { staff });
  } catch (e) {
    console.error("bursar accounts error:", e);
    return failure(res, "Unable to load bursar accounts.", 500);
  }
});

router.post("/accounts", requireRole("ADMIN"), async (req, res) => {
  const p = createSchema.safeParse(req.body);
  if (!p.success) return failure(res, "Please give a first name, last name, valid email and a password of at least 8 characters.", 422);
  const d = p.data;
  const email = d.email.toLowerCase();
  try {
    if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
      return failure(res, "An account with this email already exists.", 409);
    }
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await hashPassword(d.password),
        firstName: d.firstName,
        lastName: d.lastName,
        phone: d.phone || null,
        role: "BURSAR" as any
      },
      select: { id: true, email: true, firstName: true, lastName: true, role: true }
    });
    return success(res, { user }, 201);
  } catch (e) {
    console.error("bursar create error:", e);
    return failure(res, "Unable to create the account.", 500);
  }
});

/* =========================================================
   BURSAR (and admin): reports
========================================================= */
router.use(requireRole("BURSAR", "ADMIN"));

/* Certificate fees: every issued certificate with its fee status, and recording a cash / transfer payment */
router.get("/certificate-fees", async (_req, res) => {
  try {
    const rows = await prisma.certificate.findMany({
      orderBy: { issuedAt: "desc" },
      take: 300,
      include: {
        course: { select: { title: true } },
        student: { select: { matricNumber: true, user: { select: { firstName: true, lastName: true } } } }
      }
    });
    return success(res, {
      fee: Number(process.env.CERTIFICATE_FEE || 5000),
      certificates: rows.map((c) => ({
        id: c.id,
        number: c.certificateNumber,
        name: `${c.student.user.firstName} ${c.student.user.lastName}`.trim(),
        matric: c.student.matricNumber,
        course: c.course?.title || "Academic Programme",
        issuedAt: c.issuedAt,
        amount: Number(c.feeAmount || process.env.CERTIFICATE_FEE || 5000),
        status: c.feeStatus === "PAID" ? "PAID" : "UNPAID",
        provider: c.feeProvider,
        reference: c.feeStatus === "PAID" ? c.feeReference : null,
        paidAt: c.feePaidAt
      }))
    });
  } catch (e) {
    console.error("certificate fees error:", e);
    return failure(res, "Unable to load certificate fees.", 500);
  }
});

router.post("/certificate-fees/:id/record", async (req, res) => {
  try {
    const c = await prisma.certificate.findUnique({ where: { id: String(req.params.id) }, include: { student: { select: { userId: true } } } });
    if (!c) return failure(res, "Certificate not found.", 404);
    if (c.feeStatus === "PAID") return failure(res, "This certificate fee is already paid.", 400);
    const method = String(req.body?.method || "CASH") === "BANK_TRANSFER" ? "BANK_TRANSFER" : "CASH";
    const amount = Number(c.feeAmount || process.env.CERTIFICATE_FEE || 5000);
    await prisma.certificate.update({
      where: { id: c.id },
      data: {
        feeAmount: amount,
        feeStatus: "PAID",
        feeProvider: method as any,
        feeReference: `MAN-CRT-${Date.now()}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`,
        feePaidAt: new Date()
      }
    });
    await prisma.notification.create({
      data: { userId: c.student.userId, type: "PAYMENT", title: "Certificate fee received", message: "Your certificate fee was received. You can now download your certificate." }
    });
    return success(res, { message: "Payment recorded. The certificate can now be downloaded." });
  } catch (e) {
    console.error("certificate fee record error:", e);
    return failure(res, "Unable to record the payment.", 500);
  }
});

/* Fee reminders (quarterly and exam fees) to students who owe, or to their parents */
router.get("/reminders/preview", async (_req, res) => {
  try {
    return success(res, await previewReminders());
  } catch (e) {
    console.error("bursar reminder preview error:", e);
    return failure(res, "Unable to check who owes.", 500);
  }
});

router.post("/reminders/send", async (_req, res) => {
  const out = await sendReminders({ manual: true });
  return success(res, out);
});

function filtersFrom(q: any) {
  return { type: String(q.type || ""), status: String(q.status || ""), q: String(q.q || "") };
}

router.get("/summary", async (req, res) => {
  try {
    const range = parseRange(req.query);
    const rows = await listTransactions(range);
    const out: any = { label: range.label, period: range.period, ...summarise(rows), transactions: rows.length };
    if (range.period) {
      const o = await listOwing(range.period);
      out.tuition = { expected: o.expected, collected: o.collected, outstanding: o.outstanding, paidCount: o.paidCount, owingCount: o.owingCount };
    }
    return success(res, out);
  } catch (e) {
    console.error("bursar summary error:", e);
    return failure(res, "Unable to load the summary.", 500);
  }
});

router.get("/transactions", async (req, res) => {
  try {
    const range = parseRange(req.query);
    const all = filterTransactions(await listTransactions(range), filtersFrom(req.query));
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 25));
    return success(res, {
      label: range.label,
      total: all.length,
      page,
      pages: Math.max(1, Math.ceil(all.length / limit)),
      rows: all.slice((page - 1) * limit, page * limit)
    });
  } catch (e) {
    console.error("bursar transactions error:", e);
    return failure(res, "Unable to load transactions.", 500);
  }
});

router.get("/transactions.csv", async (req, res) => {
  try {
    const range = parseRange(req.query);
    const all = filterTransactions(await listTransactions(range), filtersFrom(req.query));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="transactions-${(range.period || "range")}.csv"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(toCsv(all));
  } catch (e) {
    console.error("bursar csv error:", e);
    return failure(res, "Unable to create the spreadsheet.", 500);
  }
});

router.get("/owing", async (req, res) => {
  try {
    const period = periodInfo(String(req.query.period || "")).period;
    return success(res, await listOwing(period));
  } catch (e) {
    console.error("bursar owing error:", e);
    return failure(res, "Unable to load the list of students who owe.", 500);
  }
});

/* Exam fee: every student, paid and unpaid, for one exam session */
router.get("/exam-fees", async (req, res) => {
  try {
    const sessions = await prisma.examSession.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, session: true, term: true, fee: true, active: true }
    });
    const picked = sessions.find((x) => x.id === String(req.query.sessionId || "")) || sessions.find((x) => x.active) || sessions[0];
    if (!picked) return success(res, { sessions: [], selected: null, paid: [], unpaid: [], totals: null });
    const [students, regs] = await Promise.all([
      prisma.studentProfile.findMany({
        where: { status: { in: ["APPROVED", "ENROLLED"] as any }, user: { isActive: true } },
        select: {
          id: true, matricNumber: true, guardianName: true, guardianPhone: true,
          user: { select: { firstName: true, lastName: true, phone: true } },
          level: { select: { name: true } }
        },
        orderBy: { createdAt: "asc" }
      }),
      prisma.examRegistration.findMany({
        where: { examSessionId: picked.id },
        select: { studentId: true, status: true, amount: true, paidAt: true, provider: true, reference: true }
      })
    ]);
    const regBy = new Map(regs.map((r) => [r.studentId, r]));
    const fee = Number(picked.fee);
    const paid: any[] = [];
    const unpaid: any[] = [];
    for (const st of students) {
      const r = regBy.get(st.id);
      const base = {
        name: `${st.user.firstName} ${st.user.lastName}`.trim(),
        id: st.matricNumber || "",
        level: st.level?.name || "",
        phone: st.user.phone || st.guardianPhone || "",
        guardian: [st.guardianName, st.guardianPhone].filter(Boolean).join(" ")
      };
      if (r && r.status === "PAID") {
        paid.push({ ...base, amount: Number(r.amount), paidAt: r.paidAt, method: String(r.provider).replace("_", " "), reference: r.reference });
      } else {
        unpaid.push({ ...base, amount: fee, state: r ? "Started, not paid" : "Not started" });
      }
    }
    const paidTotal = paid.reduce((t, x) => t + x.amount, 0);
    return success(res, {
      sessions: sessions.map((x) => ({ id: x.id, title: `${x.title} (${x.session})`, fee: Number(x.fee), active: x.active })),
      selected: { id: picked.id, title: `${picked.title} (${picked.session})`, fee },
      paid, unpaid,
      totals: { students: students.length, paidCount: paid.length, unpaidCount: unpaid.length, collected: paidTotal, outstanding: unpaid.length * fee }
    });
  } catch (e) {
    console.error("bursar exam-fees error:", e);
    return failure(res, "Unable to load the exam fee list.", 500);
  }
});

router.post("/email-report", async (req: any, res) => {
  try {
    const range = parseRange(req.query);
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { email: true, firstName: true } });
    if (!me) return failure(res, "Account not found.", 404);
    const ok = await emailReport(me.email, me.firstName, range);
    return ok
      ? res.json({ success: true, message: `The report was sent to ${me.email}.` })
      : failure(res, "The email could not be sent. Check the email settings.", 400);
  } catch (e) {
    console.error("bursar email error:", e);
    return failure(res, "Unable to send the report.", 500);
  }
});

export default router;
