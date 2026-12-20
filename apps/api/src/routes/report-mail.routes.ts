/* Admin e-mails each student's report card (PDF) to the parent / guardian. */
import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { sendMail, mailConfigured, NOEMAIL_DOMAIN } from "../services/mail.service";
import { reportCardBuffer } from "../controllers/pdf.controller";

const router = Router();
router.use(requireAuth);
router.use(requireRole("ADMIN"));

function realEmail(e?: string | null): string | null {
  const s = String(e || "").trim().toLowerCase();
  if (!s || !s.includes("@") || s.endsWith("@" + NOEMAIL_DOMAIN)) return null;
  return s;
}

async function recipientsFor(studentUserId: string, guardianEmail?: string | null): Promise<string[]> {
  const links = await prisma.parentLink.findMany({ where: { studentUserId }, select: { parent: { select: { email: true } } } });
  const set = new Set<string>();
  links.forEach((l) => { const e = realEmail(l.parent?.email); if (e) set.add(e); });
  const g = realEmail(guardianEmail);
  if (g) set.add(g);
  return Array.from(set);
}

/* Students with the parent e-mail addresses we have for them */
router.get("/students", async (req: any, res) => {
  try {
    const levelId = String(req.query.levelId || "");
    const [levels, students] = await Promise.all([
      prisma.level.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
      prisma.studentProfile.findMany({
        where: { status: { in: ["APPROVED", "ENROLLED"] as any }, ...(levelId ? { levelId } : {}) },
        select: {
          guardianEmail: true, matricNumber: true,
          user: { select: { id: true, firstName: true, lastName: true } },
          level: { select: { name: true } }, class: { select: { name: true } }
        },
        take: 1000
      })
    ]);
    const out: any[] = [];
    for (const s of students) {
      const emails = await recipientsFor(s.user.id, s.guardianEmail);
      out.push({
        userId: s.user.id,
        name: `${s.user.firstName} ${s.user.lastName}`.trim(),
        matric: s.matricNumber || "",
        level: s.level?.name || "",
        className: s.class?.name || "",
        emails
      });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return success(res, { levels, students: out, mailReady: mailConfigured() });
  } catch (e) {
    console.error("report-mail students error:", e);
    return failure(res, "Unable to load the students.", 500);
  }
});

const sendSchema = z.object({ userIds: z.array(z.string()).min(1).max(15) });

router.post("/send", async (req: any, res) => {
  try {
    if (!mailConfigured()) return failure(res, "E-mail is not set up on the server.", 400);
    const { userIds } = sendSchema.parse(req.body);
    const results: { userId: string; name: string; status: "SENT" | "NO_EMAIL" | "FAILED"; to?: number }[] = [];
    for (const id of userIds) {
      const sp = await prisma.studentProfile.findUnique({
        where: { userId: id },
        select: { guardianEmail: true, user: { select: { firstName: true, lastName: true } } }
      });
      if (!sp) { results.push({ userId: id, name: "Unknown", status: "FAILED" }); continue; }
      const name = `${sp.user.firstName} ${sp.user.lastName}`.trim();
      const emails = await recipientsFor(id, sp.guardianEmail);
      if (!emails.length) { results.push({ userId: id, name, status: "NO_EMAIL" }); continue; }
      const pdf = await reportCardBuffer(id, req.user);
      if (!pdf) { results.push({ userId: id, name, status: "FAILED" }); continue; }
      const safe = name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "student";
      let ok = 0;
      for (const to of emails) {
        const sent = await sendMail(
          to,
          `Report card - ${name} - MAKNAZUL IRFAN`,
          `Assalamu alaikum,\n\nPlease find attached the report card of ${name} from MAKNAZUL IRFAN Online Islamic & Arabic Institute.\n\nFor any question, please reply to this message or contact the school.\n\nJazakumullahu khayran.\nMAKNAZUL IRFAN Online Islamic & Arabic Institute`,
          [{ filename: `report-card-${safe}.pdf`, content: pdf }]
        );
        if (sent) ok++;
      }
      results.push({ userId: id, name, status: ok ? "SENT" : "FAILED", to: ok });
    }
    return success(res, { results });
  } catch (e: any) {
    if (e?.issues) return failure(res, "Choose between 1 and 15 students at a time.", 400);
    console.error("report-mail send error:", e);
    return failure(res, "Unable to send the report cards.", 500);
  }
});

export default router;
