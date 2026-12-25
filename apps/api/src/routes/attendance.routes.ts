import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";

const router = Router();
router.use(requireAuth);

const STATUSES = ["PRESENT", "ABSENT", "LATE", "EXCUSED"] as const;

function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function validDate(d: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + "T00:00:00Z");
  return !isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
}

async function canManage(req: any, courseId: string) {
  const course = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true, teacherId: true } });
  if (!course) return null;
  if (req.user.role === "ADMIN") return course;
  if (req.user.role === "TEACHER" && course.teacherId === req.user.id) return course;
  return null;
}

/* Attendance totals for one student user, per course and overall */
async function summaryFor(userId: string) {
  const rows = await prisma.attendanceRecord.findMany({
    where: { studentId: userId },
    orderBy: { date: "desc" }
  });
  const courseIds = Array.from(new Set(rows.map((r) => r.courseId)));
  const courses = courseIds.length
    ? await prisma.course.findMany({ where: { id: { in: courseIds } }, select: { id: true, title: true } })
    : [];
  const title = new Map(courses.map((c) => [c.id, c.title]));
  const byCourse = new Map<string, any>();
  const tot = { days: 0, present: 0, late: 0, absent: 0, excused: 0 };
  for (const r of rows) {
    const e = byCourse.get(r.courseId) || { courseId: r.courseId, course: title.get(r.courseId) || "Course", days: 0, present: 0, late: 0, absent: 0, excused: 0 };
    e.days++; tot.days++;
    const k = r.status.toLowerCase() as "present" | "late" | "absent" | "excused";
    if (k in e) { e[k]++; (tot as any)[k]++; }
    byCourse.set(r.courseId, e);
  }
  const pct = (x: { days: number; present: number; late: number; excused: number }) =>
    x.days - x.excused > 0 ? Math.round(((x.present + x.late) / (x.days - x.excused)) * 100) : null;
  const list = Array.from(byCourse.values()).map((e) => ({ ...e, percent: pct(e) }));
  return {
    overall: { ...tot, percent: pct(tot) },
    courses: list,
    recent: rows.slice(0, 15).map((r) => ({ date: r.date, course: title.get(r.courseId) || "Course", status: r.status, note: r.note || "" }))
  };
}

/* ---------- Teacher/Admin: roster with the marks of one day ---------- */
router.get("/course/:courseId", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const course = await canManage(req, req.params.courseId);
    if (!course) return failure(res, "You can only open the register of your own courses.", 403);
    const date = typeof req.query.date === "string" && req.query.date ? req.query.date : lagosToday();
    if (!validDate(date)) return failure(res, "Invalid date.", 400);
    const enrolments = await prisma.courseEnrollment.findMany({
      where: { courseId: course.id, student: { user: { isActive: true } } },
      select: { student: { select: { userId: true, user: { select: { firstName: true, lastName: true } } } } }
    });
    const marks = await prisma.attendanceRecord.findMany({ where: { courseId: course.id, date } });
    const byUser = new Map(marks.map((m) => [m.studentId, m]));
    const students = enrolments
      .map((e) => {
        const m = byUser.get(e.student.userId);
        return {
          userId: e.student.userId,
          name: `${e.student.user.firstName} ${e.student.user.lastName}`.trim(),
          status: m ? m.status : null,
          note: m ? m.note || "" : ""
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { course: { id: course.id, title: course.title }, date, today: lagosToday(), students });
  } catch (error) {
    console.error("attendance roster error:", error);
    return failure(res, "Unable to load the register.", 500);
  }
});

/* ---------- Teacher/Admin: save the marks of one day ---------- */
const saveSchema = z.object({
  date: z.string(),
  records: z.array(z.object({
    studentId: z.string(),
    status: z.enum(STATUSES),
    note: z.string().max(200).optional()
  })).max(500)
});

router.post("/course/:courseId", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const course = await canManage(req, req.params.courseId);
    if (!course) return failure(res, "You can only mark the register of your own courses.", 403);
    const parsed = saveSchema.safeParse(req.body);
    if (!parsed.success) return failure(res, "Invalid attendance data.", 400);
    const { date, records } = parsed.data;
    if (!validDate(date)) return failure(res, "Invalid date.", 400);
    if (date > lagosToday()) return failure(res, "You cannot mark attendance for a future date.", 400);
    const enrolled = await prisma.courseEnrollment.findMany({
      where: { courseId: course.id },
      select: { student: { select: { userId: true } } }
    });
    const ok = new Set(enrolled.map((e) => e.student.userId));
    const valid = records.filter((r) => ok.has(r.studentId));
    await prisma.$transaction(
      valid.map((r) =>
        prisma.attendanceRecord.upsert({
          where: { courseId_studentId_date: { courseId: course.id, studentId: r.studentId, date } },
          create: { courseId: course.id, studentId: r.studentId, date, status: r.status, note: r.note || null, markedById: req.user.id },
          update: { status: r.status, note: r.note || null, markedById: req.user.id }
        })
      )
    );
    return success(res, { saved: valid.length, skipped: records.length - valid.length });
  } catch (error) {
    console.error("attendance save error:", error);
    return failure(res, "Unable to save the register.", 500);
  }
});

/* ---------- Teacher/Admin: totals per student for the course ---------- */
router.get("/course/:courseId/summary", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const course = await canManage(req, req.params.courseId);
    if (!course) return failure(res, "You can only open the register of your own courses.", 403);
    const rows = await prisma.attendanceRecord.findMany({ where: { courseId: course.id }, select: { studentId: true, status: true, date: true } });
    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(new Set(rows.map((r) => r.studentId))) } },
      select: { id: true, firstName: true, lastName: true }
    });
    const name = new Map(users.map((u) => [u.id, `${u.firstName} ${u.lastName}`.trim()]));
    const per = new Map<string, any>();
    for (const r of rows) {
      const e = per.get(r.studentId) || { userId: r.studentId, name: name.get(r.studentId) || "Student", days: 0, present: 0, late: 0, absent: 0, excused: 0 };
      e.days++;
      const k = r.status.toLowerCase();
      if (k in e) e[k]++;
      per.set(r.studentId, e);
    }
    const students = Array.from(per.values())
      .map((e) => ({ ...e, percent: e.days - e.excused > 0 ? Math.round(((e.present + e.late) / (e.days - e.excused)) * 100) : null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { days: new Set(rows.map((r) => r.date)).size, students });
  } catch (error) {
    console.error("attendance summary error:", error);
    return failure(res, "Unable to load the summary.", 500);
  }
});

/* ---------- Student: my own attendance ---------- */
router.get("/my", requireRole("STUDENT"), async (req: any, res) => {
  try {
    return success(res, await summaryFor(req.user.id));
  } catch (error) {
    console.error("attendance my error:", error);
    return failure(res, "Unable to load your attendance.", 500);
  }
});

/* ---------- Parent: a linked child's attendance ---------- */
router.get("/child/:userId", requireRole("PARENT"), async (req: any, res) => {
  try {
    const link = await prisma.parentLink.findFirst({ where: { parentId: req.user.id, studentUserId: req.params.userId } });
    if (!link) return failure(res, "This child is not linked to your account.", 403);
    return success(res, await summaryFor(req.params.userId));
  } catch (error) {
    console.error("attendance child error:", error);
    return failure(res, "Unable to load the attendance.", 500);
  }
});

export default router;
