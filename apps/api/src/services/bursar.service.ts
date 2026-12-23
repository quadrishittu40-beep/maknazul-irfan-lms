import { prisma } from "../config/prisma";
import { feeForLevel, currentPeriod, periodInfo } from "./termfee.service";
import { sendMail, mailConfigured } from "./mail.service";
import { lastRun, markTask } from "./backup.service";
import { lagosToday } from "./birthday.service";

export type Txn = {
  id: string;
  type: string;
  reference: string;
  payer: string;
  payerId: string;
  detail: string;
  amount: number;
  status: string;
  method: string;
  date: string;
  receiptUrl: string | null;
};

const naira = (n: number) => "N" + Math.round(n).toLocaleString("en-NG");
const fullName = (u?: { firstName: string; lastName: string } | null) => (u ? `${u.firstName} ${u.lastName}`.trim() : "");
const method = (p: any) => String(p || "").replace("_", " ");

/* First and last moment of a quarter, in Lagos time, as UTC dates. */
export function periodRange(period: string): { from: Date; to: Date; label: string } {
  const info = periodInfo(period);
  const m = /^(\d{4})-Q([1-4])$/.exec(info.period)!;
  const y = Number(m[1]);
  const q = Number(m[2]);
  const from = new Date(Date.UTC(y, (q - 1) * 3, 1, 0, 0, 0) - 3600000);
  const to = new Date(Date.UTC(y, q * 3, 1, 0, 0, 0) - 3600000 - 1);
  return { from, to, label: info.label };
}

export function parseRange(q: any): { from: Date; to: Date; label: string; period: string | null } {
  const from = q.from ? new Date(`${String(q.from)}T00:00:00.000Z`) : null;
  const to = q.to ? new Date(`${String(q.to)}T23:59:59.999Z`) : null;
  if (from && to && !isNaN(from.getTime()) && !isNaN(to.getTime())) {
    from.setTime(from.getTime() - 3600000);
    to.setTime(to.getTime() - 3600000);
    return { from, to, label: `${String(q.from)} to ${String(q.to)}`, period: null };
  }
  const period = periodInfo(String(q.period || currentPeriod().period)).period;
  return { ...periodRange(period), period };
}

/* Every money movement in the range, from all payment tables, newest first. */
export async function listTransactions(range: { from: Date; to: Date }): Promise<Txn[]> {
  const win = { gte: range.from, lte: range.to };
  const stu = { select: { matricNumber: true, user: { select: { firstName: true, lastName: true } } } };

  const [terms, adms, regs, pays, exams, certs] = await Promise.all([
    prisma.termFee.findMany({ where: { OR: [{ paidAt: win }, { paidAt: null, createdAt: win }] }, include: { student: stu } }),
    prisma.admissionFee.findMany({ where: { OR: [{ paidAt: win }, { paidAt: null, createdAt: win }] }, include: { student: stu } }),
    prisma.registrationPayment.findMany({ where: { createdAt: win } }),
    prisma.payment.findMany({ where: { createdAt: win }, include: { student: stu, course: { select: { title: true } } } }),
    prisma.examRegistration.findMany({
      where: { OR: [{ paidAt: win }, { paidAt: null, createdAt: win }] },
      include: { student: stu, examSession: { select: { title: true } } }
    }),
    prisma.certificate.findMany({
      where: { feeReference: { not: null }, OR: [{ feePaidAt: win }, { feePaidAt: null, createdAt: win }] },
      include: { student: stu, course: { select: { title: true } } }
    })
  ]);

  const rows: Txn[] = [];
  for (const t of terms) {
    rows.push({
      id: t.id,
      type: "Quarterly fee",
      reference: t.reference,
      payer: fullName(t.student.user),
      payerId: t.student.matricNumber || "",
      detail: periodInfo(t.period).label,
      amount: Number(t.amount),
      status: t.status,
      method: method(t.provider),
      date: (t.paidAt || t.createdAt).toISOString(),
      receiptUrl: t.status === "PAID" ? `/api/pdf/receipt/termfee/${t.id}` : null
    });
  }
  for (const a of adms) {
    rows.push({
      id: a.id,
      type: "Admission fee",
      reference: a.reference,
      payer: fullName(a.student.user),
      payerId: a.student.matricNumber || "",
      detail: "Admission",
      amount: Number(a.amount),
      status: a.status,
      method: method(a.provider),
      date: (a.paidAt || a.createdAt).toISOString(),
      receiptUrl: a.status === "PAID" ? `/api/pdf/receipt/admission/${a.id}` : null
    });
  }
  for (const r of regs) {
    rows.push({
      id: r.id,
      type: "Admission fee (sign-up)",
      reference: r.reference,
      payer: r.email,
      payerId: "",
      detail: r.usedByStudentId ? "Used for an account" : "Not yet used",
      amount: Number(r.amount),
      status: r.status,
      method: "PAYSTACK",
      date: r.createdAt.toISOString(),
      receiptUrl: r.status === "PAID" ? `/api/pdf/receipt/reg/${r.reference}` : null
    });
  }
  for (const p of pays) {
    rows.push({
      id: p.id,
      type: "Course payment",
      reference: p.reference,
      payer: fullName(p.student.user),
      payerId: p.student.matricNumber || "",
      detail: p.course?.title || "",
      amount: Number(p.amount),
      status: p.status,
      method: method(p.provider),
      date: p.createdAt.toISOString(),
      receiptUrl: p.status === "PAID" ? `/api/pdf/receipt/${p.id}` : null
    });
  }
  for (const e of exams) {
    rows.push({
      id: e.id,
      type: "Exam fee",
      reference: e.reference,
      payer: fullName(e.student.user),
      payerId: e.student.matricNumber || "",
      detail: e.examSession?.title || "",
      amount: Number(e.amount),
      status: e.status,
      method: method(e.provider),
      date: (e.paidAt || e.createdAt).toISOString(),
      receiptUrl: e.status === "PAID" ? `/api/pdf/receipt/ref/${e.reference}` : null
    });
  }
  for (const c of certs) {
    rows.push({
      id: c.id,
      type: "Certificate fee",
      reference: c.feeReference || "",
      payer: fullName(c.student.user),
      payerId: c.student.matricNumber || "",
      detail: c.course?.title || "Certificate",
      amount: Number(c.feeAmount || 0),
      status: c.feeStatus,
      method: method(c.feeProvider as any),
      date: (c.feePaidAt || c.createdAt).toISOString(),
      receiptUrl: c.feeStatus === "PAID" ? `/api/pdf/receipt/ref/${c.feeReference}` : null
    });
  }
  rows.sort((a, b) => b.date.localeCompare(a.date));
  return rows;
}

export function filterTransactions(rows: Txn[], f: { type?: string; status?: string; q?: string }) {
  const q = String(f.q || "").trim().toLowerCase();
  return rows.filter(
    (r) =>
      (!f.type || r.type === f.type) &&
      (!f.status || r.status === f.status) &&
      (!q || r.payer.toLowerCase().includes(q) || r.reference.toLowerCase().includes(q) || r.payerId.toLowerCase().includes(q) || r.detail.toLowerCase().includes(q))
  );
}

export function summarise(rows: Txn[]) {
  const paid = rows.filter((r) => r.status === "PAID");
  const pending = rows.filter((r) => r.status === "PENDING");
  const sum = (a: Txn[]) => a.reduce((t, r) => t + r.amount, 0);
  const group = (key: "type" | "method") => {
    const m = new Map<string, { name: string; count: number; amount: number }>();
    for (const r of paid) {
      const k = r[key] || "Other";
      const cur = m.get(k) || { name: k, count: 0, amount: 0 };
      cur.count++;
      cur.amount += r.amount;
      m.set(k, cur);
    }
    return Array.from(m.values()).sort((a, b) => b.amount - a.amount);
  };
  return {
    collected: sum(paid),
    paidCount: paid.length,
    pending: sum(pending),
    pendingCount: pending.length,
    failedCount: rows.filter((r) => r.status === "FAILED" || r.status === "CANCELLED").length,
    refunded: sum(rows.filter((r) => r.status === "REFUNDED")),
    byType: group("type"),
    byMethod: group("method")
  };
}

/* Students who have not paid the quarterly fee for a period. */
export async function listOwing(period: string) {
  const p = periodInfo(period).period;
  const students = await prisma.studentProfile.findMany({
    where: { status: { in: ["APPROVED", "ENROLLED"] as any }, user: { isActive: true } },
    select: {
      matricNumber: true,
      guardianName: true,
      guardianPhone: true,
      user: { select: { firstName: true, lastName: true, phone: true, email: true } },
      level: { select: { name: true } },
      termFees: { where: { period: p }, select: { status: true } }
    },
    orderBy: { createdAt: "asc" }
  });
  let expected = 0;
  let collected = 0;
  let paidCount = 0;
  const owing: { name: string; id: string; level: string; amount: number; phone: string; guardian: string }[] = [];
  for (const s of students) {
    const amount = feeForLevel(s.level?.name);
    if (amount === null) continue;
    expected += amount;
    if (s.termFees[0]?.status === "PAID") {
      collected += amount;
      paidCount++;
    } else {
      owing.push({
        name: fullName(s.user),
        id: s.matricNumber || "",
        level: s.level?.name || "",
        amount,
        phone: s.user.phone || s.guardianPhone || "",
        guardian: [s.guardianName, s.guardianPhone].filter(Boolean).join(" ") || ""
      });
    }
  }
  return {
    period: p,
    label: periodInfo(p).label,
    expected,
    collected,
    outstanding: expected - collected,
    paidCount,
    owingCount: owing.length,
    owing
  };
}

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formulas
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: Txn[]): string {
  const head = ["Date (Lagos)", "Type", "Reference", "Payer", "ID number", "Detail", "Amount (NGN)", "Status", "Method"];
  const lines = [head.join(",")];
  for (const r of rows) {
    const d = new Date(new Date(r.date).getTime() + 3600000).toISOString().replace("T", " ").slice(0, 16);
    lines.push([d, r.type, r.reference, r.payer, r.payerId, r.detail, r.amount, r.status, r.method].map(csvCell).join(","));
  }
  return "﻿" + lines.join("\n");
}

/* Plain-text summary used by the e-mailed report. */
export async function reportText(range: { from: Date; to: Date; label: string; period: string | null }) {
  const rows = await listTransactions(range);
  const s = summarise(rows);
  const lines: string[] = [];
  lines.push(`Transactions report: ${range.label}`);
  lines.push("");
  lines.push(`Collected: ${naira(s.collected)} (${s.paidCount} payments)`);
  lines.push(`Pending: ${naira(s.pending)} (${s.pendingCount})`);
  if (s.failedCount) lines.push(`Failed or cancelled: ${s.failedCount}`);
  if (s.refunded) lines.push(`Refunded: ${naira(s.refunded)}`);
  if (s.byType.length) {
    lines.push("", "By type:");
    s.byType.forEach((t) => lines.push(`  ${t.name}: ${naira(t.amount)} (${t.count})`));
  }
  if (s.byMethod.length) {
    lines.push("", "By method:");
    s.byMethod.forEach((t) => lines.push(`  ${t.name}: ${naira(t.amount)} (${t.count})`));
  }
  if (range.period) {
    const o = await listOwing(range.period);
    lines.push("", `Quarterly fees (${o.label}): expected ${naira(o.expected)}, collected ${naira(o.collected)}, outstanding ${naira(o.outstanding)}.`);
    lines.push(`${o.paidCount} students have paid and ${o.owingCount} still owe.`);
  }
  return { text: lines.join("\n"), rows };
}

async function bursars(): Promise<{ email: string; firstName: string }[]> {
  return prisma.user.findMany({ where: { role: "BURSAR" as any, isActive: true }, select: { email: true, firstName: true } });
}

/* E-mails a report (with the transactions as a CSV) to one address. */
export async function emailReport(to: string, firstName: string, range: { from: Date; to: Date; label: string; period: string | null }) {
  if (!mailConfigured()) return false;
  const { text, rows } = await reportText(range);
  const csv = Buffer.from(toCsv(rows), "utf8");
  return sendMail(
    to,
    `Transactions report - ${range.label} - MAKNAZUL IRFAN ACADEMY`,
    `Assalamu alaikum ${firstName},\n\n${text}\n\nThe full list is attached as a spreadsheet (CSV). Receipts and more detail are in the Bursar portal.\n\nMAKNAZUL IRFAN ACADEMY`,
    [{ filename: `transactions-${lagosToday().key}.csv`, content: csv }]
  );
}

/* Every Monday from 8 am (Lagos): the bursar gets the current quarter's report. */
export async function sendBursarWeekly(): Promise<{ sent: number } | "not due"> {
  const t = lagosToday();
  const lagos = new Date(Date.now() + 3600000);
  if (lagos.getUTCDay() !== 1 || lagos.getUTCHours() < 8) return "not due";
  const prev = await lastRun("bursar-weekly");
  if (prev?.detail === t.key) return "not due";
  const people = await bursars();
  let sent = 0;
  const range = { ...periodRange(currentPeriod().period), period: currentPeriod().period };
  for (const b of people) {
    if (await emailReport(b.email, b.firstName, range)) sent++;
  }
  await markTask("bursar-weekly", t.key);
  return { sent };
}
