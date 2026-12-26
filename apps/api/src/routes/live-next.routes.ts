import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";

const router = Router();
router.use(requireAuth);

const DAY = 86400000;

/* Student: the next classes and this week's timetable */
router.get("/next", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const sp = await prisma.studentProfile.findUnique({ where: { userId: req.user.id }, select: { id: true } });
    if (!sp) return success(res, { next: null, week: [] });
    const en = await prisma.courseEnrollment.findMany({ where: { studentId: sp.id }, select: { courseId: true } });
    const ids = en.map((e) => e.courseId);
    if (!ids.length) return success(res, { next: null, week: [] });
    const now = new Date();
    const list = await prisma.liveClass.findMany({
      where: { courseId: { in: ids }, published: true, scheduledEnd: { gte: now }, scheduledStart: { lte: new Date(now.getTime() + 14 * DAY) } },
      orderBy: { scheduledStart: "asc" },
      take: 40,
      select: {
        id: true, title: true, provider: true, meetingUrl: true, scheduledStart: true, scheduledEnd: true,
        course: { select: { title: true } },
        teacher: { select: { firstName: true, lastName: true } }
      }
    });
    const rows = list.map((c) => ({
      id: c.id,
      title: c.title,
      course: c.course.title,
      teacher: `${c.teacher.firstName} ${c.teacher.lastName}`.trim(),
      provider: c.provider,
      meetingUrl: c.meetingUrl,
      start: c.scheduledStart,
      end: c.scheduledEnd,
      live: c.scheduledStart <= now
    }));
    return success(res, { now: now.toISOString(), next: rows[0] || null, week: rows.filter((r) => new Date(r.start).getTime() <= now.getTime() + 7 * DAY) });
  } catch (e) {
    console.error("live next error:", e);
    return failure(res, "Unable to load your classes.", 500);
  }
});

/* Teacher/Admin: upcoming classes of one course */
async function ownCourse(req: any, courseId: string) {
  const c = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true, teacherId: true } });
  if (!c) return null;
  if (req.user.role === "ADMIN") return c;
  if (req.user.role === "TEACHER" && c.teacherId === req.user.id) return c;
  return null;
}

router.get("/course/:courseId", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const c = await ownCourse(req, req.params.courseId);
    if (!c) return failure(res, "You can only open the classes of your own courses.", 403);
    const list = await prisma.liveClass.findMany({
      where: { courseId: c.id, scheduledEnd: { gte: new Date() } },
      orderBy: { scheduledStart: "asc" },
      take: 60,
      select: { id: true, title: true, provider: true, meetingUrl: true, scheduledStart: true, scheduledEnd: true, published: true }
    });
    return success(res, { classes: list });
  } catch (e) {
    console.error("live course error:", e);
    return failure(res, "Unable to load the classes.", 500);
  }
});

/* Teacher/Admin: create a weekly timetable (same link, same time, N weeks) */
const seriesSchema = z.object({
  courseId: z.string(),
  title: z.string().trim().min(2).max(150),
  provider: z.enum(["ZOOM", "GOOGLE_MEET", "JITSI"]),
  meetingUrl: z.string().trim().url().max(500),
  firstDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^\d{2}:\d{2}$/),
  durationMin: z.number().int().min(15).max(240),
  weeks: z.number().int().min(1).max(26),
  description: z.string().max(500).optional()
});

router.post("/series", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const p = seriesSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Check the title, the link, the date and the time.", 400);
    const d = p.data;
    if (!/^https:\/\//i.test(d.meetingUrl)) return failure(res, "The meeting link must start with https://", 400);
    const c = await ownCourse(req, d.courseId);
    if (!c) return failure(res, "You can only schedule classes for your own courses.", 403);
    const teacherId = c.teacherId || (req.user.role === "TEACHER" ? req.user.id : null);
    if (!teacherId) return failure(res, "This course has no teacher assigned yet.", 400);
    const first = new Date(`${d.firstDate}T${d.startTime}:00+01:00`);
    if (isNaN(first.getTime())) return failure(res, "Invalid date or time.", 400);
    if (first.getTime() < Date.now() - 3600000) return failure(res, "The first class must be in the future.", 400);
    const rows = Array.from({ length: d.weeks }, (_, k) => {
      const start = new Date(first.getTime() + k * 7 * DAY);
      return {
        title: d.title,
        description: d.description || null,
        courseId: c.id,
        teacherId,
        provider: d.provider,
        meetingUrl: d.meetingUrl,
        scheduledStart: start,
        scheduledEnd: new Date(start.getTime() + d.durationMin * 60000),
        published: true
      };
    });
    await prisma.liveClass.createMany({ data: rows });
    const students = await prisma.courseEnrollment.findMany({ where: { courseId: c.id }, select: { student: { select: { userId: true } } } });
    if (students.length) {
      const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long" }).format(first);
      await prisma.notification.createMany({
        data: students.map((s) => ({
          userId: s.student.userId,
          type: "LIVE_CLASS" as const,
          title: "Live class timetable: " + d.title,
          message: `${c.title}: every ${day} at ${d.startTime} (Lagos time) for ${d.weeks} week(s), starting ${d.firstDate}. Your home page shows the next class.`
        }))
      });
    }
    return success(res, { created: rows.length }, 201);
  } catch (e) {
    console.error("live series error:", e);
    return failure(res, "Unable to save the timetable.", 500);
  }
});

export default router;
