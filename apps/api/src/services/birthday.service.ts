import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { sendMail, mailConfigured } from "./mail.service";

export type Celebrant = { id: string; firstName: string; lastName: string; email: string; role: string };

/* Today's date in Lagos (UTC+1) */
export function lagosToday() {
  const d = new Date(Date.now() + 3600000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), key: d.toISOString().slice(0, 10) };
}

const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function isBirthdayToday(dob: Date | string | null | undefined): boolean {
  if (!dob) return false;
  const d = new Date(dob);
  if (isNaN(d.getTime())) return false;
  const t = lagosToday();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  if (m === t.month && day === t.day) return true;
  // born on 29 February: celebrate on 28 February in years without one
  return m === 2 && day === 29 && t.month === 2 && t.day === 28 && !isLeap(t.year);
}

/* Everyone (students, parents, teachers, admins) whose birthday is today. */
export async function findCelebrants(): Promise<Celebrant[]> {
  const t = lagosToday();
  const leapExtra = t.month === 2 && t.day === 28 && !isLeap(t.year);
  const rows = await prisma.$queryRaw<Celebrant[]>(Prisma.sql`
    select x.id, x."firstName", x."lastName", x.email, x.role
    from (
      select u.id, u."firstName", u."lastName", u.email, u.role::text as role,
             coalesce(sp."dateOfBirth", u."dateOfBirth") as dob
      from "User" u
      left join "StudentProfile" sp on sp."userId" = u.id
      where u."isActive" = true
    ) x
    where x.dob is not null
      and ((extract(month from x.dob)::int = ${t.month}::int and extract(day from x.dob)::int = ${t.day}::int)
           ${leapExtra ? Prisma.sql`or (extract(month from x.dob)::int = 2 and extract(day from x.dob)::int = 29)` : Prisma.empty})
  `);
  return rows;
}

export const WISH_TEXT =
  "Barakallahu feek! May Allah grant you a long life filled with barakah, good health, beneficial knowledge and righteous deeds. Happy birthday!";

/* Emails and notifies today's celebrants. Never throws. */
export async function sendBirthdayEmails(): Promise<{ celebrants: number; emails: number }> {
  const out = { celebrants: 0, emails: 0 };
  try {
    const list = await findCelebrants();
    out.celebrants = list.length;
    for (const c of list) {
      try {
        await prisma.notification.create({
          data: { userId: c.id, type: "SYSTEM", title: "Happy birthday!", message: WISH_TEXT }
        });
      } catch (e) {
        console.error("birthday notice failed:", e);
      }
      if (mailConfigured() && c.email) {
        const ok = await sendMail(
          c.email,
          "Happy birthday - MAKNAZUL IRFAN ACADEMY",
          `Assalamu alaikum ${c.firstName},\n\n${WISH_TEXT}\n\nWith warm wishes from everyone at MAKNAZUL IRFAN ACADEMY.`
        );
        if (ok) out.emails++;
      }
    }
  } catch (e) {
    console.error("sendBirthdayEmails failed:", e);
  }
  return out;
}
