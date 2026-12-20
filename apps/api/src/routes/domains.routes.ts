/* Staff rate students on the Affective (behaviour) and Psychomotor (skills) domains for the report card. */
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { currentPeriod, periodInfo } from "../services/termfee.service";
import { AFFECTIVE_TRAITS, PSYCHOMOTOR_TRAITS, RATING_LABELS, loadDomains } from "../services/domain.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("ADMIN", "TEACHER"));

function cleanPeriod(p: any): string {
  const s = String(p || "");
  return /^\d{4}-Q[1-4]$/.test(s) ? s : currentPeriod().period;
}

router.get("/students", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    const users = await prisma.user.findMany({
      where: {
        role: "STUDENT" as any,
        isActive: true,
        studentProfile: { is: { status: { in: ["APPROVED", "ENROLLED", "GRADUATED"] as any } } },
        ...(q ? { OR: [
          { firstName: { contains: q, mode: "insensitive" } },
          { lastName: { contains: q, mode: "insensitive" } },
          { studentProfile: { is: { matricNumber: { contains: q, mode: "insensitive" } } } }
        ] } : {})
      },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      take: 200,
      select: { id: true, firstName: true, lastName: true, studentProfile: { select: { matricNumber: true, level: { select: { name: true } } } } }
    });
    return success(res, {
      students: users.map((u: any) => ({
        userId: u.id, name: `${u.firstName} ${u.lastName}`.trim(),
        idNumber: u.studentProfile?.matricNumber || "", level: u.studentProfile?.level?.name || ""
      }))
    });
  } catch (e) {
    console.error("domains students error:", e);
    return failure(res, "Unable to load students.", 500);
  }
});

router.get("/student/:userId", async (req, res) => {
  try {
    const period = cleanPeriod(req.query.period);
    const d = await loadDomains(String(req.params.userId), period, period);
    let comment = "";
    try {
      const c = await prisma.reportComment.findUnique({ where: { studentUserId_period: { studentUserId: String(req.params.userId), period } }, select: { comment: true } });
      comment = c?.comment || "";
    } catch { /* optional */ }
    return success(res, {
      period, label: periodInfo(period).label, comment,
      affective: d.affective, psychomotor: d.psychomotor,
      scale: Object.entries(RATING_LABELS).map(([n, l]) => ({ rating: Number(n), label: l })).sort((a, b) => b.rating - a.rating)
    });
  } catch (e) {
    console.error("domains load error:", e);
    return failure(res, "Unable to load the ratings.", 500);
  }
});

const saveSchema = z.object({
  period: z.string().regex(/^\d{4}-Q[1-4]$/),
  ratings: z.record(z.string(), z.coerce.number().int().min(0).max(5)),
  comment: z.string().max(200).optional()
});

router.put("/student/:userId", async (req: any, res) => {
  const p = saveSchema.safeParse(req.body);
  if (!p.success) return failure(res, "Please check the ratings.", 422);
  const kinds = new Map<string, string>();
  AFFECTIVE_TRAITS.forEach((t) => kinds.set(t, "AFFECTIVE"));
  PSYCHOMOTOR_TRAITS.forEach((t) => kinds.set(t, "PSYCHOMOTOR"));
  try {
    const userId = String(req.params.userId);
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!u || String(u.role) !== "STUDENT") return failure(res, "Student not found.", 404);
    const ops: any[] = [];
    for (const [trait, rating] of Object.entries(p.data.ratings)) {
      const kind = kinds.get(trait);
      if (!kind) continue;
      const key = { studentUserId_period_trait: { studentUserId: userId, period: p.data.period, trait } };
      if (rating === 0) ops.push(prisma.domainRating.deleteMany({ where: { studentUserId: userId, period: p.data.period, trait } }));
      else ops.push(prisma.domainRating.upsert({
        where: key,
        create: { studentUserId: userId, period: p.data.period, kind, trait, rating, updatedById: req.user.id },
        update: { rating, kind, updatedById: req.user.id }
      }));
    }
    if (typeof p.data.comment === "string") {
      const text = p.data.comment.replace(/\s+/g, " ").trim();
      const ckey = { studentUserId_period: { studentUserId: userId, period: p.data.period } };
      if (!text) ops.push(prisma.reportComment.deleteMany({ where: { studentUserId: userId, period: p.data.period } }));
      else ops.push(prisma.reportComment.upsert({
        where: ckey,
        create: { studentUserId: userId, period: p.data.period, comment: text, updatedById: req.user.id },
        update: { comment: text, updatedById: req.user.id }
      }));
    }
    await prisma.$transaction(ops);
    return success(res, { saved: true });
  } catch (e) {
    console.error("domains save error:", e);
    return failure(res, "Unable to save the ratings.", 500);
  }
});

export default router;
