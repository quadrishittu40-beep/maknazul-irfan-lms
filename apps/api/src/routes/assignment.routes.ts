import express, { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { currentPeriod } from "../services/termfee.service";

const router = Router();
router.use(requireAuth);

const MAX_FILE = 5 * 1024 * 1024;

async function ownCourse(req: any, courseId: string) {
  const c = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true, teacherId: true } });
  if (!c) return null;
  if (req.user.role === "ADMIN") return c;
  if (req.user.role === "TEACHER" && c.teacherId === req.user.id) return c;
  return null;
}

async function ownAssignment(req: any, id: string) {
  const a = await prisma.assignment.findUnique({ where: { id } });
  if (!a) return null;
  const c = await ownCourse(req, a.courseId);
  return c ? { a, c } : null;
}

const hwTitle = (t: string) => "Homework: " + t;

/* ================= TEACHER ================= */

router.get("/course/:courseId", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const c = await ownCourse(req, req.params.courseId);
    if (!c) return failure(res, "You can only open the homework of your own courses.", 403);
    const list = await prisma.assignment.findMany({ where: { courseId: c.id }, orderBy: { dueAt: "desc" } });
    const counts = await prisma.assignmentSubmission.groupBy({
      by: ["assignmentId"],
      where: { assignmentId: { in: list.map((a) => a.id) } },
      _count: { _all: true }
    });
    const n = new Map(counts.map((x) => [x.assignmentId, x._count._all]));
    const enrolled = await prisma.courseEnrollment.count({ where: { courseId: c.id } });
    return success(res, {
      enrolled,
      assignments: list.map((a) => ({ id: a.id, title: a.title, instructions: a.instructions || "", dueAt: a.dueAt, maxScore: a.maxScore, submitted: n.get(a.id) || 0 }))
    });
  } catch (e) {
    console.error("assignment list error:", e);
    return failure(res, "Unable to load the homework.", 500);
  }
});

const createSchema = z.object({
  title: z.string().trim().min(2).max(150),
  instructions: z.string().max(4000).optional(),
  dueAt: z.string(),
  maxScore: z.number().int().min(1).max(100).optional()
});

router.post("/course/:courseId", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const c = await ownCourse(req, req.params.courseId);
    if (!c) return failure(res, "You can only set homework for your own courses.", 403);
    const p = createSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Enter a title and a due date.", 400);
    const due = new Date(p.data.dueAt);
    if (isNaN(due.getTime())) return failure(res, "Invalid due date.", 400);
    const a = await prisma.assignment.create({
      data: { courseId: c.id, teacherId: c.teacherId || req.user.id, title: p.data.title, instructions: p.data.instructions || null, dueAt: due, maxScore: p.data.maxScore || 10 }
    });
    /* tell the enrolled students */
    const students = await prisma.courseEnrollment.findMany({ where: { courseId: c.id }, select: { student: { select: { userId: true } } } });
    if (students.length) {
      await prisma.notification.createMany({
        data: students.map((s) => ({
          userId: s.student.userId,
          type: "COURSE" as const,
          title: "New homework: " + a.title,
          message: `${c.title}. Due ${due.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" })}. Open your dashboard to see it.`
        }))
      });
    }
    return success(res, { id: a.id }, 201);
  } catch (e) {
    console.error("assignment create error:", e);
    return failure(res, "Unable to save the homework.", 500);
  }
});

router.patch("/:id", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const own = await ownAssignment(req, req.params.id);
    if (!own) return failure(res, "Homework not found.", 404);
    const p = createSchema.partial().safeParse(req.body);
    if (!p.success) return failure(res, "Invalid homework details.", 400);
    const data: any = {};
    if (p.data.title !== undefined) data.title = p.data.title;
    if (p.data.instructions !== undefined) data.instructions = p.data.instructions || null;
    if (p.data.maxScore !== undefined) data.maxScore = p.data.maxScore;
    if (p.data.dueAt !== undefined) {
      const d = new Date(p.data.dueAt);
      if (isNaN(d.getTime())) return failure(res, "Invalid due date.", 400);
      data.dueAt = d;
    }
    await prisma.assignment.update({ where: { id: own.a.id }, data });
    /* keep the report-card entries in step with a new title or maximum */
    if (data.title && data.title !== own.a.title) {
      await prisma.manualScore.updateMany({ where: { courseId: own.a.courseId, title: hwTitle(own.a.title) }, data: { title: hwTitle(data.title) } }).catch(() => {});
    }
    return success(res, { ok: true });
  } catch (e) {
    console.error("assignment update error:", e);
    return failure(res, "Unable to update the homework.", 500);
  }
});

router.delete("/:id", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const own = await ownAssignment(req, req.params.id);
    if (!own) return failure(res, "Homework not found.", 404);
    await prisma.$transaction([
      prisma.manualScore.deleteMany({ where: { courseId: own.a.courseId, title: hwTitle(own.a.title) } }),
      prisma.assignmentSubmission.deleteMany({ where: { assignmentId: own.a.id } }),
      prisma.assignment.delete({ where: { id: own.a.id } })
    ]);
    return success(res, { ok: true });
  } catch (e) {
    console.error("assignment delete error:", e);
    return failure(res, "Unable to delete the homework.", 500);
  }
});

/* submissions of one assignment (without the file bytes) */
router.get("/:id/submissions", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const own = await ownAssignment(req, req.params.id);
    if (!own) return failure(res, "Homework not found.", 404);
    const subs = await prisma.assignmentSubmission.findMany({
      where: { assignmentId: own.a.id },
      select: { id: true, studentUserId: true, text: true, fileName: true, fileSize: true, late: true, submittedAt: true, score: true, feedback: true, markedAt: true }
    });
    const enrolled = await prisma.courseEnrollment.findMany({
      where: { courseId: own.a.courseId },
      select: { student: { select: { userId: true, user: { select: { firstName: true, lastName: true } } } } }
    });
    const bySt = new Map(subs.map((s) => [s.studentUserId, s]));
    const rows = enrolled
      .map((e) => {
        const s = bySt.get(e.student.userId);
        return {
          userId: e.student.userId,
          name: `${e.student.user.firstName} ${e.student.user.lastName}`.trim(),
          submissionId: s ? s.id : null,
          text: s ? s.text || "" : "",
          fileName: s ? s.fileName : null,
          fileSize: s ? s.fileSize : null,
          late: s ? s.late : false,
          submittedAt: s ? s.submittedAt : null,
          score: s && s.score !== null ? Number(s.score) : null,
          feedback: s ? s.feedback || "" : ""
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { assignment: { id: own.a.id, title: own.a.title, maxScore: own.a.maxScore, dueAt: own.a.dueAt }, rows });
  } catch (e) {
    console.error("submissions list error:", e);
    return failure(res, "Unable to load the submissions.", 500);
  }
});

/* mark one submission; the mark goes into the course continuous-assessment score */
const markSchema = z.object({ score: z.number().min(0), feedback: z.string().max(1000).optional() });

router.post("/submission/:sid/mark", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const sub = await prisma.assignmentSubmission.findUnique({ where: { id: req.params.sid }, select: { id: true, assignmentId: true, studentUserId: true } });
    if (!sub) return failure(res, "Submission not found.", 404);
    const own = await ownAssignment(req, sub.assignmentId);
    if (!own) return failure(res, "You can only mark homework of your own courses.", 403);
    const p = markSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Enter a valid score.", 400);
    if (p.data.score > own.a.maxScore) return failure(res, `The score cannot be more than ${own.a.maxScore}.`, 400);
    const period = currentPeriod(own.a.dueAt).period;
    await prisma.$transaction([
      prisma.assignmentSubmission.update({ where: { id: sub.id }, data: { score: p.data.score, feedback: p.data.feedback || null, markedAt: new Date() } }),
      prisma.manualScore.upsert({
        where: { courseId_studentUserId_period_title: { courseId: own.a.courseId, studentUserId: sub.studentUserId, period, title: hwTitle(own.a.title) } },
        create: { courseId: own.a.courseId, kind: "TEST", studentUserId: sub.studentUserId, period, title: hwTitle(own.a.title), score: p.data.score, maxScore: own.a.maxScore, enteredById: req.user.id },
        update: { score: p.data.score, maxScore: own.a.maxScore, enteredById: req.user.id }
      })
    ]);
    await prisma.notification.create({
      data: { userId: sub.studentUserId, type: "COURSE", title: "Homework marked: " + own.a.title, message: `You scored ${p.data.score}/${own.a.maxScore}.${p.data.feedback ? " Teacher's comment: " + p.data.feedback : ""}` }
    }).catch(() => {});
    return success(res, { ok: true });
  } catch (e) {
    console.error("mark error:", e);
    return failure(res, "Unable to save the mark.", 500);
  }
});

/* download a student's file (teacher/admin of the course, or the student) */
router.get("/submission/:sid/file", async (req: any, res) => {
  try {
    const s = await prisma.assignmentSubmission.findUnique({ where: { id: req.params.sid } });
    if (!s || !s.fileData) return res.status(404).end();
    let ok = req.user.id === s.studentUserId;
    if (!ok && (req.user.role === "TEACHER" || req.user.role === "ADMIN")) ok = !!(await ownAssignment(req, s.assignmentId));
    if (!ok) return res.status(403).end();
    res.setHeader("Content-Type", s.fileMime || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(s.fileName || "homework")}"`);
    return res.send(Buffer.from(s.fileData));
  } catch (e) {
    console.error("submission file error:", e);
    return res.status(500).end();
  }
});

/* ================= STUDENT ================= */

router.get("/my", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const sp = await prisma.studentProfile.findUnique({ where: { userId: req.user.id }, select: { id: true } });
    if (!sp) return success(res, { assignments: [] });
    const en = await prisma.courseEnrollment.findMany({ where: { studentId: sp.id }, select: { course: { select: { id: true, title: true } } } });
    const ids = en.map((e) => e.course.id);
    const title = new Map(en.map((e) => [e.course.id, e.course.title]));
    const list = ids.length ? await prisma.assignment.findMany({ where: { courseId: { in: ids } }, orderBy: { dueAt: "desc" }, take: 60 }) : [];
    const subs = list.length
      ? await prisma.assignmentSubmission.findMany({
          where: { studentUserId: req.user.id, assignmentId: { in: list.map((a) => a.id) } },
          select: { id: true, assignmentId: true, text: true, fileName: true, late: true, submittedAt: true, score: true, feedback: true, markedAt: true }
        })
      : [];
    const by = new Map(subs.map((s) => [s.assignmentId, s]));
    return success(res, {
      assignments: list.map((a) => {
        const s = by.get(a.id);
        return {
          id: a.id,
          course: title.get(a.courseId) || "Course",
          title: a.title,
          instructions: a.instructions || "",
          dueAt: a.dueAt,
          maxScore: a.maxScore,
          closed: false,
          submission: s ? { id: s.id, text: s.text || "", fileName: s.fileName, late: s.late, submittedAt: s.submittedAt, score: s.score !== null ? Number(s.score) : null, feedback: s.feedback || "", marked: !!s.markedAt } : null
        };
      })
    });
  } catch (e) {
    console.error("my assignments error:", e);
    return failure(res, "Unable to load your homework.", 500);
  }
});

async function studentAssignment(req: any, id: string) {
  const a = await prisma.assignment.findUnique({ where: { id } });
  if (!a) return null;
  const sp = await prisma.studentProfile.findUnique({ where: { userId: req.user.id }, select: { id: true } });
  if (!sp) return null;
  const en = await prisma.courseEnrollment.findUnique({ where: { studentId_courseId: { studentId: sp.id, courseId: a.courseId } }, select: { id: true } });
  return en ? a : null;
}

/* submit text (JSON) */
router.post("/:id/submit", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const a = await studentAssignment(req, req.params.id);
    if (!a) return failure(res, "Homework not found.", 404);
    const text = String(req.body && req.body.text ? req.body.text : "").trim().slice(0, 8000);
    if (!text) return failure(res, "Write your answer first.", 400);
    const old = await prisma.assignmentSubmission.findUnique({ where: { assignmentId_studentUserId: { assignmentId: a.id, studentUserId: req.user.id } }, select: { markedAt: true } });
    if (old && old.markedAt) return failure(res, "This homework has already been marked.", 409);
    const late = new Date() > a.dueAt;
    await prisma.assignmentSubmission.upsert({
      where: { assignmentId_studentUserId: { assignmentId: a.id, studentUserId: req.user.id } },
      create: { assignmentId: a.id, studentUserId: req.user.id, text, late },
      update: { text, late, submittedAt: new Date() }
    });
    return success(res, { late });
  } catch (e) {
    console.error("submit text error:", e);
    return failure(res, "Unable to submit.", 500);
  }
});

/* submit a file (raw body, up to 5 MB) */
router.post("/:id/upload", requireRole("STUDENT"), express.raw({ type: () => true, limit: "6mb" }), async (req: any, res) => {
  try {
    const a = await studentAssignment(req, req.params.id);
    if (!a) return failure(res, "Homework not found.", 404);
    const body: any = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) return failure(res, "No file was received.", 422);
    if (body.length > MAX_FILE) return failure(res, "The file is too large. The limit is 5 MB.", 413);
    const old = await prisma.assignmentSubmission.findUnique({ where: { assignmentId_studentUserId: { assignmentId: a.id, studentUserId: req.user.id } }, select: { markedAt: true } });
    if (old && old.markedAt) return failure(res, "This homework has already been marked.", 409);
    const mime = String(req.headers["content-type"] || "application/octet-stream").split(";")[0];
    const name = String(req.query.name || "homework").slice(0, 200);
    const late = new Date() > a.dueAt;
    await prisma.assignmentSubmission.upsert({
      where: { assignmentId_studentUserId: { assignmentId: a.id, studentUserId: req.user.id } },
      create: { assignmentId: a.id, studentUserId: req.user.id, fileName: name, fileMime: mime, fileSize: body.length, fileData: body, late },
      update: { fileName: name, fileMime: mime, fileSize: body.length, fileData: body, late, submittedAt: new Date() }
    });
    return success(res, { late });
  } catch (e) {
    console.error("submit file error:", e);
    return failure(res, "Unable to upload.", 500);
  }
});

export default router;
