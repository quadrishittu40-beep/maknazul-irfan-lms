import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { hashPassword } from "../utils/password";
import { periodInfo } from "../services/termfee.service";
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
