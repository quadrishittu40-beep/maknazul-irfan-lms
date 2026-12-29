import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { sendMail, mailConfigured, NOEMAIL_DOMAIN } from "../services/mail.service";
import { env } from "../config/env";

const router = Router();
router.use(requireAuth);
router.use(requireRole("ADMIN"));

type Target = { userId: string; email: string };

/* Work out who receives an announcement: every user (for the in-app notice) and the distinct e-mail addresses */
async function audienceOf(audience: string, courseId?: string | null): Promise<{ users: Target[]; emails: string[] }> {
  const users = new Map<string, string>();
  const add = (id: string, email: string | null | undefined) => {
    if (!users.has(id)) users.set(id, email || "");
  };

  const emailFor = (u: { email: string; studentProfile?: { guardianEmail: string | null } | null }) => {
    if (u.email.toLowerCase().endsWith("@" + NOEMAIL_DOMAIN)) return u.studentProfile?.guardianEmail || "";
    return u.email;
  };

  const sel = { id: true, email: true, studentProfile: { select: { guardianEmail: true } } } as const;

  if (audience === "COURSE") {
    if (!courseId) return { users: [], emails: [] };
    const enr = await prisma.courseEnrollment.findMany({
      where: { courseId, student: { user: { isActive: true } } },
      select: { student: { select: { user: { select: sel } } } },
      take: 5000
    });
    const ids: string[] = [];
    for (const e of enr) {
      const u = e.student.user;
      add(u.id, emailFor(u as any));
      ids.push(u.id);
    }
    if (ids.length) {
      const links = await prisma.parentLink.findMany({
        where: { studentUserId: { in: ids }, parent: { isActive: true } },
        select: { parent: { select: sel } },
        take: 10000
      });
      for (const l of links) add(l.parent.id, emailFor(l.parent as any));
    }
  } else {
    const roles: string[] =
      audience === "PARENTS" ? ["PARENT"] :
      audience === "TEACHERS" ? ["TEACHER"] :
      audience === "STUDENTS" ? ["STUDENT"] :
      ["STUDENT", "PARENT", "TEACHER", "BURSAR"];
    const rows = await prisma.user.findMany({
      where: { isActive: true, role: { in: roles as any } },
      select: sel,
      take: 20000
    });
    for (const u of rows) add(u.id, emailFor(u as any));
  }

  const list: Target[] = Array.from(users.entries()).map(([userId, email]) => ({ userId, email }));
  const emails = Array.from(new Set(list.map((t) => t.email.trim().toLowerCase()).filter((e) => e && e.includes("@"))));
  return { users: list, emails };
}

const audienceSchema = z.object({
  audience: z.enum(["ALL", "PARENTS", "TEACHERS", "STUDENTS", "COURSE"]),
  courseId: z.string().optional()
});

router.get("/courses", async (_req, res) => {
  try {
    const courses = await prisma.course.findMany({ orderBy: { title: "asc" }, select: { id: true, title: true }, take: 500 });
    return success(res, { courses });
  } catch (e) {
    console.error("announce courses error:", e);
    return failure(res, "Unable to load courses.", 500);
  }
});

/* How many people and e-mails a send would reach */
router.post("/preview", async (req, res) => {
  try {
    const p = audienceSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Choose who should receive it.", 400);
    if (p.data.audience === "COURSE" && !p.data.courseId) return failure(res, "Choose a course.", 400);
    const a = await audienceOf(p.data.audience, p.data.courseId);
    return success(res, { people: a.users.length, emails: a.emails.length, mailReady: mailConfigured(), dailyLimit: 300 });
  } catch (e) {
    console.error("announce preview error:", e);
    return failure(res, "Unable to count the audience.", 500);
  }
});

const sendSchema = audienceSchema.extend({
  title: z.string().trim().min(2).max(150),
  message: z.string().trim().min(2).max(5000),
  email: z.boolean().optional()
});

async function deliverEmails(id: string, emails: string[], title: string, message: string) {
  const link = (env.APP_URL || "").replace(/\/$/, "");
  const body = `${message}\n\n---\nMAKNAZUL IRFAN ACADEMY${link ? "\n" + link : ""}`;
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < emails.length; i++) {
    try {
      const ok = await sendMail(emails[i], title, body);
      if (ok) sent++; else failed++;
    } catch {
      failed++;
    }
    if ((i + 1) % 10 === 0) {
      await prisma.announcement.update({ where: { id }, data: { emailSent: sent, emailFailed: failed } }).catch(() => {});
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  await prisma.announcement.update({ where: { id }, data: { emailSent: sent, emailFailed: failed, status: "DONE" } }).catch(() => {});
}

router.post("/send", async (req: any, res) => {
  try {
    const p = sendSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Write a title and a message, and choose who receives it.", 400);
    const d = p.data;
    if (d.audience === "COURSE" && !d.courseId) return failure(res, "Choose a course.", 400);

    const a = await audienceOf(d.audience, d.courseId);
    a.users = a.users.filter((u) => u.userId !== req.user.id);
    if (!a.users.length) return failure(res, "Nobody is in that group yet.", 400);

    let courseTitle: string | null = null;
    if (d.audience === "COURSE" && d.courseId) {
      const c = await prisma.course.findUnique({ where: { id: d.courseId }, select: { title: true } });
      courseTitle = c?.title || null;
    }

    const wantMail = d.email !== false && mailConfigured();
    const emails = wantMail ? a.emails : [];

    const row = await prisma.announcement.create({
      data: {
        title: d.title,
        message: d.message,
        audience: d.audience,
        courseId: d.courseId || null,
        courseTitle,
        senderId: req.user.id,
        recipients: a.users.length,
        emailTotal: emails.length,
        status: emails.length ? "SENDING" : "DONE"
      }
    });

    /* in-app notices, in batches */
    for (let i = 0; i < a.users.length; i += 500) {
      await prisma.notification.createMany({
        data: a.users.slice(i, i + 500).map((u) => ({ userId: u.userId, type: "ANNOUNCEMENT" as any, title: d.title, message: d.message }))
      });
    }

    if (emails.length) void deliverEmails(row.id, emails, d.title, d.message);

    return success(res, { id: row.id, recipients: a.users.length, emails: emails.length, emailNote: wantMail ? "" : d.email === false ? "" : "E-mail is not set up, so only in-app notices were sent." }, 201);
  } catch (e) {
    console.error("announce send error:", e);
    return failure(res, "Unable to send the announcement.", 500);
  }
});

router.get("/history", async (_req, res) => {
  try {
    /* a restart can leave one stuck on SENDING */
    await prisma.announcement.updateMany({ where: { status: "SENDING", createdAt: { lt: new Date(Date.now() - 2 * 3600000) } }, data: { status: "DONE" } });
    const rows = await prisma.announcement.findMany({ orderBy: { createdAt: "desc" }, take: 40 });
    return success(res, {
      items: rows.map((r) => ({
        id: r.id,
        title: r.title,
        message: r.message,
        audience: r.audience,
        courseTitle: r.courseTitle || "",
        recipients: r.recipients,
        emailTotal: r.emailTotal,
        emailSent: r.emailSent,
        emailFailed: r.emailFailed,
        status: r.status,
        createdAt: r.createdAt
      }))
    });
  } catch (e) {
    console.error("announce history error:", e);
    return failure(res, "Unable to load the history.", 500);
  }
});

export default router;
