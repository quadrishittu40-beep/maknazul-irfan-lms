import crypto from "crypto";
import { prisma } from "../config/prisma";
import { hashPassword } from "../utils/password";
import { sendMail } from "./mail.service";

const portal = () => (process.env.APP_URL || "https://maknazul-irfan-lms.onrender.com").replace(/\/$/, "");

/* For an applicant who has no e-mail of their own: make sure the parent/guardian has a parent account
   (created from the guardian e-mail if new) and link the child to it. Never throws. */
export async function linkParentForChild(o: {
  childUserId: string;
  childName: string;
  guardianEmail: string;
  guardianName: string;
  guardianPhone?: string | null;
}): Promise<void> {
  try {
    const email = o.guardianEmail.toLowerCase();
    let parent = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true, firstName: true } });
    let created = false;
    if (parent && parent.role !== "PARENT") {
      // The e-mail already belongs to another kind of account (for example an older student account). Keep it as contact only.
      await sendMail(
        email,
        "Application received - MAKNAZUL IRFAN ACADEMY",
        `Assalamu alaikum,\n\nWe received the application for ${o.childName}. Admission letters and notices for this child will be sent to this email address.\n\nMAKNAZUL IRFAN ACADEMY`
      );
      return;
    }
    if (!parent) {
      const parts = o.guardianName.trim().split(/\s+/);
      const firstName = parts[0] || "Parent";
      const lastName = parts.slice(1).join(" ") || "Guardian";
      parent = await prisma.user.create({
        data: {
          email,
          passwordHash: await hashPassword(crypto.randomBytes(24).toString("hex")),
          firstName,
          lastName,
          phone: o.guardianPhone || null,
          role: "PARENT"
        },
        select: { id: true, role: true, firstName: true }
      });
      created = true;
    }
    await prisma.parentLink.upsert({
      where: { parentId_studentUserId: { parentId: parent.id, studentUserId: o.childUserId } },
      update: {},
      create: { parentId: parent.id, studentUserId: o.childUserId }
    });
    await sendMail(
      email,
      "Application received - MAKNAZUL IRFAN ACADEMY",
      `Assalamu alaikum ${parent.firstName},\n\nWe received the application for ${o.childName}. Admission letters, the student ID number and other notices for this child will be sent to this email address.\n\n` +
        (created
          ? `A parent account has been created for you so you can follow your child's progress, results and payments. To choose your password, open ${portal()}/forgot-password.html and enter this email address. Then log in at ${portal()}/login.html with this email and your password.\n\n`
          : `This child has been added to your existing parent account. Log in at ${portal()}/login.html to see all your children.\n\n`) +
        `MAKNAZUL IRFAN ACADEMY`
    );
  } catch (e) {
    console.error("linkParentForChild failed:", e);
  }
}
