import zlib from "zlib";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { sendMail, mailConfigured } from "./mail.service";

/* Largest attachment we e-mail (Brevo allows about 4 MB after encoding). Bigger backups are download-only. */
const MAX_EMAIL_BYTES = 2_800_000;

function lowerFirst(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

function replacer(this: any, key: string, value: any) {
  const raw = this ? this[key] : value;
  if (raw && (Buffer.isBuffer(raw) || raw instanceof Uint8Array)) {
    return { __bytes: Buffer.from(raw).toString("base64") };
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}

/* Big tables whose file contents are left out of the e-mailed copy (the Download button always has everything). */
const HEAVY_TABLES = ["MaterialFile"];

/* Reads every table and packs it into one compressed JSON file. light = leave out uploaded study files. */
export async function buildBackup(light = false) {
  const models = Prisma.dmmf.datamodel.models.map((m) => m.name);
  const tables: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const name of models) {
    const delegate = (prisma as any)[lowerFirst(name)];
    if (!delegate || typeof delegate.findMany !== "function") continue;
    if (light && HEAVY_TABLES.includes(name)) {
      counts[name] = await delegate.count();
      continue;
    }
    const rows = await delegate.findMany();
    tables[name] = rows;
    counts[name] = rows.length;
  }
  const createdAt = new Date();
  const json = JSON.stringify(
    { app: "maknazul-irfan-lms", createdAt: createdAt.toISOString(), counts, omitted: light ? HEAVY_TABLES : [], tables },
    replacer
  );
  const buffer = zlib.gzipSync(Buffer.from(json, "utf8"), { level: 9 });
  const lagos = new Date(createdAt.getTime() + 3600000).toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  return { buffer, counts, createdAt, filename: `maknazul-backup-${lagos}.json.gz` };
}

/* Brevo refuses .gz attachments, so the e-mailed copy is wrapped in a plain .zip (stored, no extra compression). */
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
export function zipSingle(name: string, data: Buffer): Buffer {
  const n = Buffer.from(name, "utf8");
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28);
  const offset = local.length + n.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + n.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([local, n, data, central, n, end]);
}

export async function markTask(key: string, detail?: string) {
  await prisma.systemTask.upsert({
    where: { key },
    update: { lastRunAt: new Date(), detail: detail || null },
    create: { key, lastRunAt: new Date(), detail: detail || null }
  });
}

export async function lastRun(key: string): Promise<{ at: Date; detail: string | null } | null> {
  const t = await prisma.systemTask.findUnique({ where: { key } });
  return t ? { at: t.lastRunAt, detail: t.detail } : null;
}

async function backupRecipients(): Promise<string[]> {
  const admins = await prisma.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { email: true } });
  const list = admins.map((a) => a.email);
  for (const extra of [process.env.ADMIN_COPY_EMAIL, process.env.BACKUP_EMAIL]) {
    for (const e of String(extra || "").split(",")) if (e.trim()) list.push(e.trim());
  }
  return Array.from(new Set(list.map((e) => e.toLowerCase())));
}

const FRIENDLY: Record<string, string> = {
  User: "New accounts", StudentProfile: "New student applications", CourseEnrollment: "Course enrolments",
  TestAttempt: "Tests taken", Payment: "Payment records", Certificate: "Certificates issued",
  LiveClass: "Live classes scheduled", Announcement: "Announcements", Lecture: "Lectures added"
};

/* Plain-text summary of the last 24 hours, put at the top of the daily admin e-mail. Never throws. */
export async function activitySummary(): Promise<string> {
  const out: string[] = [];
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    out.push("ACTIVITY IN THE LAST 24 HOURS");
    let any = false;
    for (const m of Prisma.dmmf.datamodel.models) {
      if (!FRIENDLY[m.name] || !m.fields.some((f) => f.name === "createdAt")) continue;
      const d = (prisma as any)[lowerFirst(m.name)];
      const n = d ? await d.count({ where: { createdAt: { gte: since } } }) : 0;
      if (n) { out.push(`  ${FRIENDLY[m.name]}: ${n}`); any = true; }
    }
    const { listTransactions, summarise } = await import("./bursar.service");
    const rows = await listTransactions({ from: since, to: new Date() });
    const s = summarise(rows);
    const naira = (n: number) => "N" + Math.round(n).toLocaleString("en-NG");
    out.push(`  Money received: ${naira(s.collected)} (${s.paidCount} payments)`);
    if (s.pendingCount) out.push(`  Payments waiting: ${naira(s.pending)} (${s.pendingCount})`);
    if (s.failedCount) out.push(`  Failed or cancelled payments: ${s.failedCount}`);
    if (!any && !rows.length) out.push("  No new activity.");
    const status = await prisma.studentProfile.groupBy({ by: ["status"], _count: { _all: true } });
    out.push("", "STUDENTS NOW: " + status.map((x: any) => `${x.status.toLowerCase()} ${x._count._all}`).join(", "));
  } catch (e) {
    console.error("activitySummary failed:", e);
    out.push("(Activity summary could not be prepared today.)");
  }
  return out.join("\n");
}

/* Builds a backup and e-mails it to the admins. Never throws. */
export async function emailBackup(): Promise<{ ok: boolean; message: string; sentTo: number; bytes: number }> {
  try {
    if (!mailConfigured()) return { ok: false, message: "E-mail is not set up on the server.", sentTo: 0, bytes: 0 };
    const b = await buildBackup(true);
    const activity = await activitySummary();
    const to = await backupRecipients();
    if (!to.length) return { ok: false, message: "No admin e-mail address found.", sentTo: 0, bytes: b.buffer.length };
    const total = Object.values(b.counts).reduce((t, n) => t + n, 0);
    const small = b.buffer.length <= MAX_EMAIL_BYTES;
    const lines = Object.entries(b.counts)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `  ${k}: ${n}`)
      .join("\n");
    const body =
      `Assalamu alaikum,\n\nThis is the database backup of MAKNAZUL IRFAN ACADEMY made on ${b.createdAt.toUTCString()}.\n` +
      `${activity}\n\nRECORDS SAVED IN THE BACKUP: ${total}\n${lines}\n\n` +
      (small
        ? `The backup is attached as a zip file. Unzip it to get ${b.filename}; that is the file the Restore tool accepts. Keep it somewhere safe and do not share it: it contains student and account data. To save space, uploaded study files (PDFs and similar) are not inside this e-mailed copy. The Download backup button in the admin portal includes them.\n`
        : `The backup is too large to attach (${Math.round(b.buffer.length / 1024)} KB). Please log in as admin and download it from Profile > Data backup.\n`) +
      `\nMAKNAZUL IRFAN ACADEMY`;
    let sent = 0;
    for (const addr of to) {
      const ok = await sendMail(
        addr,
        `Database backup ${b.createdAt.toISOString().slice(0, 10)} - MAKNAZUL IRFAN ACADEMY`,
        body,
        small ? [{ filename: b.filename.replace(/\.json\.gz$/, ".zip"), content: zipSingle(b.filename, b.buffer) }] : undefined
      );
      if (ok) sent++;
    }
    if (sent) await markTask("backup-email", `${sent} sent, ${b.buffer.length} bytes${small ? "" : " (not attached)"}`);
    return {
      ok: sent > 0,
      message: sent
        ? small
          ? `Backup e-mailed to ${sent} address${sent === 1 ? "" : "es"}.`
          : `Backup is too large to attach. A notice was e-mailed to ${sent}; use Download instead.`
        : "The e-mail could not be sent. Check the Brevo settings.",
      sentTo: sent,
      bytes: b.buffer.length
    };
  } catch (e) {
    console.error("emailBackup failed:", e);
    return { ok: false, message: "Backup failed. Please try again.", sentTo: 0, bytes: 0 };
  }
}
