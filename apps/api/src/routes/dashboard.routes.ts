import { Router } from "express";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { feeForLevel, currentPeriod } from "../services/termfee.service";
import { lagosMonthStart, lagosDayStart, incomeBetween } from "../services/finance.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("ADMIN"));

router.get("/summary", async (_req, res) => {
  try {
    const now = new Date();
    const thisMonth = lagosMonthStart(0);
    const lastMonth = lagosMonthStart(-1);
    const nextMonth = lagosMonthStart(1);
    const today = lagosDayStart();
    const tomorrow = new Date(today.getTime() + 86400000);
    const week = new Date(now.getTime() - 7 * 86400000);

    const [inc, incLast, incToday] = await Promise.all([
      incomeBetween(thisMonth, nextMonth),
      incomeBetween(lastMonth, thisMonth),
      incomeBetween(today, tomorrow)
    ]);

    /* who owes: quarterly fee of this quarter, and fees of exams still open */
    const cur = currentPeriod();
    const students = await prisma.studentProfile.findMany({
      where: { status: { in: ["APPROVED", "ENROLLED"] }, user: { isActive: true } },
      select: {
        id: true,
        matricNumber: true,
        user: { select: { firstName: true, lastName: true } },
        level: { select: { name: true } },
        termFees: { where: { period: cur.period }, select: { status: true } }
      }
    });
    const sessions = await prisma.examSession.findMany({
      where: { active: true, fee: { gt: 0 }, OR: [{ closesAt: null }, { closesAt: { gte: now } }] },
      select: { id: true, fee: true }
    });
    const paidExam = sessions.length
      ? await prisma.examRegistration.findMany({ where: { examSessionId: { in: sessions.map((s) => s.id) }, status: "PAID" }, select: { examSessionId: true, studentId: true } })
      : [];
    const paidSet = new Set(paidExam.map((r) => `${r.examSessionId}|${r.studentId}`));
    const owing: { name: string; matric: string; level: string; quarter: number; exam: number; total: number }[] = [];
    for (const s of students) {
      const fee = feeForLevel(s.level?.name);
      const quarter = fee !== null && s.termFees[0]?.status !== "PAID" ? (fee as number) : 0;
      const exam = sessions.filter((x) => !paidSet.has(`${x.id}|${s.id}`)).reduce((t, x) => t + Number(x.fee), 0);
      if (quarter + exam > 0) {
        owing.push({ name: `${s.user.firstName} ${s.user.lastName}`.trim(), matric: s.matricNumber || "", level: s.level?.name || "", quarter, exam, total: quarter + exam });
      }
    }
    owing.sort((a, b) => b.total - a.total);

    /* students */
    const [pending, suspended, newMonth, newWeek, recentNew] = await Promise.all([
      prisma.studentProfile.count({ where: { status: "PENDING" } }),
      prisma.studentProfile.count({ where: { status: "SUSPENDED" } }),
      prisma.studentProfile.count({ where: { createdAt: { gte: thisMonth } } }),
      prisma.studentProfile.count({ where: { createdAt: { gte: week } } }),
      prisma.studentProfile.findMany({
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { status: true, createdAt: true, user: { select: { firstName: true, lastName: true } }, level: { select: { name: true } } }
      })
    ]);

    /* students who did something in the last 7 days */
    const [att, subs, live, quran] = await Promise.all([
      prisma.testAttempt.findMany({ where: { createdAt: { gte: week } }, select: { studentId: true }, distinct: ["studentId"] }).catch(() => [] as { studentId: string }[]),
      prisma.assignmentSubmission.findMany({ where: { submittedAt: { gte: week } }, select: { studentUserId: true }, distinct: ["studentUserId"] }),
      prisma.liveAttendance.findMany({ where: { joinedAt: { gte: week } }, select: { userId: true }, distinct: ["userId"] }),
      prisma.quranLog.findMany({ where: { createdAt: { gte: week } }, select: { studentUserId: true }, distinct: ["studentUserId"] })
    ]);
    const active = new Set<string>();
    att.forEach((x) => active.add(x.studentId));
    subs.forEach((x) => active.add(x.studentUserId));
    live.forEach((x) => active.add(x.userId));
    quran.forEach((x) => active.add(x.studentUserId));

    /* real logins: students who actually signed in (or were seen) recently */
    const [loggedIn7, inactiveRows] = await Promise.all([
      prisma.studentProfile.count({ where: { status: { in: ["APPROVED", "ENROLLED"] }, user: { isActive: true, lastSeenAt: { gte: week } } } }),
      prisma.studentProfile.findMany({
        where: {
          status: { in: ["APPROVED", "ENROLLED"] },
          user: { isActive: true, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: new Date(now.getTime() - 14 * 86400000) } }] }
        },
        select: { matricNumber: true, level: { select: { name: true } }, user: { select: { firstName: true, lastName: true, lastSeenAt: true } } },
        take: 400
      })
    ]);
    const inactive = inactiveRows
      .map((s) => ({
        name: `${s.user.firstName} ${s.user.lastName}`.trim(),
        matric: s.matricNumber || "",
        level: s.level?.name || "",
        lastSeen: s.user.lastSeenAt
      }))
      .sort((a, b) => (a.lastSeen ? a.lastSeen.getTime() : 0) - (b.lastSeen ? b.lastSeen.getTime() : 0));

    return success(res, {
      period: cur.label,
      income: {
        month: inc.total,
        lastMonth: incLast.total,
        today: incToday.total,
        parts: inc.parts
      },
      owing: {
        count: owing.length,
        total: owing.reduce((t, o) => t + o.total, 0),
        list: owing.slice(0, 15)
      },
      students: {
        enrolled: students.length,
        pending,
        suspended,
        newThisMonth: newMonth,
        newThisWeek: newWeek,
        activeLast7Days: active.size,
        loggedInLast7Days: loggedIn7,
        inactiveCount: inactive.length,
        neverLoggedIn: inactive.filter((x) => !x.lastSeen).length,
        inactive: inactive.slice(0, 25),
        recent: recentNew.map((s) => ({ name: `${s.user.firstName} ${s.user.lastName}`.trim(), status: s.status, level: s.level?.name || "", date: s.createdAt }))
      }
    });
  } catch (e) {
    console.error("dashboard summary error:", e);
    return failure(res, "Unable to load the dashboard.", 500);
  }
});

export default router;
