import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { SURAHS, TOTAL_AYAHS } from "../data/quran";

const router = Router();
router.use(requireAuth);

function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/* Can this user work with this student's Quran record? */
async function canTeach(req: any, studentUserId: string) {
  if (req.user.role === "ADMIN") return true;
  if (req.user.role !== "TEACHER") return false;
  const e = await prisma.courseEnrollment.findFirst({
    where: { course: { teacherId: req.user.id }, student: { userId: studentUserId } },
    select: { id: true }
  });
  return !!e;
}

async function canView(req: any, studentUserId: string) {
  if (req.user.role === "STUDENT") return req.user.id === studentUserId;
  if (req.user.role === "PARENT") {
    return !!(await prisma.parentLink.findFirst({ where: { parentId: req.user.id, studentUserId }, select: { id: true } }));
  }
  return canTeach(req, studentUserId);
}

/* Progress worked out from the student's logs */
async function progressOf(studentUserId: string) {
  const logs = await prisma.quranLog.findMany({ where: { studentUserId }, orderBy: [{ date: "desc" }, { createdAt: "desc" }] });
  const mem = new Map<number, boolean[]>();
  for (const l of logs) {
    if (l.kind !== "MEMORISED") continue;
    const s = SURAHS[l.surah - 1];
    if (!s) continue;
    const arr = mem.get(l.surah) || new Array(s.ayahs + 1).fill(false);
    for (let a = Math.max(1, l.fromAyah); a <= Math.min(s.ayahs, l.toAyah); a++) arr[a] = true;
    mem.set(l.surah, arr);
  }
  let memorised = 0;
  const surahs: { n: number; name: string; ayahs: number; memorised: number; complete: boolean }[] = [];
  mem.forEach((arr, n) => {
    const count = arr.filter(Boolean).length;
    memorised += count;
    const s = SURAHS[n - 1];
    surahs.push({ n, name: s.name, ayahs: s.ayahs, memorised: count, complete: count === s.ayahs });
  });
  surahs.sort((a, b) => a.n - b.n);
  const revisions = logs.filter((l) => l.kind === "REVISED").length;
  const last7 = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  return {
    totalAyahs: TOTAL_AYAHS,
    memorisedAyahs: memorised,
    percent: Math.round((memorised / TOTAL_AYAHS) * 1000) / 10,
    completeSurahs: surahs.filter((s) => s.complete).length,
    surahs,
    revisionSessions: revisions,
    activeLast7Days: logs.filter((l) => l.date >= last7).length,
    logs: logs.slice(0, 60).map((l) => ({
      id: l.id,
      date: l.date,
      kind: l.kind,
      surah: l.surah,
      surahName: SURAHS[l.surah - 1] ? SURAHS[l.surah - 1].name : String(l.surah),
      fromAyah: l.fromAyah,
      toAyah: l.toAyah,
      grade: l.grade || "",
      note: l.note || ""
    }))
  };
}

router.get("/surahs", (_req, res) => success(res, { surahs: SURAHS }));

/* Teacher/Admin: students they can log for, with a short summary */
router.get("/students", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const where: any = { student: { user: { isActive: true } } };
    if (req.user.role === "TEACHER") where.course = { teacherId: req.user.id };
    if (q) where.student = { user: { isActive: true, OR: [{ firstName: { contains: q, mode: "insensitive" } }, { lastName: { contains: q, mode: "insensitive" } }] } };
    const rows = await prisma.courseEnrollment.findMany({
      where,
      select: { student: { select: { userId: true, user: { select: { firstName: true, lastName: true } } } } },
      take: 400
    });
    const seen = new Map<string, string>();
    rows.forEach((r) => seen.set(r.student.userId, `${r.student.user.firstName} ${r.student.user.lastName}`.trim()));
    const ids = Array.from(seen.keys());
    const logs = ids.length ? await prisma.quranLog.findMany({ where: { studentUserId: { in: ids }, kind: "MEMORISED" }, select: { studentUserId: true, surah: true, fromAyah: true, toAyah: true } }) : [];
    const per = new Map<string, Map<number, Set<number>>>();
    for (const l of logs) {
      const m = per.get(l.studentUserId) || new Map<number, Set<number>>();
      const set = m.get(l.surah) || new Set<number>();
      const s = SURAHS[l.surah - 1];
      if (s) for (let a = Math.max(1, l.fromAyah); a <= Math.min(s.ayahs, l.toAyah); a++) set.add(a);
      m.set(l.surah, set);
      per.set(l.studentUserId, m);
    }
    const students = ids
      .map((id) => {
        let n = 0;
        per.get(id)?.forEach((set) => { n += set.size; });
        return { userId: id, name: seen.get(id) || "", memorisedAyahs: n, percent: Math.round((n / TOTAL_AYAHS) * 1000) / 10 };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { students });
  } catch (e) {
    console.error("quran students error:", e);
    return failure(res, "Unable to load students.", 500);
  }
});

/* Progress and recent entries of one student */
router.get("/student/:userId", async (req: any, res) => {
  try {
    if (!(await canView(req, req.params.userId))) return failure(res, "You cannot open this record.", 403);
    const u = await prisma.user.findUnique({ where: { id: req.params.userId }, select: { firstName: true, lastName: true } });
    if (!u) return failure(res, "Student not found.", 404);
    return success(res, { name: `${u.firstName} ${u.lastName}`.trim(), ...(await progressOf(req.params.userId)) });
  } catch (e) {
    console.error("quran student error:", e);
    return failure(res, "Unable to load the record.", 500);
  }
});

router.get("/my", requireRole("STUDENT"), async (req: any, res) => {
  try {
    return success(res, await progressOf(req.user.id));
  } catch (e) {
    console.error("quran my error:", e);
    return failure(res, "Unable to load your progress.", 500);
  }
});

const logSchema = z.object({
  studentUserId: z.string(),
  kind: z.enum(["MEMORISED", "REVISED"]),
  surah: z.number().int().min(1).max(114),
  fromAyah: z.number().int().min(1),
  toAyah: z.number().int().min(1),
  grade: z.enum(["EXCELLENT", "GOOD", "FAIR", "WEAK"]).optional(),
  note: z.string().max(300).optional(),
  date: z.string().optional()
});

router.post("/log", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const p = logSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Check the surah, the ayah numbers and the type.", 400);
    const d = p.data;
    if (!(await canTeach(req, d.studentUserId))) return failure(res, "You can only log for students in your own courses.", 403);
    const s = SURAHS[d.surah - 1];
    if (d.fromAyah > d.toAyah) return failure(res, "The first ayah cannot come after the last ayah.", 400);
    if (d.toAyah > s.ayahs) return failure(res, `${s.name} has only ${s.ayahs} ayahs.`, 400);
    const date = d.date && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : lagosToday();
    if (date > lagosToday()) return failure(res, "The date cannot be in the future.", 400);
    await prisma.quranLog.create({
      data: { studentUserId: d.studentUserId, teacherId: req.user.id, kind: d.kind, surah: d.surah, fromAyah: d.fromAyah, toAyah: d.toAyah, grade: d.grade || null, note: d.note || null, date }
    });
    return success(res, { ok: true }, 201);
  } catch (e) {
    console.error("quran log error:", e);
    return failure(res, "Unable to save the entry.", 500);
  }
});

router.delete("/log/:id", requireRole("TEACHER", "ADMIN"), async (req: any, res) => {
  try {
    const l = await prisma.quranLog.findUnique({ where: { id: req.params.id } });
    if (!l) return failure(res, "Entry not found.", 404);
    if (req.user.role !== "ADMIN" && l.teacherId !== req.user.id) return failure(res, "You can only delete your own entries.", 403);
    await prisma.quranLog.delete({ where: { id: l.id } });
    return success(res, { ok: true });
  } catch (e) {
    console.error("quran delete error:", e);
    return failure(res, "Unable to delete the entry.", 500);
  }
});

export default router;
