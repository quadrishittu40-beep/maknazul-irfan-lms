import express, { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { SURAHS } from "../data/quran";

const router = Router();
router.use(requireAuth);

const MAX_BYTES = 6 * 1024 * 1024;

function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

const nm = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();

/* Courses (ids) taught by this teacher */
async function myCourseIds(teacherId: string): Promise<string[]> {
  const rows = await prisma.course.findMany({ where: { teacherId }, select: { id: true } });
  return rows.map((r) => r.id);
}

/* May this user review / hear this submission? */
async function canReview(user: { id: string; role: string }, sub: { studentUserId: string; courseId: string | null }) {
  if (user.role === "ADMIN") return true;
  if (user.role !== "TEACHER") return false;
  if (sub.courseId) {
    const c = await prisma.course.findFirst({ where: { id: sub.courseId, teacherId: user.id }, select: { id: true } });
    return !!c;
  }
  const e = await prisma.courseEnrollment.findFirst({
    where: { course: { teacherId: user.id }, student: { userId: sub.studentUserId } },
    select: { id: true }
  });
  return !!e;
}

async function canHear(user: { id: string; role: string }, sub: { studentUserId: string; courseId: string | null }) {
  if (user.role === "STUDENT") return user.id === sub.studentUserId;
  if (user.role === "PARENT") {
    return !!(await prisma.parentLink.findFirst({ where: { parentId: user.id, studentUserId: sub.studentUserId }, select: { id: true } }));
  }
  return canReview(user, sub);
}

function shape(r: any, withStudent = false) {
  const s = SURAHS[r.surah - 1];
  return {
    id: r.id,
    surah: r.surah,
    surahName: s ? s.name : String(r.surah),
    fromAyah: r.fromAyah,
    toAyah: r.toAyah,
    note: r.note || "",
    status: r.status,
    grade: r.grade || "",
    feedback: r.feedback || "",
    logged: r.logged,
    size: r.size,
    createdAt: r.createdAt,
    reviewedAt: r.reviewedAt,
    courseTitle: r.courseTitle || "",
    ...(withStudent ? { studentUserId: r.studentUserId, studentName: r.studentName || "" } : {})
  };
}

/* ---------- student ---------- */

router.get("/my-courses", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const rows = await prisma.courseEnrollment.findMany({
      where: { student: { userId: req.user.id } },
      select: { course: { select: { id: true, title: true } } },
      take: 100
    });
    return success(res, { courses: rows.map((r) => r.course) });
  } catch (e) {
    console.error("recitation courses error:", e);
    return failure(res, "Unable to load your courses.", 500);
  }
});

router.get("/mine", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const rows = await prisma.recitationSubmission.findMany({
      where: { studentUserId: req.user.id },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { id: true, surah: true, fromAyah: true, toAyah: true, note: true, status: true, grade: true, feedback: true, logged: true, size: true, createdAt: true, reviewedAt: true, courseId: true }
    });
    const ids = Array.from(new Set(rows.map((r) => r.courseId).filter(Boolean))) as string[];
    const cs = ids.length ? await prisma.course.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }) : [];
    const title = new Map(cs.map((c) => [c.id, c.title]));
    return success(res, { items: rows.map((r) => shape({ ...r, courseTitle: r.courseId ? title.get(r.courseId) : "" })) });
  } catch (e) {
    console.error("recitation mine error:", e);
    return failure(res, "Unable to load your recordings.", 500);
  }
});

router.post("/submit", requireRole("STUDENT"), express.raw({ type: () => true, limit: "7mb" }), async (req: any, res) => {
  try {
    const q = z
      .object({
        surah: z.coerce.number().int().min(1).max(114),
        from: z.coerce.number().int().min(1),
        to: z.coerce.number().int().min(1),
        courseId: z.string().optional(),
        note: z.string().max(300).optional()
      })
      .safeParse(req.query);
    if (!q.success) return failure(res, "Choose the surah and the ayah numbers.", 400);
    const d = q.data;
    const s = SURAHS[d.surah - 1];
    if (d.from > d.to) return failure(res, "The first ayah cannot come after the last ayah.", 400);
    if (d.to > s.ayahs) return failure(res, `${s.name} has only ${s.ayahs} ayahs.`, 400);

    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length < 1000) return failure(res, "No recording was received. Record again.", 400);
    if (body.length > MAX_BYTES) return failure(res, "The recording is too large (6 MB at most). Record a shorter part.", 413);
    const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    if (!/^(audio\/|video\/webm|video\/mp4)/.test(mime)) return failure(res, "Only audio recordings are accepted.", 415);

    if (d.courseId) {
      const e = await prisma.courseEnrollment.findFirst({ where: { courseId: d.courseId, student: { userId: req.user.id } }, select: { id: true } });
      if (!e) return failure(res, "You are not enrolled in that course.", 403);
    }

    const waiting = await prisma.recitationSubmission.count({ where: { studentUserId: req.user.id, status: "PENDING" } });
    if (waiting >= 10) return failure(res, "You already have 10 recordings waiting. Wait for your teacher to listen to some first.", 429);

    const row = await prisma.recitationSubmission.create({
      data: {
        studentUserId: req.user.id,
        courseId: d.courseId || null,
        surah: d.surah,
        fromAyah: d.from,
        toAyah: d.to,
        mime,
        audio: body,
        size: body.length,
        note: d.note || null
      },
      select: { id: true }
    });

    /* tell the teacher(s) */
    try {
      let teacherIds: string[] = [];
      if (d.courseId) {
        const c = await prisma.course.findUnique({ where: { id: d.courseId }, select: { teacherId: true } });
        if (c?.teacherId) teacherIds = [c.teacherId];
      } else {
        const cs = await prisma.courseEnrollment.findMany({ where: { student: { userId: req.user.id } }, select: { course: { select: { teacherId: true } } } });
        teacherIds = Array.from(new Set(cs.map((x) => x.course.teacherId).filter(Boolean))) as string[];
      }
      for (const t of teacherIds) {
        await prisma.notification.create({
          data: {
            userId: t,
            type: "COURSE",
            title: "New recitation to review",
            message: `${nm(req.user)} sent a recording of ${s.name} ${d.from}-${d.to}. Open the Quran tracker to listen and give feedback.`
          }
        });
      }
    } catch (e) {
      console.error("recitation notify error:", e);
    }

    return success(res, { id: row.id }, 201);
  } catch (e) {
    console.error("recitation submit error:", e);
    return failure(res, "Unable to save the recording.", 500);
  }
});

router.delete("/:id", requireRole("STUDENT"), async (req: any, res) => {
  try {
    const r = await prisma.recitationSubmission.findUnique({ where: { id: req.params.id }, select: { id: true, studentUserId: true, status: true } });
    if (!r || r.studentUserId !== req.user.id) return failure(res, "Recording not found.", 404);
    if (r.status !== "PENDING") return failure(res, "A recording your teacher has already reviewed cannot be deleted.", 400);
    await prisma.recitationSubmission.delete({ where: { id: r.id } });
    return success(res, { ok: true });
  } catch (e) {
    console.error("recitation delete error:", e);
    return failure(res, "Unable to delete the recording.", 500);
  }
});

/* ---------- teacher / admin ---------- */

router.get("/review", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const status = req.query.status === "REVIEWED" ? "REVIEWED" : "PENDING";
    let where: any = { status };
    if (req.user.role === "TEACHER") {
      const mine = await myCourseIds(req.user.id);
      where = {
        status,
        OR: [
          { courseId: { in: mine } },
          { courseId: null, studentUserId: { in: (await prisma.courseEnrollment.findMany({ where: { courseId: { in: mine } }, select: { student: { select: { userId: true } } }, take: 5000 })).map((e) => e.student.userId) } }
        ]
      };
    }
    const rows = await prisma.recitationSubmission.findMany({
      where,
      orderBy: { createdAt: status === "PENDING" ? "asc" : "desc" },
      take: 60,
      select: { id: true, studentUserId: true, courseId: true, surah: true, fromAyah: true, toAyah: true, note: true, status: true, grade: true, feedback: true, logged: true, size: true, createdAt: true, reviewedAt: true }
    });
    const uids = Array.from(new Set(rows.map((r) => r.studentUserId)));
    const users = uids.length ? await prisma.user.findMany({ where: { id: { in: uids } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const un = new Map(users.map((u) => [u.id, nm(u)]));
    const cids = Array.from(new Set(rows.map((r) => r.courseId).filter(Boolean))) as string[];
    const cs = cids.length ? await prisma.course.findMany({ where: { id: { in: cids } }, select: { id: true, title: true } }) : [];
    const ct = new Map(cs.map((c) => [c.id, c.title]));
    const pendingCount = status === "PENDING" ? rows.length : undefined;
    return success(res, {
      pendingCount,
      items: rows.map((r) => shape({ ...r, studentName: un.get(r.studentUserId) || "", courseTitle: r.courseId ? ct.get(r.courseId) : "" }, true))
    });
  } catch (e) {
    console.error("recitation review list error:", e);
    return failure(res, "Unable to load the recordings.", 500);
  }
});

const reviewSchema = z.object({
  grade: z.enum(["EXCELLENT", "GOOD", "FAIR", "WEAK"]),
  feedback: z.string().trim().max(600).optional(),
  log: z.enum(["MEMORISED", "REVISED", "NONE"]).optional()
});

router.post("/:id/review", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const p = reviewSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Choose a grade.", 400);
    const r = await prisma.recitationSubmission.findUnique({
      where: { id: req.params.id },
      select: { id: true, studentUserId: true, courseId: true, surah: true, fromAyah: true, toAyah: true, logged: true }
    });
    if (!r) return failure(res, "Recording not found.", 404);
    if (!(await canReview(req.user, r))) return failure(res, "This student is not in your courses.", 403);

    await prisma.recitationSubmission.update({
      where: { id: r.id },
      data: { status: "REVIEWED", grade: p.data.grade, feedback: p.data.feedback || null, reviewedById: req.user.id, reviewedAt: new Date() }
    });

    let logged = false;
    if (p.data.log && p.data.log !== "NONE" && !r.logged) {
      await prisma.quranLog.create({
        data: {
          studentUserId: r.studentUserId,
          teacherId: req.user.id,
          courseId: r.courseId,
          kind: p.data.log,
          surah: r.surah,
          fromAyah: r.fromAyah,
          toAyah: r.toAyah,
          grade: p.data.grade,
          note: "From recorded recitation",
          date: lagosToday()
        }
      });
      await prisma.recitationSubmission.update({ where: { id: r.id }, data: { logged: true } });
      logged = true;
    }

    try {
      const s = SURAHS[r.surah - 1];
      const gt: Record<string, string> = { EXCELLENT: "Excellent", GOOD: "Good", FAIR: "Fair", WEAK: "Needs more work" };
      await prisma.notification.create({
        data: {
          userId: r.studentUserId,
          type: "COURSE",
          title: "Your recitation was reviewed",
          message: `${s ? s.name : "Surah"} ${r.fromAyah}-${r.toAyah}: ${gt[p.data.grade]}.${p.data.feedback ? " Teacher: " + p.data.feedback : ""}`
        }
      });
    } catch (e) {
      console.error("recitation notify student error:", e);
    }

    return success(res, { ok: true, logged });
  } catch (e) {
    console.error("recitation review error:", e);
    return failure(res, "Unable to save the review.", 500);
  }
});

/* ---------- audio (student, parent, teacher, admin) with Range support ---------- */

router.get("/:id/audio", async (req: any, res) => {
  try {
    const r = await prisma.recitationSubmission.findUnique({
      where: { id: req.params.id },
      select: { studentUserId: true, courseId: true, mime: true, audio: true, size: true }
    });
    if (!r) return failure(res, "Recording not found.", 404);
    if (!(await canHear(req.user, r))) return failure(res, "You cannot open this recording.", 403);

    const buf = Buffer.from(r.audio as any);
    const total = buf.length;
    res.setHeader("Content-Type", r.mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=3600");
    const range = req.headers.range;
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(String(range)) : null;
    if (m && (m[1] !== "" || m[2] !== "")) {
      let start = m[1] === "" ? Math.max(0, total - parseInt(m[2], 10)) : parseInt(m[1], 10);
      let end = m[1] === "" || m[2] === "" ? total - 1 : Math.min(parseInt(m[2], 10), total - 1);
      if (start >= total || start > end) {
        res.status(416).setHeader("Content-Range", `bytes */${total}`);
        return res.end();
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
      res.setHeader("Content-Length", String(end - start + 1));
      return res.end(buf.subarray(start, end + 1));
    }
    res.setHeader("Content-Length", String(total));
    return res.end(buf);
  } catch (e) {
    console.error("recitation audio error:", e);
    return failure(res, "Unable to play the recording.", 500);
  }
});

export default router;
