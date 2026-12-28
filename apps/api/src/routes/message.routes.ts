import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { sendMail, mailConfigured } from "../services/mail.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("PARENT", "TEACHER", "ADMIN"));

const nm = (u: { firstName: string; lastName: string }) => `${u.firstName} ${u.lastName}`.trim();

/* People this user is allowed to start a conversation with */
async function contactsOf(me: { id: string; role: string }) {
  const out = new Map<string, { userId: string; name: string; role: string; about: Set<string> }>();
  if (me.role === "ADMIN") {
    /* the principal can write to every parent and teacher */
    const people = await prisma.user.findMany({
      where: { isActive: true, role: { in: ["PARENT", "TEACHER"] as any } },
      select: { id: true, firstName: true, lastName: true, role: true },
      take: 3000
    });
    for (const u of people) out.set(u.id, { userId: u.id, name: nm(u), role: String(u.role), about: new Set<string>() });
    return out;
  }
  if (me.role === "PARENT") {
    const links = await prisma.parentLink.findMany({
      where: { parentId: me.id },
      select: {
        student: {
          select: {
            firstName: true, lastName: true,
            studentProfile: { select: { enrollments: { select: { course: { select: { title: true, teacher: { select: { id: true, firstName: true, lastName: true, isActive: true } } } } } } } }
          }
        }
      }
    });
    for (const l of links) {
      const child = nm(l.student);
      for (const e of l.student.studentProfile?.enrollments || []) {
        const t = e.course.teacher;
        if (!t || !t.isActive) continue;
        const o = out.get(t.id) || { userId: t.id, name: nm(t), role: "TEACHER", about: new Set<string>() };
        o.about.add(child + " (" + e.course.title + ")");
        out.set(t.id, o);
      }
    }
  } else {
    const enrolled = await prisma.courseEnrollment.findMany({
      where: { course: { teacherId: me.id } },
      select: { course: { select: { title: true } }, student: { select: { user: { select: { id: true, firstName: true, lastName: true } } } } }
    });
    const childById = new Map(enrolled.map((e) => [e.student.user.id, { name: nm(e.student.user), course: e.course.title }]));
    const links = childById.size
      ? await prisma.parentLink.findMany({
          where: { studentUserId: { in: Array.from(childById.keys()) } },
          select: { studentUserId: true, parent: { select: { id: true, firstName: true, lastName: true, isActive: true } } }
        })
      : [];
    for (const l of links) {
      if (!l.parent.isActive) continue;
      const c = childById.get(l.studentUserId);
      const o = out.get(l.parent.id) || { userId: l.parent.id, name: nm(l.parent), role: "PARENT", about: new Set<string>() };
      if (c) o.about.add(c.name + " (" + c.course + ")");
      out.set(l.parent.id, o);
    }
  }
  /* parents and teachers can also write to the academy office (admin) */
  const admins = await prisma.user.findMany({ where: { isActive: true, role: "ADMIN" as any }, select: { id: true, firstName: true, lastName: true } });
  for (const u of admins) out.set(u.id, { userId: u.id, name: nm(u) + " (Academy office)", role: "ADMIN", about: new Set<string>() });
  return out;
}

async function canMessage(me: { id: string; role: string }, otherId: string) {
  const c = await contactsOf(me);
  if (c.has(otherId)) return true;
  const prior = await prisma.directMessage.findFirst({
    where: { OR: [{ senderId: me.id, recipientId: otherId }, { senderId: otherId, recipientId: me.id }] },
    select: { id: true }
  });
  return !!prior;
}

router.get("/contacts", async (req: any, res) => {
  try {
    const c = await contactsOf(req.user);
    const contacts = Array.from(c.values())
      .map((x) => ({ userId: x.userId, name: x.name, role: x.role, about: Array.from(x.about) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { contacts });
  } catch (e) {
    console.error("message contacts error:", e);
    return failure(res, "Unable to load contacts.", 500);
  }
});

router.get("/unread", async (req: any, res) => {
  try {
    const n = await prisma.directMessage.count({ where: { recipientId: req.user.id, readAt: null } });
    return success(res, { unread: n });
  } catch (e) {
    return failure(res, "Unable to load.", 500);
  }
});

router.get("/conversations", async (req: any, res) => {
  try {
    const me = req.user.id;
    const msgs = await prisma.directMessage.findMany({
      where: { OR: [{ senderId: me }, { recipientId: me }] },
      orderBy: { createdAt: "desc" },
      take: 500
    });
    const others = new Map<string, { last: typeof msgs[number]; unread: number }>();
    for (const m of msgs) {
      const o = m.senderId === me ? m.recipientId : m.senderId;
      const e = others.get(o) || { last: m, unread: 0 };
      if (m.recipientId === me && !m.readAt) e.unread++;
      others.set(o, e);
    }
    const users = await prisma.user.findMany({
      where: { id: { in: Array.from(others.keys()) } },
      select: { id: true, firstName: true, lastName: true, role: true }
    });
    const u = new Map(users.map((x) => [x.id, x]));
    const conversations = Array.from(others.entries())
      .map(([id, e]) => ({
        userId: id,
        name: u.get(id) ? nm(u.get(id)!) : "User",
        role: u.get(id) ? u.get(id)!.role : "",
        preview: e.last.body.slice(0, 90),
        lastAt: e.last.createdAt,
        unread: e.unread
      }))
      .sort((a, b) => new Date(b.lastAt).getTime() - new Date(a.lastAt).getTime());
    return success(res, { conversations });
  } catch (e) {
    console.error("conversations error:", e);
    return failure(res, "Unable to load your messages.", 500);
  }
});

router.get("/with/:userId", async (req: any, res) => {
  try {
    const me = req.user.id;
    const other = req.params.userId;
    if (!(await canMessage(req.user, other))) return failure(res, "You cannot message this person.", 403);
    const user = await prisma.user.findUnique({ where: { id: other }, select: { firstName: true, lastName: true, role: true } });
    if (!user) return failure(res, "User not found.", 404);
    const messages = await prisma.directMessage.findMany({
      where: { OR: [{ senderId: me, recipientId: other }, { senderId: other, recipientId: me }] },
      orderBy: { createdAt: "asc" },
      take: 300
    });
    await prisma.directMessage.updateMany({ where: { senderId: other, recipientId: me, readAt: null }, data: { readAt: new Date() } });
    return success(res, {
      with: { userId: other, name: nm(user), role: user.role },
      messages: messages.map((m) => ({ id: m.id, mine: m.senderId === me, body: m.body, at: m.createdAt, about: m.aboutUserId || "" }))
    });
  } catch (e) {
    console.error("message thread error:", e);
    return failure(res, "Unable to load the conversation.", 500);
  }
});

const sendSchema = z.object({ toUserId: z.string(), body: z.string().trim().min(1).max(2000) });

router.post("/send", async (req: any, res) => {
  try {
    const p = sendSchema.safeParse(req.body);
    if (!p.success) return failure(res, "Write your message first.", 400);
    const { toUserId, body } = p.data;
    if (toUserId === req.user.id) return failure(res, "You cannot message yourself.", 400);
    if (!(await canMessage(req.user, toUserId))) return failure(res, "You cannot message this person.", 403);
    const to = await prisma.user.findUnique({ where: { id: toUserId }, select: { id: true, email: true, firstName: true, role: true, isActive: true } });
    if (!to || !to.isActive) return failure(res, "This person is not available.", 404);
    const from = await prisma.user.findUnique({ where: { id: req.user.id }, select: { firstName: true, lastName: true } });
    await prisma.directMessage.create({ data: { senderId: req.user.id, recipientId: to.id, body } });
    const who = from ? nm(from) : "Someone";
    await prisma.notification.create({
      data: { userId: to.id, type: "SYSTEM", title: "New message from " + who, message: body.slice(0, 140) }
    }).catch(() => {});
    /* parents (and everyone else) may not log in often: also e-mail the message when they have a real address */
    if (/noemail|\.local$/i.test(to.email)) {
      console.warn("message email skipped (placeholder address) for user", to.id);
    } else if (!mailConfigured()) {
      console.warn("message email skipped: mail is not configured");
    } else {
      try {
        const ok = await sendMail(
          to.email,
          "New message from " + who + " - MAKNAZUL IRFAN ACADEMY",
          `Assalamu alaikum ${to.firstName},\n\n${who} sent you a message:\n\n"${body}"\n\nTo reply, log in and open Messages:\nhttps://maknazul-irfan-lms.onrender.com/messages.html\n\nMAKNAZUL IRFAN Online Islamic & Arabic Institute`
        );
        if (!ok) console.warn("message email was not accepted by the mail service for user", to.id);
      } catch (e) {
        console.error("message email failed:", e);
      }
    }
    return success(res, { ok: true }, 201);
  } catch (e) {
    console.error("message send error:", e);
    return failure(res, "Unable to send the message.", 500);
  }
});

export default router;
