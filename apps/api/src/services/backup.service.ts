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

/* Builds a backup and e-mails it to the admins. Never throws. */
export async function emailBackup(): Promise<{ ok: boolean; message: string; sentTo: number; bytes: number }> {
  try {
    if (!mailConfigured()) return { ok: false, message: "E-mail is not set up on the server.", sentTo: 0, bytes: 0 };
    const b = await buildBackup(true);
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
      `Records saved: ${total}\n${lines}\n\n` +
      (small
        ? `The backup file is attached (${b.filename}). Keep it somewhere safe and do not share it: it contains student and account data. To save space, uploaded study files (PDFs and similar) are not inside this e-mailed copy. The Download backup button in the admin portal includes them.\n`
        : `The backup is too large to attach (${Math.round(b.buffer.length / 1024)} KB). Please log in as admin and download it from Profile > Data backup.\n`) +
      `\nMAKNAZUL IRFAN ACADEMY`;
    let sent = 0;
    for (const addr of to) {
      const ok = await sendMail(
        addr,
        `Database backup ${b.createdAt.toISOString().slice(0, 10)} - MAKNAZUL IRFAN ACADEMY`,
        body,
        small ? [{ filename: b.filename, content: b.buffer }] : undefined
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
