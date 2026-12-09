import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";

/* Students and teachers can edit their own personal details here.
   They can never change: e-mail, ID number, role, status, level, class, guardian details. */
const router = Router();
router.use(requireAuth, requireRole("STUDENT", "TEACHER"));

const dateStr = z
  .string()
  .trim()
  .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Enter a valid date of birth.");

const schema = z.object({
  firstName: z.string().trim().min(1, "First name is required.").max(100),
  lastName: z.string().trim().min(1, "Last name is required.").max(100),
  phone: z.string().trim().max(30, "Phone number is too long.").optional(),
  dateOfBirth: dateStr.optional(),
  gender: z.enum(["MALE", "FEMALE", ""]).optional(),
  bio: z.string().trim().max(1000, "About me is too long (1000 characters at most).").optional(),
  specialization: z.string().trim().max(150).optional(),
  qualification: z.string().trim().max(150).optional()
});

async function load(userId: string) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      role: true,
      dateOfBirth: true,
      studentProfile: {
        select: { dateOfBirth: true, gender: true, matricNumber: true, level: { select: { name: true } }, class: { select: { name: true } } }
      },
      teacherProfile: { select: { bio: true, specialization: true, qualification: true } }
    }
  });
  if (!u) return null;
  const dob = u.studentProfile?.dateOfBirth || u.dateOfBirth;
  return {
    role: u.role,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phone: u.phone || "",
    dateOfBirth: dob ? dob.toISOString().slice(0, 10) : "",
    gender: u.studentProfile?.gender || "",
    matricNumber: u.studentProfile?.matricNumber || "",
    level: u.studentProfile?.level?.name || "",
    class: u.studentProfile?.class?.name || "",
    bio: u.teacherProfile?.bio || "",
    specialization: u.teacherProfile?.specialization || "",
    qualification: u.teacherProfile?.qualification || ""
  };
}

router.get("/me", async (req: any, res) => {
  try {
    const data = await load(req.user.id);
    if (!data) return failure(res, "Account not found.", 404);
    return success(res, data);
  } catch (e) {
    console.error("profile get error:", e);
    return failure(res, "Unable to load your profile.", 500);
  }
});

router.patch("/me", async (req: any, res) => {
  const p = schema.safeParse(req.body);
  if (!p.success) return failure(res, p.error.issues[0]?.message || "Check the details you entered.", 400);
  const d = p.data;
  try {
    let dob: Date | null | undefined;
    if (d.dateOfBirth !== undefined) {
      if (d.dateOfBirth === "") dob = null;
      else {
        dob = new Date(`${d.dateOfBirth}T00:00:00.000Z`);
        if (isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== d.dateOfBirth || dob.getUTCFullYear() < 1920 || dob.getTime() > Date.now()) {
          return failure(res, "Enter a valid date of birth.", 400);
        }
      }
    }

    await prisma.user.update({
      where: { id: req.user.id },
      data: {
        firstName: d.firstName,
        lastName: d.lastName,
        ...(d.phone !== undefined ? { phone: d.phone || null } : {}),
        ...(dob !== undefined ? { dateOfBirth: dob } : {})
      }
    });

    if (req.user.role === "STUDENT") {
      await prisma.studentProfile.updateMany({
        where: { userId: req.user.id },
        data: {
          ...(dob !== undefined ? { dateOfBirth: dob } : {}),
          ...(d.gender !== undefined ? { gender: d.gender || null } : {})
        }
      });
    } else {
      const fields = {
        ...(d.bio !== undefined ? { bio: d.bio || null } : {}),
        ...(d.specialization !== undefined ? { specialization: d.specialization || null } : {}),
        ...(d.qualification !== undefined ? { qualification: d.qualification || null } : {})
      };
      await prisma.teacherProfile.upsert({
        where: { userId: req.user.id },
        update: fields,
        create: { userId: req.user.id, ...fields }
      });
    }

    return success(res, await load(req.user.id));
  } catch (e) {
    console.error("profile update error:", e);
    return failure(res, "Unable to save your changes.", 500);
  }
});

export default router;
