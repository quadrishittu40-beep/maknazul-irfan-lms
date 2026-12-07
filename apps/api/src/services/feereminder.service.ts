import { prisma } from "../config/prisma";
import { sendMail, mailConfigured } from "./mail.service";
import { feeForLevel, currentPeriod } from "./termfee.service";

const REMIND_EVERY_DAYS = Number(process.env.REMINDER_EVERY_DAYS || 7);
const NEW_STUDENT_GRACE_DAYS = 3;
const MAX_STUDENTS_PER_RUN = Number(process.env.REMINDER_MAX_PER_RUN || 120);

const naira = (n: number) => "N" + Math.round(n).toLocaleString("en-NG");

function quarterEnd(period: string): Date {
  const m = /^(\d{4})-Q([1-4])$/.exec(period);
  const y = m ? Number(m[1]) : new Date().getUTCFullYear();
  const q = m ? Number(m[2]) : 1;
  return new Date(Date.UTC(y, q * 3, 0, 22, 59, 59)); // last day of the quarter, Lagos time
}

type Due = {
  studentId: string;
  userId: string;
  name: string;
  firstName: string;
  matric: string | null;
  email: string;
  level: string;
  amount: number;
  parents: { email: string; firstName: string }[];
};

/* Students (approved/enrolled) whose fee for the current quarter is not paid and who were not reminded recently. */
async function findDue(force: boolean) {
  const cur = currentPeriod();
  const students = await prisma.studentProfile.findMany({
    where: { status: { in: ["APPROVED", "ENROLLED"] }, user: { isActive: true } },
    select: {
      id: true,
      createdAt: true,
      matricNumber: true,
      user: { select: { id: true, email: true, firstName: true, lastName: true, childLinks: { select: { parent: { select: { email: true, firstName: true } } } } } },
      level: { select: { name: true } },
      termFees: { where: { period: cur.period }, select: { status: true } }
    }
  });

  const since = new Date(Date.now() - REMIND_EVERY_DAYS * 86400000);
  const recent = await prisma.feeReminderLog.findMany({
    where: { period: cur.period, sentAt: { gte: since } },
    select: { studentId: true }
  });
  const recentSet = new Set(recent.map((r) => r.studentId));
  const graceCut = Date.now() - NEW_STUDENT_GRACE_DAYS * 86400000;

  const due: Due[] = [];
  let paid = 0;
  let recentlyReminded = 0;
  let noFee = 0;
  let tooNew = 0;
  for (const s of students) {
    const amount = feeForLevel(s.level?.name);
    if (amount === null) { noFee++; continue; }
    if (s.termFees[0]?.status === "PAID") { paid++; continue; }
    if (s.createdAt.getTime() > graceCut) { tooNew++; continue; }
    if (!force && recentSet.has(s.id)) { recentlyReminded++; continue; }
    due.push({
      studentId: s.id,
      userId: s.user.id,
      name: `${s.user.firstName} ${s.user.lastName}`.trim(),
      firstName: s.user.firstName,
      matric: s.matricNumber,
      email: s.user.email,
      level: s.level?.name || "",
      amount,
      parents: s.user.childLinks.map((l) => l.parent).filter((p) => p && p.email)
    });
  }
  return { cur, due, stats: { paid, recentlyReminded, noFee, tooNew } };
}

export async function previewReminders() {
  const { cur, due, stats } = await findDue(false);
  return {
    period: cur.period,
    label: cur.label,
    willRemind: due.length,
    names: due.slice(0, 50).map((d) => d.name),
    ...stats,
    mailReady: mailConfigured()
  };
}

function isPlaceholderEmail(e: string) {
  return !e || !/.+@.+\..+/.test(e);
}

/* Sends reminders by e-mail (when e-mail is set up) and as an in-app notice. Never throws. */
export async function sendReminders(opts: { force?: boolean } = {}) {
  const result = { period: "", label: "", reminded: 0, emails: 0, notices: 0, skippedBatch: 0, mailReady: mailConfigured() };
  try {
    const { cur, due } = await findDue(Boolean(opts.force));
    result.period = cur.period;
    result.label = cur.label;
    const end = quarterEnd(cur.period);
    const daysLeft = Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86400000));
    const endText = end.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });
    const portal = (process.env.APP_URL || "").replace(/\/$/, "");
    const batch = due.slice(0, MAX_STUDENTS_PER_RUN);
    result.skippedBatch = due.length - batch.length;

    for (const d of batch) {
      const urgency = daysLeft <= 14 ? ` This quarter ends on ${endText} (${daysLeft} day${daysLeft === 1 ? "" : "s"} left).` : "";
      const title = `Quarterly fee reminder - ${cur.label}`;
      const msg = `Your quarterly fee of ${naira(d.amount)} for ${cur.label} is not yet paid. Lectures, live classes, exams and results open once it is paid.${urgency}`;
      let delivered = false;

      try {
        await prisma.notification.create({ data: { userId: d.userId, type: "PAYMENT", title, message: msg } });
        result.notices++;
        delivered = true;
      } catch (e) {
        console.error("reminder notice failed:", e);
      }

      if (result.mailReady) {
        if (!isPlaceholderEmail(d.email)) {
          const ok = await sendMail(
            d.email,
            `${title} - MAKNAZUL IRFAN ACADEMY`,
            `Assalamu alaikum ${d.firstName},\n\n${msg}\n\nTo pay: log in at ${portal}/login.html${d.matric ? ` with your Student ID (${d.matric})` : ""}, then open Quarterly Fee and pay online.\n\nIf you have already paid, please ignore this message or contact the school office.\n\nMAKNAZUL IRFAN ACADEMY`
          );
          if (ok) { result.emails++; delivered = true; }
        }
        for (const p of d.parents) {
          const ok = await sendMail(
            p.email,
            `${title} for ${d.name} - MAKNAZUL IRFAN ACADEMY`,
            `Assalamu alaikum ${p.firstName},\n\nThe quarterly fee of ${naira(d.amount)} for ${d.name}${d.matric ? ` (${d.matric})` : ""}, ${d.level}, for ${cur.label} is not yet paid.${urgency}\n\nLectures, live classes, exams and results open once it is paid. You can pay online: log in at ${portal}/login.html and open the fee page, or contact the school office.\n\nIf you have already paid, please ignore this message.\n\nMAKNAZUL IRFAN ACADEMY`
          );
          if (ok) { result.emails++; delivered = true; }
        }
      }

      if (delivered) {
        await prisma.feeReminderLog.create({ data: { studentId: d.studentId, period: cur.period } });
        result.reminded++;
      }
    }
  } catch (e) {
    console.error("sendReminders failed:", e);
  }
  return result;
}
