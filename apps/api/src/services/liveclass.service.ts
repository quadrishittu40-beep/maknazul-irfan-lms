import { prisma } from "../config/prisma";
import { sendMail, mailConfigured } from "./mail.service";
import { lastRun, markTask } from "./backup.service";

const WINDOW_MIN = 65;
const isPlaceholder = (e: string) => /noemail|\.local$/i.test(e);

function lagosTime(d: Date) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(d);
}

/* Reminds students (and the teacher) about published live classes that start within the next hour.
   Each class is reminded once; the mark is kept in SystemTask. Never throws. */
export async function sendLiveClassReminders(): Promise<{ classes: number; notified: number; emailed: number } | string> {
  try {
    const now = new Date();
    const soon = new Date(now.getTime() + WINDOW_MIN * 60000);
    const classes = await prisma.liveClass.findMany({
      where: { published: true, scheduledStart: { gt: now, lte: soon } },
      select: { id: true, title: true, meetingUrl: true, scheduledStart: true, teacherId: true, course: { select: { id: true, title: true } } }
    });
    if (!classes.length) return "none due";
    let done = 0, notified = 0, emailed = 0;
    const canMail = mailConfigured();
    for (const c of classes) {
      const key = "live-remind:" + c.id;
      if (await lastRun(key)) continue;
      const enrolled = await prisma.courseEnrollment.findMany({
        where: { courseId: c.course.id, student: { user: { isActive: true } } },
        select: { student: { select: { user: { select: { id: true, email: true, firstName: true, childLinks: { select: { parent: { select: { email: true } } } } } } } } }
      });
      const when = lagosTime(c.scheduledStart);
      const title = `Class starting soon: ${c.title}`;
      const msg = `${c.course.title} - ${when}. Open the Live Classes page to join, or use this link: ${c.meetingUrl}`;
      const users = enrolled.map((e) => e.student.user);
      const ids = Array.from(new Set([...users.map((u) => u.id), c.teacherId]));
      await prisma.notification.createMany({ data: ids.map((id) => ({ userId: id, type: "LIVE_CLASS" as const, title, message: msg })) });
      notified += ids.length;
      if (canMail) {
        for (const u of users) {
          const to = !isPlaceholder(u.email)
            ? [u.email]
            : u.childLinks.map((l) => l.parent.email).filter((e) => e && !isPlaceholder(e));
          for (const addr of Array.from(new Set(to))) {
            try {
              const ok = await sendMail(
                addr,
                `Live class soon: ${c.title}`,
                `Assalamu alaikum ${u.firstName},\n\nA live class is about to start.\n\n${c.title}\n${c.course.title}\n${when} (Lagos time)\n\nJoin here: ${c.meetingUrl}\n\nMAKNAZUL IRFAN ACADEMY`
              );
              if (ok) emailed++;
            } catch (_) { /* email is optional */ }
          }
        }
      }
      /* the teacher gets the reminder by email too */
      if (canMail) {
        try {
          const t = await prisma.user.findUnique({ where: { id: c.teacherId }, select: { email: true, firstName: true } });
          if (t && !isPlaceholder(t.email)) {
            const ok = await sendMail(
              t.email,
              `Your live class starts soon: ${c.title}`,
              `Assalamu alaikum ${t.firstName},\n\nYour live class starts soon.\n\n${c.title}\n${c.course.title}\n${when} (Lagos time)\nStudents enrolled: ${users.length}\n\nMeeting link: ${c.meetingUrl}\n\nMAKNAZUL IRFAN ACADEMY`
            );
            if (ok) emailed++;
          }
        } catch (_) { /* email is optional */ }
      }
      await markTask(key, `${ids.length} notified`);
      done++;
    }
    return { classes: done, notified, emailed };
  } catch (e) {
    console.error("sendLiveClassReminders failed:", e);
    return "failed";
  }
}
