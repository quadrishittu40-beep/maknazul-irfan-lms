import zlib from "zlib";
import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";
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

/* The bursar gets the daily report (activity, payments, counts) but not the full database copy. */
async function bursarRecipients(): Promise<string[]> {
  const b = await prisma.user.findMany({ where: { role: "BURSAR", isActive: true }, select: { email: true } });
  return Array.from(new Set(b.map((x) => x.email.toLowerCase()).filter((e) => !/noemail|\.local$/i.test(e))));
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

/* Deleted, deactivated, suspended or rejected accounts are left out of every figure in the report. */
const LIVE_FILTER: Record<string, any> = {
  User: { isActive: true },
  StudentProfile: { user: { isActive: true }, status: { notIn: ["REJECTED", "SUSPENDED"] } }
};

/* Plain-text summary of the last 24 hours, used at the top of the daily admin report. Never throws. */
export async function activitySummary(): Promise<string> {
  const out: string[] = [];
  try {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    out.push("ACTIVITY IN THE LAST 24 HOURS");
    let any = false;
    for (const m of Prisma.dmmf.datamodel.models) {
      if (!FRIENDLY[m.name] || !m.fields.some((f) => f.name === "createdAt")) continue;
      const d = (prisma as any)[lowerFirst(m.name)];
      const n = d ? await d.count({ where: { createdAt: { gte: since }, ...LIVE_FILTER[m.name] } }) : 0;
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
    const status = await prisma.studentProfile.groupBy({
      by: ["status"],
      where: { user: { isActive: true }, status: { notIn: ["REJECTED", "SUSPENDED"] } },
      _count: { _all: true }
    });
    out.push("", "STUDENTS NOW: " + (status.length ? status.map((x: any) => `${x.status.toLowerCase()} ${x._count._all}`).join(", ") : "none"));
    const roles = await prisma.user.groupBy({ by: ["role"], where: { isActive: true }, _count: { _all: true } });
    out.push("ACTIVE ACCOUNTS NOW: " + roles.map((x: any) => `${String(x.role).toLowerCase()} ${x._count._all}`).join(", "));
    out.push("(Deleted, deactivated, suspended and rejected accounts are not counted.)");
  } catch (e) {
    console.error("activitySummary failed:", e);
    out.push("(Activity summary could not be prepared today.)");
  }
  return out.join("\n");
}

/* One PDF: the readable daily report, with the full backup file saved inside it as an attachment.
   Stored uncompressed (compress: false) so the Restore tool can take the backup straight back out of the PDF. */
function buildReportPdf(o: {
  activity: string;
  counts: Record<string, number>;
  total: number;
  createdAt: Date;
  filename: string;
  data: Buffer | null;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 48, compress: false });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      const GREEN = "#064e3b";
      const lagos = new Date(o.createdAt.getTime() + 3600000).toISOString().replace("T", " ").slice(0, 16);
      try {
        const logoPath = path.resolve(__dirname, "../../web/assets/logo.png");
        if (fs.existsSync(logoPath)) doc.image(logoPath, 595.28 - 48 - 64, 40, { fit: [64, 64] });
      } catch { /* logo is optional */ }
      doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(18).text("MAKNAZUL IRFAN ACADEMY");
      doc.fontSize(13).text("Daily Report and Database Backup");
      doc.moveDown(0.3).fillColor("#555555").font("Helvetica").fontSize(10).text(`Made on ${lagos} (Lagos time)`);
      doc.moveDown(0.8);

      doc.fillColor("#111111").font("Helvetica").fontSize(11);
      for (const line of o.activity.split("\n")) {
        if (/^[A-Z][A-Z0-9 ]+$/.test(line.trim()) || /^(ACTIVITY|STUDENTS NOW|ACTIVE ACCOUNTS NOW)/.test(line)) {
          doc.moveDown(0.4).font("Helvetica-Bold").fillColor(GREEN).text(line).font("Helvetica").fillColor("#111111");
        } else if (line.trim()) {
          doc.text(line);
        }
      }

      doc.moveDown(0.8).font("Helvetica-Bold").fillColor(GREEN).fontSize(11).text(`RECORDS SAVED IN THE BACKUP: ${o.total}`);
      doc.font("Helvetica").fillColor("#111111").fontSize(10);
      const rows = Object.entries(o.counts).filter(([, n]) => n > 0);
      const half = Math.ceil(rows.length / 2);
      const left = rows.slice(0, half);
      const right = rows.slice(half);
      const top = doc.y + 4;
      left.forEach(([k, n], i) => doc.text(`${k}: ${n}`, 48, top + i * 13, { lineBreak: false }));
      right.forEach(([k, n], i) => doc.text(`${k}: ${n}`, 300, top + i * 13, { lineBreak: false }));
      doc.x = 48;
      doc.y = top + half * 13 + 10;

      doc.moveDown(0.6).font("Helvetica").fontSize(10).fillColor("#333333");
      if (o.data) {
        doc.text(
          `The full database backup (${o.filename}) is saved inside this PDF. To restore it, log in as admin, open Profile > Restore from a backup, and choose this PDF file. ` +
            "Uploaded study files (PDFs and similar) are not included in this e-mailed copy; the Download backup button in the admin portal includes them. " +
            "Keep this file somewhere safe and do not share it: it contains student and account data.",
          48,
          doc.y,
          { width: 500 }
        );
        doc.file(o.data, { name: o.filename, type: "application/gzip", description: "MAKNAZUL IRFAN database backup" });
      } else {
        doc.text(
          "The backup is too large to e-mail. Please log in as admin and use Profile > Download backup to get the full file.",
          48,
          doc.y,
          { width: 500 }
        );
      }
      doc.end();
    } catch (e) {
      reject(e);
    }
  });
}

/* Bursar report: money movements of the last 24 hours only. No accounts, students, courses or database copy. */
async function buildBursarReport(): Promise<{ pdf: Buffer; text: string }> {
  const { listTransactions, summarise } = await import("./bursar.service");
  const to = new Date();
  const from = new Date(to.getTime() - 24 * 3600 * 1000);
  const rows = await listTransactions({ from, to });
  const sum = summarise(rows);
  const naira = (n: number) => "N" + Math.round(n).toLocaleString("en-NG");
  const lagos = (d: Date | string) => new Date(new Date(d).getTime() + 3600000).toISOString().replace("T", " ").slice(0, 16);
  const lines: string[] = [
    `Money received: ${naira(sum.collected)} (${sum.paidCount} payments)`,
    `Payments waiting: ${naira(sum.pending)} (${sum.pendingCount})`,
    `Failed or cancelled payments: ${sum.failedCount}`
  ];
  const text = `TRANSACTIONS IN THE LAST 24 HOURS\n${lines.map((l) => "  " + l).join("\n")}`;

  const pdf: Buffer = await new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ size: "A4", margin: 40 });
      const chunks: Buffer[] = [];
      doc.on("data", (c: Buffer) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
      const GREEN = "#064e3b";
      try {
        const logoPath = path.resolve(__dirname, "../../web/assets/logo.png");
        if (fs.existsSync(logoPath)) doc.image(logoPath, 595.28 - 40 - 60, 34, { fit: [60, 60] });
      } catch { /* logo is optional */ }
      doc.fillColor(GREEN).font("Helvetica-Bold").fontSize(18).text("MAKNAZUL IRFAN ACADEMY");
      doc.fontSize(13).text("Daily Transactions Report");
      doc.moveDown(0.3).fillColor("#555555").font("Helvetica").fontSize(10)
        .text(`Period: ${lagos(from)} to ${lagos(to)} (Lagos time)`);
      doc.moveDown(0.8).fillColor("#111111").fontSize(11);
      lines.forEach((l) => doc.text(l));

      if (sum.byType.length) {
        doc.moveDown(0.6).font("Helvetica-Bold").fillColor(GREEN).text("PAID, BY TYPE").font("Helvetica").fillColor("#111111");
        sum.byType.forEach((t) => doc.text(`${t.name}: ${naira(t.amount)} (${t.count})`));
      }
      if (sum.byMethod.length) {
        doc.moveDown(0.6).font("Helvetica-Bold").fillColor(GREEN).text("PAID, BY METHOD").font("Helvetica").fillColor("#111111");
        sum.byMethod.forEach((t) => doc.text(`${t.name}: ${naira(t.amount)} (${t.count})`));
      }

      doc.moveDown(0.8).font("Helvetica-Bold").fillColor(GREEN).text("TRANSACTIONS").font("Helvetica").fontSize(9).fillColor("#111111");
      if (!rows.length) {
        doc.moveDown(0.3).text("No transactions in this period.");
      } else {
        for (const r of rows.slice(0, 150)) {
          if (doc.y > 770) doc.addPage();
          doc.moveDown(0.35).font("Helvetica-Bold").text(`${lagos(r.date)}  ${r.payer}  -  ${naira(r.amount)}  [${r.status}]`)
            .font("Helvetica").fillColor("#444444").text(`${r.type}${r.detail ? " - " + r.detail : ""}  |  ${r.method || "-"}  |  ${r.reference || "-"}`)
            .fillColor("#111111");
        }
        if (rows.length > 150) doc.moveDown(0.5).text(`...and ${rows.length - 150} more. Open the bursar portal for the full list.`);
      }
      doc.end();
    } catch (e) {
      reject(e);
    }
  });
  return { pdf, text };
}

/* Builds a backup and e-mails the PDF report to the admins. Never throws. */
export async function emailBackup(): Promise<{ ok: boolean; message: string; sentTo: number; bytes: number }> {
  try {
    if (!mailConfigured()) return { ok: false, message: "E-mail is not set up on the server.", sentTo: 0, bytes: 0 };
    const b = await buildBackup(true);
    const activity = await activitySummary();
    for (const name of ["User", "StudentProfile"]) {
      if (b.counts[name] !== undefined) b.counts[name] = await (prisma as any)[lowerFirst(name)].count({ where: LIVE_FILTER[name] });
    }
    const to = await backupRecipients();
    if (!to.length) return { ok: false, message: "No admin e-mail address found.", sentTo: 0, bytes: b.buffer.length };
    const total = Object.values(b.counts).reduce((t, n) => t + n, 0);
    const small = b.buffer.length <= MAX_EMAIL_BYTES;
    const pdf = await buildReportPdf({
      activity,
      counts: b.counts,
      total,
      createdAt: b.createdAt,
      filename: b.filename,
      data: small ? b.buffer : null
    });
    const day = b.createdAt.toISOString().slice(0, 10);
    const body =
      `Assalamu alaikum,\n\nThe daily report and database backup of MAKNAZUL IRFAN ACADEMY (${b.createdAt.toUTCString()}) is attached as a PDF.\n\n` +
      `${activity}\n\nRECORDS SAVED IN THE BACKUP: ${total}\n\n` +
      (small
        ? "The full backup is saved inside the PDF and can be restored from the admin portal. Keep it somewhere safe and do not share it: it contains student and account data.\n"
        : "The backup is too large to attach. Please log in as admin and download it from Profile > Data backup.\n") +
      `\nMAKNAZUL IRFAN ACADEMY`;
    let sent = 0;
    /* bursar copy: the day's transactions only, nothing from the rest of the database */
    const adminSet = new Set(to);
    const bursarTo = (await bursarRecipients()).filter((e) => !adminSet.has(e));
    if (bursarTo.length) {
      try {
        const br = await buildBursarReport();
        const bursarBody =
          `Assalamu alaikum,\n\nThe daily transactions report of MAKNAZUL IRFAN ACADEMY (${b.createdAt.toUTCString()}) is attached as a PDF.\n\n${br.text}\n\nMAKNAZUL IRFAN ACADEMY`;
        for (const addr of bursarTo) {
          const ok = await sendMail(addr, `Daily transactions report ${day} - MAKNAZUL IRFAN ACADEMY`, bursarBody, [
            { filename: `maknazul-transactions-${day}.pdf`, content: br.pdf }
          ]);
          if (ok) sent++;
        }
      } catch (e) {
        console.error("bursar daily report failed:", e);
      }
    }
    for (const addr of to) {
      const ok = await sendMail(addr, `Database backup ${day} - MAKNAZUL IRFAN ACADEMY`, body, [
        { filename: `maknazul-daily-report-${day}.pdf`, content: pdf }
      ]);
      if (ok) sent++;
    }
    if (sent) await markTask("backup-email", `${sent} sent, ${pdf.length} bytes PDF${small ? "" : " (no data inside)"}`);
    return {
      ok: sent > 0,
      message: sent
        ? small
          ? `Report and backup e-mailed to ${sent} address${sent === 1 ? "" : "es"}.`
          : `Report e-mailed to ${sent}. The backup is too large to attach; use Download instead.`
        : "The e-mail could not be sent. Check the Brevo settings.",
      sentTo: sent,
      bytes: pdf.length
    };
  } catch (e) {
    console.error("emailBackup failed:", e);
    return { ok: false, message: "Backup failed. Please try again.", sentTo: 0, bytes: 0 };
  }
}
