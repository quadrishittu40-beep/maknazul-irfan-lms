import { prisma } from "../config/prisma";

/* Quarterly tuition by level. Level names may be written either way:
   Beginner (Ibtida'i)      = الابتدائي  (formerly "Primary")
   Intermediate (I'dadi)    = الإعدادي   (formerly "Junior Secondary")
   Advanced (Thanawi)       = الثانوي    (formerly "Senior Secondary") */
export function feeForLevel(levelName?: string | null): number | null {
  const n = String(levelName || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f\u064b-\u065f]/g, "")
    .toLowerCase()
    .replace(/[^a-z\u0600-\u06ff]/g, "");
  const has = (...keys: string[]) => keys.some((k) => n.includes(k));
  if (has("junior", "intermediate", "idad", "اعداد", "إعداد")) return Number(process.env.TERM_FEE_JUNIOR || 210000);
  if (has("senior", "advanced", "thanaw", "ثانو")) return Number(process.env.TERM_FEE_SENIOR || 300000);
  if (has("primary", "beginner", "ibtid", "ابتد")) return Number(process.env.TERM_FEE_PRIMARY || 150000);
  return null;
}

/* Quarters follow the calendar (Lagos time): Jan-Mar, Apr-Jun, Jul-Sep, Oct-Dec */
export function currentPeriod(now: Date = new Date()) {
  const d = new Date(now.getTime() + 60 * 60 * 1000);
  const year = d.getUTCFullYear();
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  return periodInfo(`${year}-Q${q}`);
}

export function periodInfo(period: string) {
  const m = /^(\d{4})-Q([1-4])$/.exec(period);
  const year = m ? m[1] : String(new Date().getUTCFullYear());
  const q = m ? Number(m[2]) : 1;
  const months = ["Jan – Mar", "Apr – Jun", "Jul – Sep", "Oct – Dec"][q - 1];
  return { period: `${year}-Q${q}`, label: `Quarter ${q}, ${year} (${months})` };
}

export async function hasPaidCurrentTerm(studentId: string): Promise<boolean> {
  const rec = await prisma.termFee.findUnique({
    where: { studentId_period: { studentId, period: currentPeriod().period } },
    select: { status: true }
  });
  return rec?.status === "PAID";
}
