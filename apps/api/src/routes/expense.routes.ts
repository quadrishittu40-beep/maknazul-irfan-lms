import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { incomeBetween } from "../services/finance.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("BURSAR", "ADMIN"));

export const CATEGORIES = ["Rent", "Utilities", "Internet and data", "Software and hosting", "Teaching materials", "Marketing", "Transport", "Repairs and maintenance", "Bank and payment charges", "Events", "Other"];

function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/* Lagos month "YYYY-MM" -> UTC instants */
function bounds(month: string) {
  const y = parseInt(month.slice(0, 4), 10);
  const m = parseInt(month.slice(5, 7), 10);
  return { from: new Date(Date.UTC(y, m - 1, 1) - 3600000), to: new Date(Date.UTC(y, m, 1) - 3600000), next: m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}` };
}

function shiftMonth(month: string, delta: number): string {
  const y = parseInt(month.slice(0, 4), 10);
  const m = parseInt(month.slice(5, 7), 10) - 1 + delta;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function salariesPaid(month: string): Promise<number> {
  const agg = await prisma.payrollLine.aggregate({ where: { status: "PAID", run: { period: month } }, _sum: { net: true } });
  return Number(agg._sum.net || 0);
}

async function manualTotal(month: string): Promise<number> {
  const next = bounds(month).next;
  const agg = await prisma.expense.aggregate({ where: { date: { gte: `${month}-01`, lt: `${next}-01` } }, _sum: { amount: true } });
  return Number(agg._sum.amount || 0);
}

router.get("/", async (req, res) => {
  try {
    const nowMonth = lagosToday().slice(0, 7);
    const month = typeof req.query.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : nowMonth;
    const b = bounds(month);

    const [items, income, salaries] = await Promise.all([
      prisma.expense.findMany({ where: { date: { gte: `${month}-01`, lt: `${b.next}-01` } }, orderBy: [{ date: "desc" }, { createdAt: "desc" }], take: 500 }),
      incomeBetween(b.from, b.to),
      salariesPaid(month)
    ]);

    const byCat = new Map<string, number>();
    for (const x of items) byCat.set(x.category, (byCat.get(x.category) || 0) + Number(x.amount));
    if (salaries > 0) byCat.set("Staff salaries (payroll)", salaries);
    const categories = Array.from(byCat.entries()).map(([name, amount]) => ({ name, amount })).sort((a, b2) => b2.amount - a.amount);
    const expenses = categories.reduce((t, c) => t + c.amount, 0);

    /* six-month trend ending at this month */
    const trend: { month: string; income: number; expenses: number; net: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const mk = shiftMonth(month, -i);
      const bb = bounds(mk);
      const [inc, man, sal] = await Promise.all([incomeBetween(bb.from, bb.to), manualTotal(mk), salariesPaid(mk)]);
      trend.push({ month: mk, income: inc.total, expenses: man + sal, net: inc.total - man - sal });
    }

    const names = items.length ? await prisma.user.findMany({ where: { id: { in: Array.from(new Set(items.map((i) => i.recordedById))) } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const nm = new Map(names.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));

    return success(res, {
      month,
      categoriesList: CATEGORIES,
      income: { total: income.total, parts: income.parts },
      expenses: { total: expenses, manual: expenses - salaries, salaries, categories },
      net: income.total - expenses,
      trend,
      items: items.map((x) => ({ id: x.id, date: x.date, category: x.category, description: x.description, amount: Number(x.amount), by: nm.get(x.recordedById) || "" }))
    });
  } catch (e) {
    console.error("expenses load error:", e);
    return failure(res, "Unable to load the finance report.", 500);
  }
});

const addSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.string().trim().min(2).max(60),
  description: z.string().trim().min(2).max(200),
  amount: z.number().positive().max(1_000_000_000)
});

router.post("/", async (req: any, res) => {
  try {
    const p = addSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Enter the date, a category, a description and an amount above zero.", 400);
    if (p.data.date > lagosToday()) return failure(res, "The date cannot be in the future.", 400);
    const row = await prisma.expense.create({
      data: { date: p.data.date, category: p.data.category, description: p.data.description, amount: Math.round(p.data.amount * 100) / 100, recordedById: req.user.id },
      select: { id: true }
    });
    return success(res, { id: row.id }, 201);
  } catch (e) {
    console.error("expense add error:", e);
    return failure(res, "Unable to save the expense.", 500);
  }
});

router.delete("/:id", async (req: any, res) => {
  try {
    const x = await prisma.expense.findUnique({ where: { id: req.params.id }, select: { id: true, recordedById: true } });
    if (!x) return failure(res, "Expense not found.", 404);
    if (req.user.role !== "ADMIN" && x.recordedById !== req.user.id) return failure(res, "You can only delete your own entries.", 403);
    await prisma.expense.delete({ where: { id: x.id } });
    return success(res, { ok: true });
  } catch (e) {
    console.error("expense delete error:", e);
    return failure(res, "Unable to delete the expense.", 500);
  }
});

export default router;
