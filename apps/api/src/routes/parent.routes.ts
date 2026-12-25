import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { hashPassword } from "../utils/password";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { feeForLevel, currentPeriod, periodInfo } from "../services/termfee.service";
import { initializeTermPayment, verifyTermPayment, initializeExamPayment, verifyExamPayment, initializeCertificatePayment, verifyCertificatePayment } from "../services/payment.service";

const router = Router();
router.use(requireAuth);

/* ---------- Parent: my children with a summary ---------- */
router.get("/children", requireRole("PARENT"), async (req: any, res) => {
  try {
    const links = await prisma.parentLink.findMany({
      where: { parentId: req.user.id },
      include: {
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            studentProfile: {
              select: {
                id: true,
                status: true,
                admissionFee: { select: { status: true, amount: true, reference: true } },
                termFees: { select: { amount: true, status: true } },
                enrollments: { select: { course: { select: { id: true, title: true } } } },
                payments: {
                  orderBy: { createdAt: "desc" },
                  select: { id: true, amount: true, status: true, provider: true, reference: true, createdAt: true, course: { select: { title: true } } }
                }
              }
            }
          }
        }
      }
    });

    const children = [];
    for (const l of links) {
      const s = l.student;
      const sp = s.studentProfile;
      const attempts = await prisma.testAttempt.findMany({
        where: { studentId: s.id, status: "SUBMITTED" },
        orderBy: { submittedAt: "desc" },
        select: {
          percentage: true,
          passed: true,
          submittedAt: true,
          test: { select: { title: true, course: { select: { id: true, title: true } } } }
        }
      });
      const byCourse = new Map<string, { title: string; pcts: number[] }>();
      attempts.forEach((a) => {
        const c = a.test.course;
        const k = c ? c.id : "none";
        const e = byCourse.get(k) || { title: c ? c.title : "General", pcts: [] };
        e.pcts.push(a.percentage !== null ? Number(a.percentage) : 0);
        byCourse.set(k, e);
      });
      const courses = Array.from(byCourse.values()).map((c) => ({
        title: c.title,
        tests: c.pcts.length,
        average: Math.round((c.pcts.reduce((t, n) => t + n, 0) / c.pcts.length) * 10) / 10
      }));
      const overall = attempts.length
        ? Math.round((attempts.reduce((t, a) => t + (a.percentage !== null ? Number(a.percentage) : 0), 0) / attempts.length) * 10) / 10
        : null;

      const courseIds = (sp?.enrollments || []).map((e) => e.course.id);
      const held = courseIds.length
        ? await prisma.liveClass.findMany({
            where: { courseId: { in: courseIds }, published: true, scheduledEnd: { lt: new Date() } },
            select: { id: true }
          })
        : [];
      const attended = held.length
        ? await prisma.liveAttendance.count({
            where: { userId: s.id, liveClassId: { in: held.map((h) => h.id) } }
          })
        : 0;

      const payments = (sp?.payments || []).map((p) => ({
        id: p.id,
        course: p.course.title,
        amount: Number(p.amount),
        status: p.status,
        provider: p.provider,
        reference: p.reference,
        date: p.createdAt
      }));

      children.push({
        userId: s.id,
        name: `${s.firstName} ${s.lastName}`.trim(),
        email: s.email.endsWith("@noemail.maknazul.local") ? "" : s.email,
        status: sp ? sp.status : "PENDING",
        admissionFee: sp?.admissionFee ? { status: sp.admissionFee.status, amount: Number(sp.admissionFee.amount), reference: sp.admissionFee.reference } : null,
        courses: courses,
        enrolled: (sp?.enrollments || []).map((e) => e.course.title),
        overallAverage: overall,
        recentResults: attempts.slice(0, 8).map((a) => ({
          test: a.test.title,
          course: a.test.course ? a.test.course.title : "General",
          percentage: a.percentage !== null ? Number(a.percentage) : 0,
          passed: !!a.passed,
          date: a.submittedAt
        })),
        attendance: { held: held.length, attended },
        payments,
        totalPaid:
          payments.filter((p) => p.status === "PAID").reduce((t, p) => t + p.amount, 0) +
          (sp?.termFees || []).filter((f) => f.status === "PAID").reduce((t, f) => t + Number(f.amount), 0) +
          (sp?.admissionFee?.status === "PAID" ? Number(sp.admissionFee.amount) : 0),
        totalPending:
          payments.filter((p) => p.status === "PENDING").reduce((t, p) => t + p.amount, 0) +
          (sp?.termFees || []).filter((f) => f.status === "PENDING").reduce((t, f) => t + Number(f.amount), 0) +
          (sp?.admissionFee?.status === "PENDING" ? Number(sp.admissionFee.amount) : 0)
      });
    }
    return success(res, { children });
  } catch (error) {
    console.error("parent children error:", error);
    return failure(res, "Unable to load your children's records.", 500);
  }
});

/* ---------- Parent: quarterly fee of each child, and paying it ---------- */
router.get("/fees", requireRole("PARENT"), async (req: any, res) => {
  try {
    const links = await prisma.parentLink.findMany({
      where: { parentId: req.user.id },
      select: {
        student: {
          select: {
            id: true,
            studentProfile: {
              select: { id: true, level: { select: { name: true } } }
            }
          }
        }
      }
    });
    const cur = currentPeriod();
    const out: any[] = [];
    const examSessions = await prisma.examSession.findMany({
      where: { active: true },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, session: true, term: true, fee: true, opensAt: true, closesAt: true }
    });
    for (const l of links) {
      const sp = l.student.studentProfile;
      if (!sp) continue;
      const regs = examSessions.length
        ? await prisma.examRegistration.findMany({
            where: { studentId: sp.id, examSessionId: { in: examSessions.map((s) => s.id) } },
            select: { examSessionId: true, status: true, reference: true, paidAt: true }
          })
        : [];
      const now0 = new Date();
      const exams = examSessions.map((s) => {
        const r = regs.find((x) => x.examSessionId === s.id);
        const open = !((s.opensAt && now0 < s.opensAt) || (s.closesAt && now0 > s.closesAt));
        return {
          sessionId: s.id,
          title: s.title,
          session: s.session,
          term: s.term,
          fee: Number(s.fee),
          open,
          status: r?.status === "PAID" ? "PAID" : "UNPAID",
          reference: r?.status === "PAID" ? r.reference : null,
          paidAt: r?.status === "PAID" ? r.paidAt : null
        };
      });
      const certRows = await prisma.certificate.findMany({
        where: { studentId: sp.id },
        orderBy: { issuedAt: "desc" },
        include: { course: { select: { title: true } } }
      });
      const certificates = certRows.map((c) => ({
        id: c.id,
        title: c.course?.title || "Academic Programme",
        number: c.certificateNumber,
        fee: Number(c.feeAmount || 5000),
        status: c.feeStatus === "PAID" ? "PAID" : "UNPAID",
        reference: c.feeStatus === "PAID" ? c.feeReference : null,
        paidAt: c.feePaidAt
      }));
      const amount = feeForLevel(sp.level?.name);
      const history = await prisma.termFee.findMany({
        where: { studentId: sp.id },
        orderBy: { createdAt: "desc" },
        take: 6
      });
      const now = history.find((h) => h.period === cur.period);
      out.push({
        userId: l.student.id,
        exams,
        certificates,
        level: sp.level?.name || null,
        period: cur.period,
        label: cur.label,
        amount,
        required: amount !== null,
        paid: amount === null ? true : now?.status === "PAID",
        history: history.map((h) => ({
          label: periodInfo(h.period).label,
          amount: Number(h.amount),
          status: h.status,
          provider: h.provider,
          reference: h.reference,
          paidAt: h.paidAt
        }))
      });
    }
    return success(res, { fees: out });
  } catch (error) {
    console.error("parent fees error:", error);
    return failure(res, "Unable to load the fees.", 500);
  }
});

router.post("/pay-term", requireRole("PARENT"), async (req: any, res) => {
  try {
    const childUserId = String(req.body?.childUserId || "");
    const link = await prisma.parentLink.findFirst({
      where: { parentId: req.user.id, studentUserId: childUserId },
      select: { id: true }
    });
    if (!link) return failure(res, "That child is not linked to your account.", 403);
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { email: true } });
    const out = await initializeTermPayment(childUserId, `${process.env.APP_URL || ""}/parent.html`, me?.email);
    return success(res, out);
  } catch (error: any) {
    return failure(res, error.message || "Unable to start the payment.", 400);
  }
});

router.post("/pay-exam", requireRole("PARENT"), async (req: any, res) => {
  try {
    const childUserId = String(req.body?.childUserId || "");
    const sessionId = String(req.body?.sessionId || "");
    const link = await prisma.parentLink.findFirst({
      where: { parentId: req.user.id, studentUserId: childUserId },
      select: { id: true }
    });
    if (!link) return failure(res, "That child is not linked to your account.", 403);
    const out = await initializeExamPayment(childUserId, sessionId, `${process.env.APP_URL || ""}/parent.html`);
    return success(res, out);
  } catch (error: any) {
    return failure(res, error.message || "Unable to start the payment.", 400);
  }
});

router.post("/pay-certificate", requireRole("PARENT"), async (req: any, res) => {
  try {
    const childUserId = String(req.body?.childUserId || "");
    const certificateId = String(req.body?.certificateId || "");
    const link = await prisma.parentLink.findFirst({
      where: { parentId: req.user.id, studentUserId: childUserId },
      select: { id: true }
    });
    if (!link) return failure(res, "That child is not linked to your account.", 403);
    const out = await initializeCertificatePayment(childUserId, certificateId, `${process.env.APP_URL || ""}/parent.html`);
    return success(res, out);
  } catch (error: any) {
    return failure(res, error.message || "Unable to start the payment.", 400);
  }
});

router.get("/verify/:reference", requireRole("PARENT"), async (req: any, res) => {
  try {
    const reference = String(req.params.reference);
    if (reference.startsWith("EXM-")) {
      const reg = await prisma.examRegistration.findFirst({
        where: { reference },
        select: { student: { select: { userId: true } } }
      });
      if (!reg) return failure(res, "Payment record not found.", 404);
      const okLink = await prisma.parentLink.findFirst({
        where: { parentId: req.user.id, studentUserId: reg.student.userId },
        select: { id: true }
      });
      if (!okLink) return failure(res, "That payment does not belong to your children.", 403);
      const r2 = await verifyExamPayment(reg.student.userId, reference);
      return success(res, { status: r2.status, paid: r2.status === "PAID", exam: true });
    }
    if (reference.startsWith("CRT-")) {
      const cert = await prisma.certificate.findFirst({
        where: { feeReference: reference },
        select: { student: { select: { userId: true } } }
      });
      if (!cert) return failure(res, "Payment record not found.", 404);
      const okLink = await prisma.parentLink.findFirst({
        where: { parentId: req.user.id, studentUserId: cert.student.userId },
        select: { id: true }
      });
      if (!okLink) return failure(res, "That payment does not belong to your children.", 403);
      const r3 = await verifyCertificatePayment(cert.student.userId, reference);
      return success(res, { status: r3.feeStatus, paid: r3.feeStatus === "PAID", certificate: true });
    }
    const fee = await prisma.termFee.findUnique({
      where: { reference },
      select: { student: { select: { userId: true } } }
    });
    if (!fee) return failure(res, "Payment record not found.", 404);
    const link = await prisma.parentLink.findFirst({
      where: { parentId: req.user.id, studentUserId: fee.student.userId },
      select: { id: true }
    });
    if (!link) return failure(res, "That payment does not belong to your children.", 403);
    const rec = await verifyTermPayment(fee.student.userId, reference);
    return success(res, { status: rec.status, paid: rec.status === "PAID" });
  } catch (error: any) {
    return failure(res, error.message || "Unable to verify the payment.", 400);
  }
});

/* ---------- Admin: create / link parent ---------- */
const createSchema = z.object({
  firstName: z.string().trim().min(1).max(60),
  lastName: z.string().trim().min(1).max(60),
  email: z.string().trim().email().max(150),
  phone: z.string().trim().max(30).optional().or(z.literal("")),
  password: z.string().min(8).max(100).optional().or(z.literal("")),
  studentEmail: z.string().trim().email().max(150)
});

router.post("/admin/create", requireRole("ADMIN"), async (req: any, res) => {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) return failure(res, "Fill in all fields. The password needs 8 or more characters.", 422);
  const d = parsed.data;
  try {
    const student = await prisma.user.findUnique({
      where: { email: d.studentEmail.toLowerCase() },
      select: { id: true, role: true, firstName: true, lastName: true }
    });
    if (!student || student.role !== "STUDENT") return failure(res, "No student was found with that email.", 404);

    const email = d.email.toLowerCase();
    let parent = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } });
    let created = false;
    if (parent && parent.role !== "PARENT") return failure(res, "That email already belongs to a non-parent account.", 409);
    if (!parent) {
      if (!d.password) return failure(res, "Set a password (8 or more characters) for the new parent account.", 422);
      parent = await prisma.user.create({
        data: {
          email,
          passwordHash: await hashPassword(d.password),
          firstName: d.firstName,
          lastName: d.lastName,
          phone: d.phone || null,
          role: "PARENT"
        },
        select: { id: true, role: true }
      });
      created = true;
    }
    await prisma.parentLink.upsert({
      where: { parentId_studentUserId: { parentId: parent.id, studentUserId: student.id } },
      update: {},
      create: { parentId: parent.id, studentUserId: student.id }
    });
    return success(res, {
      created,
      message: created
        ? `Parent account created and linked to ${student.firstName} ${student.lastName}.`
        : `Existing parent linked to ${student.firstName} ${student.lastName}.`
    });
  } catch (error) {
    console.error("parent create error:", error);
    return failure(res, "Unable to create the parent account.", 500);
  }
});

router.get("/admin/list", requireRole("ADMIN"), async (_req, res) => {
  try {
    const links = await prisma.parentLink.findMany({
      orderBy: { createdAt: "desc" },
      take: 300,
      include: {
        parent: { select: { firstName: true, lastName: true, email: true, phone: true } },
        student: { select: { firstName: true, lastName: true, email: true } }
      }
    });
    return success(res, {
      links: links.map((l) => ({
        id: l.id,
        parent: `${l.parent.firstName} ${l.parent.lastName}`.trim(),
        parentEmail: l.parent.email,
        phone: l.parent.phone,
        student: `${l.student.firstName} ${l.student.lastName}`.trim(),
        studentEmail: l.student.email
      }))
    });
  } catch (error) {
    console.error("parent list error:", error);
    return failure(res, "Unable to load parents.", 500);
  }
});

router.delete("/admin/:id", requireRole("ADMIN"), async (req, res) => {
  try {
    await prisma.parentLink.delete({ where: { id: String(req.params.id) } });
    return success(res, { message: "Link removed." });
  } catch {
    return failure(res, "Link not found.", 404);
  }
});

/* ---------- Parent: every payment made for each child, newest first ---------- */
router.get("/payment-history", requireRole("PARENT"), async (req: any, res) => {
  try {
    const links = await prisma.parentLink.findMany({
      where: { parentId: req.user.id },
      select: {
        student: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            studentProfile: {
              select: {
                id: true,
                admissionFee: { select: { amount: true, status: true, reference: true, paidAt: true, createdAt: true } },
                termFees: { select: { period: true, amount: true, status: true, reference: true, paidAt: true, createdAt: true } },
                examRegistrations: { select: { amount: true, status: true, reference: true, paidAt: true, createdAt: true, examSession: { select: { title: true, session: true } } } },
                certificates: { select: { feeAmount: true, feeStatus: true, feeReference: true, feePaidAt: true, createdAt: true, course: { select: { title: true } } } },
                payments: { select: { amount: true, status: true, reference: true, createdAt: true, course: { select: { title: true } } } }
              }
            }
          }
        }
      }
    });

    const children = links.map((l) => {
      const sp = l.student.studentProfile;
      const items: { type: string; title: string; amount: number; status: string; reference: string; date: Date }[] = [];
      if (sp) {
        if (sp.admissionFee) {
          const a = sp.admissionFee;
          items.push({ type: "Admission fee", title: "Admission", amount: Number(a.amount), status: a.status, reference: a.reference, date: a.paidAt || a.createdAt });
        }
        sp.termFees.forEach((f) => {
          items.push({ type: "Quarterly fee", title: f.period, amount: Number(f.amount), status: f.status, reference: f.reference, date: f.paidAt || f.createdAt });
        });
        sp.examRegistrations.forEach((x) => {
          if (Number(x.amount) <= 0) return;
          items.push({ type: "Exam fee", title: x.examSession.title + " (" + x.examSession.session + ")", amount: Number(x.amount), status: x.status, reference: x.reference, date: x.paidAt || x.createdAt });
        });
        sp.certificates.forEach((c) => {
          if (c.feeAmount === null || Number(c.feeAmount) <= 0) return;
          items.push({ type: "Certificate fee", title: c.course ? c.course.title : "Certificate", amount: Number(c.feeAmount), status: c.feeStatus, reference: c.feeReference || "", date: c.feePaidAt || c.createdAt });
        });
        sp.payments.forEach((p) => {
          items.push({ type: "Course payment", title: p.course.title, amount: Number(p.amount), status: p.status, reference: p.reference || "", date: p.createdAt });
        });
      }
      items.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
      return {
        userId: l.student.id,
        name: `${l.student.firstName} ${l.student.lastName}`.trim(),
        totalPaid: items.filter((i) => i.status === "PAID").reduce((t, i) => t + i.amount, 0),
        items
      };
    });
    return success(res, { children });
  } catch (error) {
    console.error("parent payment-history error:", error);
    return failure(res, "Unable to load the payment history.", 500);
  }
});

export default router;
