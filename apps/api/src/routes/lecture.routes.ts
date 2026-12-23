import { Router } from "express";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";

import {
  listLectures,
  getLecture,
  createLecture,
  updateLecture,
  createMaterial,
  updateMaterial,
  getMaterialUrl
} from "../controllers/lecture.controller";

import { downloadMaterialFile } from "../controllers/teacher.controller";

import {
  requireAuth
} from "../middleware/auth";

import {
  requireRole
} from "../middleware/role";

const router = Router();

/*
|--------------------------------------------------------------------------
| Student / Teacher / Admin reading
|--------------------------------------------------------------------------
*/

router.use(requireAuth);

router.get(
  "/course/:courseId",
  listLectures
);

router.get(
  "/:id",
  getLecture
);

router.get(
  "/materials/:id/url",
  getMaterialUrl
);

router.get(
  "/materials/:id/file",
  downloadMaterialFile
);

/*
|--------------------------------------------------------------------------
| Lecture management
|--------------------------------------------------------------------------
*/

router.post(
  "/",
  requireRole("ADMIN", "TEACHER"),
  createLecture
);

router.patch(
  "/:id",
  requireRole("ADMIN", "TEACHER"),
  updateLecture
);

/* A teacher can delete a lecture (note) of a course assigned to them; the admin can delete any. */
router.delete(
  "/:id",
  requireRole("ADMIN", "TEACHER"),
  async (req: any, res) => {
    try {
      const lecture = await prisma.lecture.findUnique({
        where: { id: String(req.params.id) },
        select: { id: true, course: { select: { teacherId: true } } }
      });
      if (!lecture) return failure(res, "Lecture not found.", 404);
      if (req.user.role === "TEACHER" && lecture.course.teacherId !== req.user.id) {
        return failure(res, "This lecture belongs to another teacher's course.", 403);
      }
      await prisma.lecture.delete({ where: { id: lecture.id } });
      return success(res, { message: "Lecture deleted." });
    } catch (e) {
      console.error("delete lecture error:", e);
      return failure(res, "Unable to delete the lecture.", 500);
    }
  }
);

/*
|--------------------------------------------------------------------------
| Material management
|--------------------------------------------------------------------------
*/

router.post(
  "/materials",
  requireRole("ADMIN", "TEACHER"),
  createMaterial
);

router.patch(
  "/materials/:id",
  requireRole("ADMIN", "TEACHER"),
  updateMaterial
);

export default router;