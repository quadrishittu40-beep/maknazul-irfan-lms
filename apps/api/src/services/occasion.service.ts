import { prisma } from "../config/prisma";
import { sendMail, mailConfigured } from "./mail.service";
import { lagosToday } from "./birthday.service";
import { feeForLevel } from "./termfee.service";
import { lastRun, markTask } from "./backup.service";

const EMAIL_CAP = Number(process.env.OCCASION_EMAIL_CAP || 250);
const dayKey = (d: Date) => new Date(d.getTime() + 3600000).toISOString().slice(0, 10);
const fmtDate = (d: Date) =>
  d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });
const shortLevel = (n?: string | null) => String(n || "").replace(/\s*\(.*\)\s*$/, "").trim() || "previous";
const portal = () => (process.env.APP_URL || "").replace(/\/$/, "");

type Person = { id: string; firstName: string; email: string; role: string };

async function everyone(): Promise<Person[]> {
  return (await prisma.user.findMany({
    where: {
      isActive: true,
      OR: [
        { role: { in: ["TEACHER", "ADMIN", "PARENT"] as any } },
        { role: "STUDENT" as any, studentProfile: { status: { in: ["APPROVED", "ENROLLED"] as any } } }
      ]
    },
    select: { id: true, firstName: true, email: true, role: true }
  })) as any;
}

async function done(key: string) {
  return Boolean(await lastRun(key));
}

function validEmail(e?: string | null) {
  return Boolean(e && /.+@.+\..+/.test(e));
}

/* =========================================================
   CALENDAR WISHES: term resumption, vacation (closing) and exam start.
   Dates come from Admin > Academic Calendar (types Resumption, Closing, Exam).
========================================================= */
type Msg = { title: string; body: string };

function calendarMessage(type: string, kind: "D0" | "D3", ev: { title: string; startDate: Date }, nextResumption: Date | null): Msg | null {
  const when = fmtDate(ev.startDate);
  if (type === "RESUMPTION") {
    return kind === "D0"
      ? {
          title: "Welcome back - new term begins today",
          body: `${ev.title} begins today, ${when}. Welcome back! May Allah make this term a means of beneficial knowledge, good character and success for you.`
        }
      : {
          title: "New term begins in 3 days",
          body: `${ev.title} begins on ${when}. Please prepare for the new term, and make sure the quarterly fee is paid so lectures open on the first day.`
        };
  }
  if (type === "EXAM") {
    return kind === "D0"
      ? {
          title: "Examinations begin today - best wishes",
          body: `${ev.title} begins today, ${when}. Bismillah. May Allah grant you ease, a clear mind and success in every paper. Do your best and put your trust in Allah.`
        }
      : {
          title: "Examinations begin in 3 days",
          body: `${ev.title} begins on ${when}. Revise well, register your exam subjects if you have not yet, and keep making du'a.`
        };
  }
  if (type === "CLOSING" && kind === "D0") {
    return {
      title: "Happy vacation",
      body:
        `${ev.title} is today, ${when}. Jazakumullahu khayran for your effort this term. Enjoy a blessed vacation, keep up your Qur'an revision and good manners.` +
        (nextResumption ? ` We resume on ${fmtDate(nextResumption)}, in shaa Allah.` : "")
    };
  }
  return null;
}

export async function sendCalendarWishes(): Promise<{ events: number; notices: number; emails: number }> {
  const out = { events: 0, notices: 0, emails: 0 };
  try {
    const t = lagosToday();
    const in3 = new Date(`${t.key}T00:00:00.000Z`);
    in3.setUTCDate(in3.getUTCDate() + 3);
    const in3Key = in3.toISOString().slice(0, 10);

    const events = await prisma.calendarEvent.findMany({
      where: { type: { in: ["RESUMPTION", "CLOSING", "EXAM"] }, startDate: { gte: new Date(Date.now() - 3 * 86400000), lte: new Date(Date.now() + 5 * 86400000) } },
      orderBy: { startDate: "asc" }
    });
    if (!events.length) return out;
    const nextRes = await prisma.calendarEvent.findFirst({ where: { type: "RESUMPTION", startDate: { gt: new Date() } }, orderBy: { startDate: "asc" } });
    let people: Person[] | null = null;
    let emailsLeft = EMAIL_CAP;

    for (const ev of events) {
      const k = dayKey(ev.startDate);
      const kind = k === t.key ? "D0" : k === in3Key ? "D3" : null;
      if (!kind) continue;
      const key = `occ:${ev.id}:${kind}`;
      if (await done(key)) continue;

      // only the first exam event of a term is "commencement"
      if (ev.type === "EXAM") {
        const earlier = await prisma.calendarEvent.findFirst({
          where: { type: "EXAM", session: ev.session, term: ev.term, startDate: { lt: ev.startDate } },
          select: { id: true }
        });
        if (earlier) { await markTask(key, "later exam date"); continue; }
      }

      const msg = calendarMessage(ev.type, kind, ev, nextRes ? nextRes.startDate : null);
      if (!msg) continue;
      if (!people) people = await everyone();
      out.events++;
      for (const p of people) {
        try {
          await prisma.notification.create({ data: { userId: p.id, type: "SYSTEM", title: msg.title, message: msg.body } });
          out.notices++;
        } catch (e) {
          console.error("occasion notice failed:", e);
        }
        if (mailConfigured() && validEmail(p.email) && emailsLeft > 0) {
          const ok = await sendMail(
            p.email,
            `${msg.title} - MAKNAZUL IRFAN ACADEMY`,
            `Assalamu alaikum ${p.firstName},\n\n${msg.body}\n\nOpen your portal: ${portal()}/login.html\n\nMAKNAZUL IRFAN ACADEMY`
          );
          if (ok) { out.emails++; emailsLeft--; }
        }
      }
      await markTask(key, `${people.length} people`);
    }
  } catch (e) {
    console.error("sendCalendarWishes failed:", e);
  }
  return out;
}

/* =========================================================
   MILESTONE WISHES: graduation, and completing a level (moved to a higher level).
   Detected by scanning, so it works however the admin changes the student.
========================================================= */
async function wishStudent(
  student: { userId: string; firstName: string; email: string; parents: { email: string; firstName: string }[]; fullName: string },
  title: string,
  body: string
) {
  try {
    await prisma.notification.create({ data: { userId: student.userId, type: "SYSTEM", title, message: body } });
  } catch (e) {
    console.error("milestone notice failed:", e);
  }
  if (!mailConfigured()) return;
  if (validEmail(student.email)) {
    await sendMail(student.email, `${title} - MAKNAZUL IRFAN ACADEMY`, `Assalamu alaikum ${student.firstName},\n\n${body}\n\nWith warm wishes from everyone at MAKNAZUL IRFAN ACADEMY.`);
  }
  for (const p of student.parents) {
    if (validEmail(p.email)) {
      await sendMail(
        p.email,
        `${title} - ${student.fullName} - MAKNAZUL IRFAN ACADEMY`,
        `Assalamu alaikum ${p.firstName},\n\nGood news about ${student.fullName}: ${body}\n\nWith warm wishes from everyone at MAKNAZUL IRFAN ACADEMY.`
      );
    }
  }
}

export async function sendMilestoneWishes(): Promise<{ graduates: number; promoted: number }> {
  const out = { graduates: 0, promoted: 0 };
  try {
    const rows = await prisma.studentProfile.findMany({
      where: { status: { in: ["APPROVED", "ENROLLED", "GRADUATED"] as any }, user: { isActive: true } },
      select: {
        id: true,
        status: true,
        levelId: true,
        level: { select: { name: true } },
        user: { select: { id: true, firstName: true, lastName: true, email: true, childLinks: { select: { parent: { select: { email: true, firstName: true } } } } } }
      }
    });
    const levelNames = new Map<string, string>();
    for (const r of rows) if (r.levelId && r.level) levelNames.set(r.levelId, r.level.name);

    for (const r of rows) {
      const student = {
        userId: r.user.id,
        firstName: r.user.firstName,
        fullName: `${r.user.firstName} ${r.user.lastName}`.trim(),
        email: r.user.email,
        parents: r.user.childLinks.map((l) => l.parent).filter(Boolean) as { email: string; firstName: string }[]
      };

      if (r.status === "GRADUATED") {
        const key = `grad:${r.id}`;
        if (!(await done(key))) {
          await markTask(key, "sent");
          await wishStudent(
            student,
            "Congratulations on completing your studies",
            `Alhamdulillah! You have completed your studies at MAKNAZUL IRFAN ACADEMY. May Allah accept your efforts, increase you in beneficial knowledge and make you a source of good for your family and the Ummah. Please contact the school office about your certificate.`
          );
          out.graduates++;
        }
      }

      if (r.levelId) {
        const key = `lvl:${r.id}`;
        const prev = await lastRun(key);
        if (!prev) {
          await markTask(key, r.levelId); // first sighting: remember silently
        } else if (prev.detail !== r.levelId) {
          const oldName = prev.detail ? levelNames.get(prev.detail) || (await prisma.level.findUnique({ where: { id: prev.detail }, select: { name: true } }))?.name : null;
          await markTask(key, r.levelId);
          const oldRank = feeForLevel(oldName);
          const newRank = feeForLevel(r.level?.name);
          if (oldRank !== null && newRank !== null && newRank > oldRank && r.status !== "GRADUATED") {
            await wishStudent(
              student,
              `Congratulations on completing the ${shortLevel(oldName)} level`,
              `Alhamdulillah! You have completed the ${shortLevel(oldName)} level and moved up to the ${shortLevel(r.level?.name)} level. May Allah make the next stage easier and more beneficial for you. Keep striving!`
            );
            out.promoted++;
          }
        }
      }
    }
  } catch (e) {
    console.error("sendMilestoneWishes failed:", e);
  }
  return out;
}
