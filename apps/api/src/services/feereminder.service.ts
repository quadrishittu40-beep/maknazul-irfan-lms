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

type ExamOwed = { title: string; session: string; fee: number };

type Due = {
  studentId: string;
  userId: string;
  name: string;
  firstName: string;
  matric: string | null;
  email: string;
  level: string;
  amount: number | null; // quarterly fee owed (null = nothing owed)
  exams: ExamOwed[]; // exam fees owed
  parents: { email: string; firstName: string }[];
};

/* A student registered by a parent gets a made-up address (ward-xxxx@noemail.maknazul.local): never mail it. */
function isPlaceholderEmail(e: string) {
  return !e || !/.+@.+\..+/.test(e) || /\.local$/i.test(e.trim()) || /noemail/i.test(e);
}

/* Students (approved/enrolled) who owe this quarter's fee and/or an open exam fee and were not reminded recently.
   ignoreGrace: the automatic morning run skips students who joined in the last 3 days; a manual send does not. */
async function findDue(force: boolean, ignoreGrace: boolean) {
  const cur = currentPeriod();
  const now = new Date();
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

  const sessions = await prisma.examSession.findMany({
    where: { active: true, fee: { gt: 0 }, OR: [{ closesAt: null }, { closesAt: { gte: now } }] },
    select: { id: true, title: true, session: true, fee: true }
  });
  const paidExam = sessions.length
    ? await prisma.examRegistration.findMany({
        where: { examSessionId: { in: sessions.map((s) => s.id) }, status: "PAID" },
        select: { examSessionId: true, studentId: true }
      })
    : [];
  const paidSet = new Set(paidExam.map((r) => `${r.examSessionId}|${r.studentId}`));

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
  let owingExam = 0;
  for (const s of students) {
    const fee = feeForLevel(s.level?.name);
    const owesQuarter = fee !== null && s.termFees[0]?.status !== "PAID";
    const exams: ExamOwed[] = sessions
      .filter((x) => !paidSet.has(`${x.id}|${s.id}`))
      .map((x) => ({ title: x.title, session: x.session, fee: Number(x.fee) }));
    if (!owesQuarter && !exams.length) {
      if (fee === null) noFee++; else paid++;
      continue;
    }
    if (!ignoreGrace && s.createdAt.getTime() > graceCut) { tooNew++; continue; }
    if (!force && recentSet.has(s.id)) { recentlyReminded++; continue; }
    if (exams.length) owingExam++;
    due.push({
      studentId: s.id,
      userId: s.user.id,
      name: `${s.user.firstName} ${s.user.lastName}`.trim(),
      firstName: s.user.firstName,
      matric: s.matricNumber,
      email: s.user.email,
      level: s.level?.name || "",
      amount: owesQuarter ? (fee as number) : null,
      exams,
      parents: s.user.childLinks.map((l) => l.parent).filter((p) => p && p.email && !isPlaceholderEmail(p.email))
    });
  }
  return { cur, due, stats: { paid, recentlyReminded, noFee, tooNew, owingExam } };
}

export async function previewReminders() {
  const { cur, due, stats } = await findDue(false, true);
  return {
    period: cur.period,
    label: cur.label,
    willRemind: due.length,
    names: due.slice(0, 50).map((d) => d.name),
    ...stats,
    mailReady: mailConfigured()
  };
}

function owedLines(d: Due, label: string) {
  const lines: string[] = [];
  if (d.amount !== null) lines.push(`Quarterly fee for ${label}: ${naira(d.amount)}`);
  for (const e of d.exams) lines.push(`Exam fee (${e.title}, ${e.session}): ${naira(e.fee)}`);
  return lines;
}

/* Sends reminders by e-mail (when e-mail is set up) and as an in-app notice. Never throws.
   manual: sent by a person from the Admin or Bursar page (does not wait for the 3-day new-student grace). */
export async function sendReminders(opts: { force?: boolean; manual?: boolean } = {}) {
  const result = { period: "", label: "", reminded: 0, emails: 0, notices: 0, skippedBatch: 0, mailReady: mailConfigured() };
  try {
    const { cur, due } = await findDue(Boolean(opts.force), Boolean(opts.manual));
    result.period = cur.period;
    result.label = cur.label;
    const end = quarterEnd(cur.period);
    const daysLeft = Math.max(0, Math.ceil((end.getTime() - Date.now()) / 86400000));
    const endText = end.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });
    const portal = (process.env.APP_URL || "").replace(/\/$/, "");
    const batch = due.slice(0, MAX_STUDENTS_PER_RUN);
    result.skippedBatch = due.length - batch.length;

    for (const d of batch) {
      const urgency = d.amount !== null && daysLeft <= 14 ? ` This quarter ends on ${endText} (${daysLeft} day${daysLeft === 1 ? "" : "s"} left).` : "";
      const lines = owedLines(d, cur.label);
      const title = d.amount !== null && d.exams.length ? `Fee reminder (quarterly and exam) - ${cur.label}` : d.exams.length ? "Exam fee reminder" : `Quarterly fee reminder - ${cur.label}`;
      const msg = `Fees not yet paid: ${lines.join("; ")}. Lectures, live classes, exams and results open once the fees are paid.${urgency}`;
      let delivered = false;

      try {
        await prisma.notification.create({ data: { userId: d.userId, type: "PAYMENT", title, message: msg } });
        result.notices++;
        delivered = true;
      } catch (e) {
        console.error("reminder notice failed:", e);
      }

      if (result.mailReady) {
        const list = lines.map((l) => `  - ${l}`).join("\n");
        if (!isPlaceholderEmail(d.email)) {
          const ok = await sendMail(
            d.email,
            `${title} - MAKNAZUL IRFAN ACADEMY`,
            `Assalamu alaikum ${d.firstName},\n\nThese fees are not yet paid:\n${list}\n\nLectures, live classes, exams and results open once they are paid.${urgency}\n\nTo pay: log in at ${portal}/login.html${d.matric ? ` with your Student ID (${d.matric})` : ""}, then open Quarterly Fee (and Exam Registration for the exam fee) and pay online.\n\nIf you have already paid, please ignore this message or contact the school office.\n\nMAKNAZUL IRFAN ACADEMY`
          );
          if (ok) { result.emails++; delivered = true; }
        }
        // a student registered by a parent has no e-mail of their own: the parent gets the reminder
        for (const p of d.parents) {
          const ok = await sendMail(
            p.email,
            `${title} for ${d.name} - MAKNAZUL IRFAN ACADEMY`,
            `Assalamu alaikum ${p.firstName},\n\nThese fees for ${d.name}${d.matric ? ` (${d.matric})` : ""}, ${d.level}, are not yet paid:\n${list}\n\nLectures, live classes, exams and results open once they are paid.${urgency}\n\nYou can pay online: log in at ${portal}/login.html and open the fee page, or contact the school office.\n\nIf you have already paid, please ignore this message.\n\nMAKNAZUL IRFAN ACADEMY`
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
