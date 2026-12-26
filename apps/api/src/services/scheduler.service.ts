import { emailBackup, lastRun, markTask } from "./backup.service";
import { sendReminders } from "./feereminder.service";
import { sendBirthdayEmails, lagosToday } from "./birthday.service";
import { sendCalendarWishes, sendMilestoneWishes, sendIslamicWishes } from "./occasion.service";
import { sendBursarWeekly } from "./bursar.service";
import { sendLiveClassReminders } from "./liveclass.service";

let running = false;

const hoursSince = (d?: Date | null) => (d ? (Date.now() - d.getTime()) / 3600000 : Infinity);
const lagosHour = () => new Date(Date.now() + 3600000).getUTCHours();
const lagosDayOf = (d: Date) => new Date(d.getTime() + 3600000).toISOString().slice(0, 10);

/* Runs whatever is due. Safe to call often: each job checks when it last ran (stored in the database). */
export async function runDailyJobs(): Promise<Record<string, unknown>> {
  if (running) return { skipped: "already running" };
  running = true;
  const out: Record<string, unknown> = {};
  try {
    // Daily backup and activity e-mail: once per Lagos day, from 7 am (not "24 hours after the last one",
    // which slipped later every day and could miss the morning).
    const b = await lastRun("backup-email");
    const backupDue = lagosHour() >= 7 && (!b || lagosDayOf(b.at) !== lagosToday().key) && hoursSince(b?.at) >= 6;
    if (backupDue) out.backup = await emailBackup();
    else out.backup = "not due";

    // fee reminders go out from 8 am Lagos time, at most once a day
    const r = await lastRun("fee-reminders");
    if (lagosHour() >= 8 && hoursSince(r?.at) >= 20) {
      const res = await sendReminders();
      await markTask("fee-reminders", `${res.reminded} students`);
      out.reminders = res;
    } else out.reminders = "not due";

    // weekly finance report to the bursar (Mondays from 8 am Lagos)
    out.bursar = await sendBursarWeekly();

    // live class reminders: anything starting within the next hour (each class once)
    out.liveReminders = await sendLiveClassReminders();

    // graduation / level-completion wishes (cheap scan, safe to run every time)
    const ms = await sendMilestoneWishes();
    out.milestones = ms;

    // resumption, vacation and exam-start wishes, from 7 am Lagos time
    if (lagosHour() >= 7) {
      out.calendar = await sendCalendarWishes();
      out.islamic = await sendIslamicWishes();
    }

    // birthday wishes by e-mail, once per Lagos day, from 7 am
    const bd = await lastRun("birthday-mail");
    const today = lagosToday().key;
    if (lagosHour() >= 7 && bd?.detail !== today) {
      const res = await sendBirthdayEmails();
      await markTask("birthday-mail", today);
      out.birthdays = res;
    } else out.birthdays = "not due";
  } catch (e) {
    console.error("runDailyJobs failed:", e);
    out.error = "failed";
  } finally {
    running = false;
  }
  return out;
}

/* Checks every 30 minutes while the server is awake. An outside pinger (see /api/ops/cron) also wakes it daily. */
export function startScheduler() {
  setTimeout(() => void runDailyJobs(), 2 * 60 * 1000);
  setInterval(() => void runDailyJobs(), 30 * 60 * 1000);
}
