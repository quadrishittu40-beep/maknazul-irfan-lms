import express, { Router } from "express";
import crypto from "crypto";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { buildBackup, emailBackup, lastRun } from "../services/backup.service";
import { previewReminders, sendReminders } from "../services/feereminder.service";
import { runDailyJobs } from "../services/scheduler.service";
import { mailConfigured } from "../services/mail.service";
import { previewRestore, applyRestore } from "../services/restore.service";

const router = Router();

/* =========================================================
   PUBLIC (secret key): lets a free outside timer wake the site daily and run the jobs
   Example: https://your-site/api/ops/cron?key=YOUR_CRON_SECRET
========================================================= */
function sameKey(a: string, b: string) {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

router.get("/cron", async (req, res) => {
  const secret = process.env.CRON_SECRET || "";
  const key = String(req.query.key || "");
  if (!secret || secret.length < 16 || !key || !sameKey(key, secret)) {
    return res.status(404).json({ success: false, message: "Not found" });
  }
  void runDailyJobs(); // runs in the background so the timer does not wait
  return res.json({ success: true, started: true });
});

/* =========================================================
   ADMIN ONLY
========================================================= */
router.use(requireAuth, requireRole("ADMIN"));

router.get("/backup/status", async (_req, res) => {
  try {
    const last = await lastRun("backup-email");
    const rem = await lastRun("fee-reminders");
    return success(res, {
      mailReady: mailConfigured(),
      cronConfigured: Boolean(process.env.CRON_SECRET && process.env.CRON_SECRET.length >= 16),
      lastBackupEmail: last ? { at: last.at, detail: last.detail } : null,
      lastReminderRun: rem ? { at: rem.at, detail: rem.detail } : null
    });
  } catch (e) {
    console.error("backup status error:", e);
    return failure(res, "Unable to load the backup status.", 500);
  }
});

router.get("/backup/download", async (_req, res) => {
  try {
    const b = await buildBackup();
    res.setHeader("Content-Type", "application/gzip");
    res.setHeader("Content-Disposition", `attachment; filename="${b.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    return res.send(b.buffer);
  } catch (e) {
    console.error("backup download error:", e);
    return failure(res, "Unable to create the backup.", 500);
  }
});

router.post("/backup/email", async (_req, res) => {
  const out = await emailBackup();
  return out.ok ? res.json({ success: true, message: out.message, data: out }) : failure(res, out.message, 400);
});

router.get("/reminders/preview", async (_req, res) => {
  try {
    return success(res, await previewReminders());
  } catch (e) {
    console.error("reminder preview error:", e);
    return failure(res, "Unable to check who owes the quarterly fee.", 500);
  }
});

router.post("/reminders/send", async (_req, res) => {
  const out = await sendReminders({ manual: true });
  return success(res, out);
});

/* Restore: adds records that are missing from a backup file. Never deletes or changes existing records. */
const rawFile = express.raw({ type: () => true, limit: "60mb" });

router.post("/restore/preview", rawFile, async (req, res) => {
  try {
    return success(res, await previewRestore(req.body as Buffer));
  } catch (e: any) {
    return failure(res, e?.message || "Unable to read the backup file.", 400);
  }
});

router.post("/restore/apply", rawFile, async (req, res) => {
  try {
    if (String(req.query.confirm || "") !== "RESTORE") return failure(res, "Confirmation missing.", 400);
    return success(res, await applyRestore(req.body as Buffer));
  } catch (e: any) {
    console.error("restore apply error:", e);
    return failure(res, "The restore failed and nothing was changed. " + String(e?.message || "").slice(0, 200), 500);
  }
});

export default router;
