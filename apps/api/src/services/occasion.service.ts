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
        { role: { in: ["TEACHER", "ADMIN", "BURSAR", "PARENT"] as any } },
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


/* =========================================================
   ISLAMIC DAY WISHES: the start of every lunar month and the notable Islamic days.
   The Hijri date comes from the Umm al-Qura calendar (Lagos time). Moon sighting in Nigeria can
   differ by a day: set HIJRI_OFFSET_DAYS in Render (for example -1 or 1) to shift it.
========================================================= */
const HIJRI_MONTHS = [
  "Muharram", "Safar", "Rabi' al-Awwal", "Rabi' al-Thani", "Jumada al-Ula", "Jumada al-Akhirah",
  "Rajab", "Sha'ban", "Ramadan", "Shawwal", "Dhul Qa'dah", "Dhul Hijjah"
];

export function hijriToday(offsetDays = Number(process.env.HIJRI_OFFSET_DAYS || 0)) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-u-ca-islamic-umalqura-nu-latn", { day: "numeric", month: "numeric", year: "numeric", timeZone: "Africa/Lagos" })
      .formatToParts(d)
      .map((x) => [x.type, x.value])
  ) as any;
  return { day: Number(parts.day), month: Number(parts.month), year: Number(parts.year) };
}

const NEW_MOON_DUA =
  "Dua for the new moon: Allahumma ahillahu 'alayna bil-yumni wal-iman, was-salamati wal-Islam, rabbi wa rabbukallah (O Allah, bring it over us with blessing and faith, safety and Islam. My Lord and your Lord is Allah).";

export function islamicMessage(h: { day: number; month: number; year: number }): Msg | null {
  const { day, month, year } = h;
  const name = HIJRI_MONTHS[month - 1];
  if (month === 1 && day === 1)
    return { title: `Happy Islamic New Year ${year} AH`, body: `Today is 1 Muharram ${year} AH, the beginning of the Islamic New Year. May Allah make it a year of barakah, safety, beneficial knowledge and obedience for you and your family. ${NEW_MOON_DUA}` };
  if (month === 1 && day === 10)
    return { title: "Day of Ashura", body: "Today is 10 Muharram, the Day of Ashura. The Prophet (peace be upon him) fasted it and encouraged us to fast it with the day before or after. May Allah accept your fasting and good deeds." };
  if (month === 3 && day === 12)
    return { title: "Mawlid an-Nabi", body: "Today is 12 Rabi' al-Awwal, the day many remember the birth of our Prophet Muhammad (peace be upon him). Let us renew our love for him by sending salawat upon him, studying his seerah and following his Sunnah. May Allah gather us with him in Jannah." };
  if (month === 7 && day === 27)
    return { title: "Isra' wal-Mi'raj", body: "Tonight many remember Isra' wal-Mi'raj, the Prophet's (peace be upon him) night journey to Jerusalem and ascension through the heavens, when the five daily prayers were prescribed. Let us renew our commitment to the prayer. May Allah make us steadfast in it." };
  if (month === 9 && day === 1)  if (month === 9 && day === 1)
    return { title: "Ramadan Mubarak", body: `Ramadan ${year} AH begins today. Ramadan Mubarak! May Allah help us to fast and stand in prayer with faith, accept our worship and forgive our sins. ${NEW_MOON_DUA}` };
  if (month === 9 && day === 21)
    return { title: "The last ten nights of Ramadan", body: "The last ten nights of Ramadan begin tonight, and Laylat al-Qadr is among them. Strive in prayer, Qur'an and du'a. May Allah grant us the night of Qadr and accept from us." };
  if (month === 10 && day === 1)
    return { title: "Eid Mubarak - Eid al-Fitr", body: "Eid Mubarak! Taqabbalallahu minna wa minkum - may Allah accept our fasting and worship. Wishing you and your family a blessed and joyful Eid al-Fitr from everyone at MAKNAZUL IRFAN ACADEMY." };
  if (month === 12 && day === 1)
    return { title: "The first ten days of Dhul Hijjah", body: `Dhul Hijjah ${year} AH begins today. The first ten days are the best days of the year for good deeds: increase in dhikr, takbir, Qur'an, charity and fasting. ${NEW_MOON_DUA}` };
  if (month === 12 && day === 9)
    return { title: "Day of Arafah", body: "Today is the Day of Arafah. Fasting it expiates the sins of the previous and the coming year for those who are not performing Hajj. Make plenty of du'a today; may Allah accept our du'as and the Hajj of the pilgrims." };
  if (month === 12 && day === 10)
    return { title: "Eid Mubarak - Eid al-Adha", body: "Eid Mubarak! Taqabbalallahu minna wa minkum. Wishing you and your family a blessed Eid al-Adha, and may Allah accept your sacrifice and good deeds. From everyone at MAKNAZUL IRFAN ACADEMY." };
  if (day === 1)
    return { title: `A new Islamic month: ${name} ${year} AH`, body: `A new Islamic month begins today: ${name} ${year} AH. May Allah make it a month of goodness, barakah, safety and obedience for you and your family. ${NEW_MOON_DUA}` };
  return null;
}

export async function sendIslamicWishes(): Promise<{ hijri: string; sent: boolean; notices: number; emails: number }> {
  const h = hijriToday();
  const out = { hijri: `${h.day}/${h.month}/${h.year}`, sent: false, notices: 0, emails: 0 };
  try {
    const msg = islamicMessage(h);
    if (!msg) return out;
    const key = `hijri:${h.year}-${h.month}-${h.day}`;
    if (await done(key)) return out;
    await markTask(key, msg.title);
    const people = await everyone();
    let emailsLeft = EMAIL_CAP;
    for (const p of people) {
      try {
        await prisma.notification.create({ data: { userId: p.id, type: "SYSTEM", title: msg.title, message: msg.body } });
        out.notices++;
      } catch (e) {
        console.error("islamic wish notice failed:", e);
      }
      if (mailConfigured() && validEmail(p.email) && !/\.local$/i.test(p.email) && emailsLeft > 0) {
        const ok = await sendMail(
          p.email,
          `${msg.title} - MAKNAZUL IRFAN ACADEMY`,
          `Assalamu alaikum ${p.firstName},\n\n${msg.body}\n\nWith warm wishes from everyone at MAKNAZUL IRFAN ACADEMY.`
        );
        if (ok) { out.emails++; emailsLeft--; }
      }
    }
    out.sent = true;
  } catch (e) {
    console.error("sendIslamicWishes failed:", e);
  }
  return out;
}
