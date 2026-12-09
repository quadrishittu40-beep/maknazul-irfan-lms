import { Router } from "express";
import crypto from "crypto";
import rateLimit from "express-rate-limit";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth, createSession } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { hashPassword, verifyPassword } from "../utils/password";
import { sendMail, mailConfigured } from "../services/mail.service";
import { env } from "../config/env";

const router = Router();

/** Short, readable code: role letters + 5 digits, e.g. ADM-48217 (admin) or TCH-30915 (teacher). */
function makeCode(role: string): string {
  const prefix = role === "ADMIN" ? "ADM" : role === "BURSAR" ? "BUR" : "TCH";
  return `${prefix}-${String(crypto.randomInt(0, 100000)).padStart(5, "0")}`;
}

function normalise(code: string): string {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/* Lock one account for 15 minutes after 5 wrong codes (stops guessing a short code). */
const fails = new Map<string, { n: number; until: number }>();
function locked(email: string): boolean {
  const f = fails.get(email);
  return !!f && f.until > Date.now() && f.n >= 5;
}
function recordFail(email: string) {
  const f = fails.get(email);
  if (!f || f.until < Date.now()) fails.set(email, { n: 1, until: Date.now() + 15 * 60 * 1000 });
  else f.n += 1;
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please wait 15 minutes and try again." }
});

/* Staff / admin sign-in: email + access code */
router.post("/login", loginLimiter, async (req, res, next) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    let code = normalise(req.body?.code);
    if (!email || !code) return failure(res, "Enter your email and access code.", 422);
    if (locked(email)) return failure(res, "Too many wrong codes. Please wait 15 minutes and try again.", 429);

    const user = await prisma.user.findUnique({ where: { email } });
    if (user && /^\d{5}$/.test(code)) code = (user.role === "ADMIN" ? "ADM" : user.role === "BURSAR" ? "BUR" : "TCH") + code;
    const ok =
      user &&
      user.isActive &&
      (user.role === "ADMIN" || user.role === "TEACHER" || (user.role as string) === "BURSAR") &&
      (user as any).accessCodeHash &&
      (await verifyPassword((user as any).accessCodeHash, code).catch(() => false));

    if (!user || !ok) {
      recordFail(email);
      return failure(res, "Invalid email or access code.", 401);
    }
    fails.delete(email);

    createSession(res, user.id);
    return success(res, {
      user: { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role }
    });
  } catch (e) {
    next(e);
  }
});

/* Admin: generate (or replace) a staff member's access code. Shown once, and emailed when email is set up. */
router.post("/generate", requireAuth, requireRole("ADMIN"), async (req, res, next) => {
  try {
    const userId = String(req.body?.userId || "");
    const email = String(req.body?.email || "").trim().toLowerCase();
    const user = userId
      ? await prisma.user.findUnique({ where: { id: userId } })
      : email
      ? await prisma.user.findUnique({ where: { email } })
      : null;

    if (!user) return failure(res, "Staff member not found.", 404);
    if (user.role !== "ADMIN" && user.role !== "TEACHER" && (user.role as string) !== "BURSAR") {
      return failure(res, "Access codes are only for teachers, bursars and admins.", 400);
    }

    const code = makeCode(user.role);
    const hash = await hashPassword(normalise(code));
    await prisma.user.update({ where: { id: user.id }, data: { accessCodeHash: hash } as any });

    let emailed = false;
    if (mailConfigured()) {
      const link = (env.APP_URL || "").replace(/\/$/, "");
      emailed = true;
      void sendMail(
        user.email,
        "Your Staff Access Code - MAKNAZUL IRFAN ACADEMY",
        `Assalamu alaikum ${user.firstName},\n\nYour staff access code is: ${code}\n\nLog in at ${link}/staff-login.html with your email (${user.email}) and this code. Keep it private.\n\nMAKNAZUL IRFAN ACADEMY`
      ).catch((e) => console.error("access code email failed:", e));
    }

    return success(res, {
      message: "Access code created. Copy it now - it will not be shown again.",
      code,
      emailed,
      email: user.email
    });
  } catch (e) {
    next(e);
  }
});

export default router;
