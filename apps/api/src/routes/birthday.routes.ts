import { Router } from "express";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { findCelebrants, isBirthdayToday, lagosToday, WISH_TEXT } from "../services/birthday.service";

const router = Router();
router.use(requireAuth);

const isStaff = (role: string) => role === "ADMIN" || role === "TEACHER";

router.get("/me", async (req: any, res) => {
  try {
    const me = await prisma.user.findUnique({
      where: { id: req.user.id },
      select: { firstName: true, lastName: true, dateOfBirth: true, studentProfile: { select: { dateOfBirth: true } } }
    });
    if (!me) return failure(res, "User not found.", 404);
    const dob = me.studentProfile?.dateOfBirth || me.dateOfBirth;

    let celebrants: { id: string; name: string; role: string; wished: boolean }[] = [];
    if (isStaff(req.user.role)) {
      const list = (await findCelebrants()).filter((c) => c.id !== req.user.id);
      if (list.length) {
        const t = lagosToday();
        const dayStart = new Date(`${t.key}T00:00:00.000Z`);
        dayStart.setTime(dayStart.getTime() - 3600000);
        const sent = await prisma.notification.findMany({
          where: {
            userId: { in: list.map((c) => c.id) },
            title: `Birthday wish from ${me.firstName} ${me.lastName}`.trim(),
            createdAt: { gte: dayStart }
          },
          select: { userId: true }
        });
        const done = new Set(sent.map((s) => s.userId));
        celebrants = list.map((c) => ({
          id: c.id,
          name: `${c.firstName} ${c.lastName}`.trim(),
          role: c.role === "STUDENT" ? "Student" : c.role === "TEACHER" ? "Teacher" : c.role === "ADMIN" ? "Admin" : "Parent",
          wished: done.has(c.id)
        }));
      }
    }
    const wish = await prisma.notification.findFirst({
      where: {
        userId: req.user.id,
        type: "SYSTEM",
        createdAt: { gte: new Date(Date.now() - 36 * 3600000) },
        OR: [
          { title: { startsWith: "Congratulations" } },
          { title: { startsWith: "Welcome back" } },
          { title: { startsWith: "Happy vacation" } },
          { title: { startsWith: "Examinations begin today" } }
        ]
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, title: true, message: true }
    });
    return success(res, {
      firstName: me.firstName,
      wish,
      isBirthday: isBirthdayToday(dob),
      needsDob: !dob,
      today: lagosToday().key,
      celebrants
    });
  } catch (e) {
    console.error("birthday me error:", e);
    return failure(res, "Unable to check birthdays.", 500);
  }
});

router.put("/dob", async (req: any, res) => {
  try {
    const v = String(req.body?.dateOfBirth || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return failure(res, "Enter a valid date of birth.", 400);
    const d = new Date(`${v}T00:00:00.000Z`);
    if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v || d.getUTCFullYear() < 1920 || d.getTime() > Date.now()) {
      return failure(res, "Enter a valid date of birth.", 400);
    }
    await prisma.user.update({ where: { id: req.user.id }, data: { dateOfBirth: d } });
    if (req.user.role === "STUDENT") {
      await prisma.studentProfile.updateMany({ where: { userId: req.user.id, dateOfBirth: null }, data: { dateOfBirth: d } });
    }
    return success(res, { saved: true });
  } catch (e) {
    console.error("birthday dob error:", e);
    return failure(res, "Unable to save your date of birth.", 500);
  }
});

router.post("/wish", async (req: any, res) => {
  try {
    if (!isStaff(req.user.role)) return failure(res, "Access denied.", 403);
    const userId = String(req.body?.userId || "");
    if (!userId || userId === req.user.id) return failure(res, "Choose someone to wish.", 400);
    const celebrant = (await findCelebrants()).find((c) => c.id === userId);
    if (!celebrant) return failure(res, "It is not this person's birthday today.", 400);
    const me = await prisma.user.findUnique({ where: { id: req.user.id }, select: { firstName: true, lastName: true } });
    const title = `Birthday wish from ${me?.firstName || ""} ${me?.lastName || ""}`.trim();
    const t = lagosToday();
    const dayStart = new Date(`${t.key}T00:00:00.000Z`);
    dayStart.setTime(dayStart.getTime() - 3600000);
    const exists = await prisma.notification.findFirst({ where: { userId, title, createdAt: { gte: dayStart } }, select: { id: true } });
    if (!exists) {
      await prisma.notification.create({ data: { userId, type: "SYSTEM", title, message: WISH_TEXT } });
    }
    return success(res, { sent: true });
  } catch (e) {
    console.error("birthday wish error:", e);
    return failure(res, "Unable to send the wish.", 500);
  }
});

export default router;
