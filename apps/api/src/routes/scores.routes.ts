/* Teachers (and admin) enter scores for work marked outside the app: class tests, assignments, exams.
   These scores count on the report card together with the online test scores. */
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { currentPeriod } from "../services/termfee.service";

const router = Router();
router.use(requireAuth);
/* Only teachers enter or change results; the admin can look but not change */
router.use((req, res, next) =>
  req.method === "GET" ? requireRole("ADMIN", "TEACHER")(req, res, next) : requireRole("TEACHER")(req, res, next)
);

function cleanPeriod(p: any): string {
  const s = String(p || "");
  return /^\d{4}-Q[1-4]$/.test(s) ? s : currentPeriod().period;
}

async function ownCourse(req: any, courseId: string) {
  const c = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true, teacherId: true, levelId: true, classId: true } });
  if (!c) return null;
  if (req.user.role !== "ADMIN" && c.teacherId !== req.user.id) return null;
  return c;
}

router.get("/courses", async (req: any, res) => {
  try {
    const courses = await prisma.course.findMany({
      where: req.user.role === "ADMIN" ? {} : { teacherId: req.user.id },
      orderBy: { title: "asc" },
      select: { id: true, title: true, level: { select: { name: true } } }
    });
    return success(res, { courses: courses.map((c) => ({ id: c.id, title: c.title, level: c.level?.name || "" })) });
  } catch (e) {
    console.error("scores courses error:", e);
    return failure(res, "Unable to load your courses.", 500);
  }
});

/* Students of a course (enrolled, plus approved students of the course's level) with any score already saved for one assessment */
router.get("/course/:courseId", async (req: any, res) => {
  try {
    const course = await ownCourse(req, String(req.params.courseId));
    if (!course) return failure(res, "Course not found, or it is not yours.", 404);
    const period = cleanPeriod(req.query.period);
    const title = String(req.query.title || "").trim().slice(0, 60);

    const enrolled = await prisma.courseEnrollment.findMany({ where: { courseId: course.id }, select: { student: { select: { userId: true } } } });
    const ids = new Set<string>(enrolled.map((e: any) => e.student.userId));
    if (course.levelId) {
      const lvl = await prisma.studentProfile.findMany({
        where: { levelId: course.levelId, status: { in: ["APPROVED", "ENROLLED"] as any } }, select: { userId: true }
      });
      lvl.forEach((s) => ids.add(s.userId));
    }
    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(ids) }, role: "STUDENT" as any, isActive: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      select: { id: true, firstName: true, lastName: true, studentProfile: { select: { matricNumber: true } } }
    });
    const rows = title
      ? await prisma.manualScore.findMany({ where: { courseId: course.id, period, title } })
      : [];
    const byUser = new Map(rows.map((r) => [r.studentUserId, r]));
    const titles = await prisma.manualScore.groupBy({ by: ["title", "kind"], where: { courseId: course.id, period }, _count: { _all: true }, _max: { maxScore: true } });
    const anyRow: any = rows[0];
    return success(res, {
      course: { id: course.id, title: course.title }, period, title,
      maxScore: anyRow ? Number(anyRow.maxScore) : 100,
      kind: anyRow ? anyRow.kind : "TEST",
      assessments: titles.map((t) => ({ title: t.title, kind: t.kind, count: t._count._all, maxScore: Number(t._max.maxScore || 100) })),
      students: users.map((u: any) => {
        const r: any = byUser.get(u.id);
        return { userId: u.id, name: `${u.firstName} ${u.lastName}`.trim(), idNumber: u.studentProfile?.matricNumber || "", score: r ? Number(r.score) : null };
      })
    });
  } catch (e) {
    console.error("scores load error:", e);
    return failure(res, "Unable to load the students.", 500);
  }
});

const saveSchema = z.object({
  period: z.string().regex(/^\d{4}-Q[1-4]$/),
  title: z.string().trim().min(1).max(60),
  maxScore: z.coerce.number().min(1).max(1000),
  kind: z.enum(["TEST", "EXAM"]).default("TEST"),
  scores: z.record(z.string(), z.union([z.null(), z.literal(""), z.coerce.number()]))
});

router.put("/course/:courseId", async (req: any, res) => {
  const p = saveSchema.safeParse(req.body);
  if (!p.success) return failure(res, "Please give the assessment name, the total marks and valid scores.", 422);
  try {
    const course = await ownCourse(req, String(req.params.courseId));
    if (!course) return failure(res, "Course not found, or it is not yours.", 404);
    const { period, title, maxScore, kind } = p.data;
    const ops: any[] = [];
    let saved = 0;
    for (const [userId, raw] of Object.entries(p.data.scores)) {
      const key = { courseId: course.id, studentUserId: userId, period, title };
      if (raw === null || raw === "") {
        ops.push(prisma.manualScore.deleteMany({ where: key }));
        continue;
      }
      const score = Number(raw);
      if (!Number.isFinite(score) || score < 0 || score > maxScore) return failure(res, `A score must be between 0 and ${maxScore}.`, 422);
      ops.push(prisma.manualScore.upsert({
        where: { courseId_studentUserId_period_title: key },
        create: { ...key, score, maxScore, kind, enteredById: req.user.id },
        update: { score, maxScore, kind, enteredById: req.user.id }
      }));
      saved++;
    }
    await prisma.$transaction(ops);
    return success(res, { saved });
  } catch (e) {
    console.error("scores save error:", e);
    return failure(res, "Unable to save the scores.", 500);
  }
});

router.delete("/course/:courseId", async (req: any, res) => {
  try {
    const course = await ownCourse(req, String(req.params.courseId));
    if (!course) return failure(res, "Course not found, or it is not yours.", 404);
    const title = String(req.query.title || "").trim();
    if (!title) return failure(res, "Choose the assessment to delete.", 422);
    const r = await prisma.manualScore.deleteMany({ where: { courseId: course.id, period: cleanPeriod(req.query.period), title } });
    return success(res, { deleted: r.count });
  } catch (e) {
    console.error("scores delete error:", e);
    return failure(res, "Unable to delete.", 500);
  }
});

export default router;
