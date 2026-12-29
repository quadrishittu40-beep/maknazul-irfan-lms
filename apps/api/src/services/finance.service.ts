import { prisma } from "../config/prisma";

/* Start of a Lagos (UTC+1) calendar month as a UTC instant */
export function lagosMonthStart(offsetMonths: number): Date {
  const n = new Date(Date.now() + 3600000);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + offsetMonths, 1) - 3600000);
}

export function lagosDayStart(): Date {
  const n = new Date(Date.now() + 3600000);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - 3600000);
}

/* Money received in a period, split by what it was for */
export async function incomeBetween(from: Date, to: Date) {
  const range = { gte: from, lt: to };
  const [courses, adm, term, exam, cert] = await Promise.all([
    prisma.payment.aggregate({ where: { status: "PAID", createdAt: range }, _sum: { amount: true }, _count: true }),
    prisma.admissionFee.aggregate({ where: { status: "PAID", paidAt: range }, _sum: { amount: true }, _count: true }),
    prisma.termFee.aggregate({ where: { status: "PAID", paidAt: range }, _sum: { amount: true }, _count: true }),
    prisma.examRegistration.aggregate({ where: { status: "PAID", paidAt: range }, _sum: { amount: true }, _count: true }),
    prisma.certificate.aggregate({ where: { feeStatus: "PAID", feePaidAt: range, feeAmount: { gt: 0 } }, _sum: { feeAmount: true }, _count: true })
  ]);
  const parts = [
    { label: "Quarterly fees", amount: Number(term._sum.amount || 0), count: term._count },
    { label: "Admission fees", amount: Number(adm._sum.amount || 0), count: adm._count },
    { label: "Exam fees", amount: Number(exam._sum.amount || 0), count: exam._count },
    { label: "Certificate fees", amount: Number(cert._sum.feeAmount || 0), count: cert._count },
    { label: "Course payments", amount: Number(courses._sum.amount || 0), count: courses._count }
  ];
  return { total: parts.reduce((t, p) => t + p.amount, 0), parts };
}

/* "YYYY-MM" of a Lagos month start */
export function monthKey(d: Date): string {
  const l = new Date(d.getTime() + 3600000);
  return `${l.getUTCFullYear()}-${String(l.getUTCMonth() + 1).padStart(2, "0")}`;
}
