import { Router } from "express";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";

const router = Router();
router.use(requireAuth, requireRole("ADMIN"));

/* What would be lost if this course were deleted */
router.get("/:id/impact", async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const course = await prisma.course.findUnique({ where: { id }, select: { id: true, title: true } });
    if (!course) return failure(res, "Course not found.", 404);
    const [enrollments, payments, lectures, tests, requests] = await Promise.all([
      prisma.courseEnrollment.count({ where: { courseId: id } }),
      prisma.payment.count({ where: { courseId: id } }),
      prisma.lecture.count({ where: { courseId: id } }),
      prisma.test.count({ where: { courseId: id } }),
      prisma.courseRequest.count({ where: { courseId: id } })
    ]);
    return success(res, { title: course.title, enrollments, payments, lectures, tests, requests });
  } catch (e) {
    next(e);
  }
});

/* Delete a course (admin only). Courses with payment records are protected: archive them instead. */
router.delete("/:id", async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const force = String(req.query.force || "") === "1";
    const course = await prisma.course.findUnique({ where: { id }, select: { id: true, title: true } });
    if (!course) return failure(res, "Course not found.", 404);

    const payments = await prisma.payment.count({ where: { courseId: id } });
    if (payments > 0) {
      return res.status(409).json({
        success: false,
        code: "HAS_PAYMENTS",
        message: `"${course.title}" has ${payments} payment record(s) and cannot be deleted, so the finance history stays correct. Set its status to Archived instead.`
      });
    }

    const enrollments = await prisma.courseEnrollment.count({ where: { courseId: id } });
    if (enrollments > 0 && !force) {
      return res.status(409).json({
        success: false,
        code: "NEEDS_CONFIRM",
        enrollments,
        message: `${enrollments} student(s) are enrolled in "${course.title}".`
      });
    }

    try {
      await prisma.course.delete({ where: { id } });
    } catch (err) {
      console.error("course delete failed:", err);
      return failure(
        res,
        "This course is linked to exam or test records and could not be deleted. Set its status to Archived instead.",
        409
      );
    }
    return success(res, { message: `"${course.title}" was deleted.` });
  } catch (e) {
    next(e);
  }
});

export default router;
