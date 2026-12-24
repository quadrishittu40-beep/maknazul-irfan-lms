import { Response } from "express";
import path from "path";
import fs from "fs";

import { prisma } from "../config/prisma";
import { AuthenticatedRequest } from "../middleware/auth";
import { failure } from "../utils/http";
import { shapeArabic } from "../utils/arabic";
import { code128Widths } from "../utils/barcode";
import crypto from "crypto";
import { env } from "../config/env";
import { ensureMatricNumber } from "../services/matric.service";
import { feeForLevel, currentPeriod, periodInfo } from "../services/termfee.service";
import { loadDomains, RATING_LABELS } from "../services/domain.service";

const GREEN = "#064e3b";
const GOLD = "#b8932a";
const CREAM = "#fbf6e6";
const ACADEMY_EMAIL = "quadrishittu40@gmail.com";
const ACADEMY_PHONE = "0808 492 9862";
const GREY = "#555555";

const FONT_DIR = path.resolve(__dirname, "../../fonts");
const SIGNATURE_PATH = path.resolve(__dirname, "../../web/assets/signature.png");
const LETTER_DIR = path.resolve(__dirname, "../../web/assets/letter");
const SIGNATURE2_PATH = path.resolve(__dirname, "../../web/assets/signature2.png");
const BURSAR_SIGNATURE_PATH = path.resolve(__dirname, "../../web/assets/bursar-signature.png");

/* The Principal's signature image (web/assets/signature2.png) */
function principalSign(doc: any, x: number, y: number, w: number, h: number) {
  try {
    if (fs.existsSync(SIGNATURE2_PATH)) doc.image(SIGNATURE2_PATH, x, y, { fit: [w, h], align: "center", valign: "bottom" });
  } catch { /* optional */ }
}
const LOGO_PATH = path.resolve(__dirname, "../../web/assets/logo.png");

function fmtDate(d: Date | null | undefined) {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "long",
    year: "numeric"
  });
}

/* Public address of the site, used in verification links. */
function baseUrl(req: AuthenticatedRequest): string {
  const configured = String(env.APP_URL || "").replace(/\/+$/, "");
  if (configured && !/localhost|127\.0\.0\.1/.test(configured)) return configured;
  return `${req.protocol}://${req.get("host")}`;
}

/* Draws a QR code (scannable with any phone camera) straight into the PDF. */
function drawQr(doc: any, text: string, x: number, y: number, size: number) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const QRCode = require("qrcode");
    const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
    const n = qr.modules.size;
    const cell = size / n;
    doc.save();
    doc.rect(x - 4, y - 4, size + 8, size + 8).fill("#ffffff");
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.modules.get(r, c)) {
          doc.rect(x + c * cell, y + r * cell, cell + 0.15, cell + 0.15).fill("#000000");
        }
      }
    }
    doc.restore();
    doc.font("Body").fontSize(7).fillColor(GREY)
      .text("Scan to verify", x - 10, y + size + 6, { width: size + 20, align: "center" });
  } catch (error) {
    console.error("QR code error:", error);
  }
}

/* Red round "official seal" with curved lettering, drawn as vector shapes. */
function drawStamp(doc: any, cx: number, cy: number, r: number) {
  const RED = "#c1121f";
  const k = r / 70; // every measurement scales with the radius so the text never overlaps
  doc.save();
  doc.translate(cx, cy);
  doc.rotate(-12);
  doc.opacity(0.95);

  doc.lineWidth(3.4 * k).strokeColor(RED).circle(0, 0, r).stroke();
  doc.lineWidth(1.2 * k).strokeColor(RED).circle(0, 0, r - 6 * k).stroke();
  doc.lineWidth(1.2 * k).strokeColor(RED).circle(0, 0, r - 31 * k).stroke();

  const fs = 8.8 * k;
  const rt = r - 18.5 * k;
  doc.font("Body-Bold").fontSize(fs).fillColor(RED).lineWidth(0.45 * k).strokeColor(RED);

  function arc(text: string, top: boolean) {
    const chars = Array.from(text);
    const widths = chars.map((c) => doc.widthOfString(c) + 0.7 * k);
    const total = widths.reduce((a, b) => a + b, 0);
    const span = (total / rt) * (180 / Math.PI);
    let angle = top ? -span / 2 : span / 2;
    chars.forEach((ch, i) => {
      const step = (widths[i] / rt) * (180 / Math.PI);
      const mid = top ? angle + step / 2 : angle - step / 2;
      doc.save();
      doc.rotate(mid);
      const y = top ? -rt - fs * 0.5 : rt - fs * 0.62;
      doc.text(ch, -widths[i] / 2, y, { lineBreak: false, fill: true, stroke: true });
      doc.restore();
      angle = top ? angle + step : angle - step;
    });
  }

  arc("MAKNAZUL 'IRFAN ACADEMY", true);
  arc("ISLAMIC & ARABIC INSTITUTE", false);

  doc.font("Body-Bold").fontSize(16 * k).fillColor(RED).lineWidth(0.4 * k).strokeColor(RED)
    .text("\u2605", -9 * k, -r + 38 * k, { lineBreak: false, fill: true, stroke: true });
  doc.font("Body-Bold").fontSize(11.5 * k).fillColor(RED)
    .text("OFFICIAL", -r + 20 * k, -6 * k, { width: 2 * (r - 20 * k), align: "center", lineBreak: false, fill: true, stroke: true });
  doc.font("Body-Bold").fontSize(11.5 * k).fillColor(RED)
    .text("SEAL", -r + 20 * k, 8 * k, { width: 2 * (r - 20 * k), align: "center", lineBreak: false, fill: true, stroke: true });

  doc.restore();
}

/* Code 128 barcode drawn as vector bars, with the text underneath. */
function drawBarcode(doc: any, text: string, x: number, y: number, width: number, height: number) {
  const widths = code128Widths(text);
  const total = widths.reduce((a, b) => a + b, 0);
  const unit = width / total;
  let cx = x;
  widths.forEach((wd, i) => {
    if (i % 2 === 0) doc.rect(cx, y, wd * unit, height).fill("#000000");
    cx += wd * unit;
  });
  doc.font("Body").fontSize(8).fillColor("#333333")
    .text(text, x, y + height + 3, { width, align: "center", lineBreak: false });
}

/* Green quarter-circle ornament for a certificate corner. */
function cornerOrnament(doc: any, x: number, y: number, sx: number, sy: number, R: number) {
  doc.save();
  doc.translate(x, y);
  doc.scale(sx, sy);
  doc.path(`M 0 0 L ${R} 0 A ${R} ${R} 0 0 1 0 ${R} Z`).fill(GREEN);
  doc.lineWidth(0.9).strokeColor("#d9bd5c");
  [0.8, 0.6, 0.4].forEach((f) => {
    doc.path(`M ${R * f} 0 A ${R * f} ${R * f} 0 0 1 0 ${R * f}`).stroke();
  });
  doc.path(`M ${R * 0.2} ${R * 0.08} L ${R * 0.32} ${R * 0.2} L ${R * 0.2} ${R * 0.32} L ${R * 0.08} ${R * 0.2} Z`).fill("#d9bd5c");
  doc.restore();
}

function diamond(doc: any, cx: number, cy: number, r: number, color: string) {
  doc.save();
  doc.path(`M ${cx} ${cy - r} L ${cx + r} ${cy} L ${cx} ${cy + r} L ${cx - r} ${cy} Z`).fill(color);
  doc.restore();
}

function photoBuffer(avatar: string | null | undefined): Buffer | null {
  const m = avatar && /^data:image\/(?:jpeg|png);base64,(.+)$/.exec(avatar);
  return m ? Buffer.from(m[1], "base64") : null;
}

function safeName(s: string) {
  return s.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "file";
}

function startPdf(
  res: Response,
  filename: string,
  options: any = {}
) {
  // Loaded lazily so a missing package can never stop the server starting.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const PDFDocument = require("pdfkit");
  const doc = new PDFDocument({ size: "A4", margin: 50, ...options });
  // DejaVu Sans covers Latin and Arabic
  doc.registerFont("Body", path.join(FONT_DIR, "DejaVuSans.ttf"));
  doc.registerFont("Body-Bold", path.join(FONT_DIR, "DejaVuSans-Bold.ttf"));
  doc.registerFont("Serif", path.join(FONT_DIR, "DejaVuSerif.ttf"));
  doc.registerFont("Serif-Bold", path.join(FONT_DIR, "DejaVuSerif-Bold.ttf"));

  // Arabic text is shaped and put into visual order before drawing
  const originalText = doc.text.bind(doc);
  doc.text = (t: any, ...args: any[]) =>
    originalText(typeof t === "string" ? shapeArabic(t) : t, ...args);

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${safeName(filename)}.pdf"`
  );
  doc.pipe(res);
  return doc;
}

function letterhead(doc: any, subtitle: string) {
  const w = doc.page.width;
  try {
    if (fs.existsSync(LOGO_PATH)) {
      doc.image(LOGO_PATH, 50, 40, { fit: [56, 56] });
    }
  } catch {
    /* logo is optional */
  }
  doc
    .fillColor(GREEN)
    .font("Body-Bold")
    .fontSize(18)
    .text("MAKNAZUL IRFAN ACADEMY", 118, 46, { width: w - 168 });
  doc
    .font("Body")
    .fontSize(10)
    .fillColor(GREY)
    .text("Online Islamic & Arabic Institute", 118, 68, { width: w - 168 });
  doc
    .font("Body-Bold")
    .fontSize(12)
    .fillColor(GOLD)
    .text(subtitle, 118, 82, { width: w - 168 });
  doc
    .moveTo(50, 108)
    .lineTo(w - 50, 108)
    .lineWidth(2)
    .strokeColor(GREEN)
    .stroke();
  doc.y = 124;
  doc.x = 50;
}

function row(doc: any, label: string, value: string) {
  const y = doc.y;
  doc.font("Body-Bold").fontSize(10).fillColor(GREEN).text(label, 50, y, { width: 150 });
  doc.font("Body").fontSize(11).fillColor("#111111").text(value || "-", 205, y, { width: 340 });
  doc.moveDown(0.6);
}

/* The target is ?userId=, or ?studentId= (student profile id), or the viewer. */
async function resolveTargetUserId(req: AuthenticatedRequest): Promise<string> {
  const userId = String(req.query.userId || "");
  if (userId) return userId;
  const studentId = String(req.query.studentId || "");
  if (studentId) {
    const sp = await prisma.studentProfile.findUnique({
      where: { id: studentId },
      select: { userId: true }
    });
    return sp ? sp.userId : "";
  }
  return req.user!.id;
}

/* Can this viewer see this student (by user id)? */
async function canViewStudent(
  req: AuthenticatedRequest,
  studentUserId: string
): Promise<boolean> {
  const me = req.user!;
  if (!studentUserId) return false;
  if (me.id === studentUserId) return true;
  if (me.role === "ADMIN") return true;
  if (me.role === "TEACHER") {
    const link = await prisma.courseEnrollment.findFirst({
      where: {
        course: { teacherId: me.id },
        student: { userId: studentUserId }
      },
      select: { id: true }
    });
    return !!link;
  }
  if (me.role === "PARENT") {
    const link = await prisma.parentLink.findFirst({
      where: { parentId: me.id, studentUserId },
      select: { id: true }
    });
    return !!link;
  }
  return false;
}

/* =========================================================
   CERTIFICATE
========================================================= */

export async function certificatePdf(req: AuthenticatedRequest, res: Response) {
  try {
    const cert = await prisma.certificate.findUnique({
      where: { id: String(req.params.id) },
      include: {
        course: { select: { id: true, title: true, teacherId: true } },
        student: {
          select: {
            userId: true,
            user: { select: { firstName: true, lastName: true } }
          }
        }
      }
    });
    if (!cert) return failure(res, "Certificate not found.", 404);

    const me = req.user!;
    const allowed =
      me.role === "ADMIN" ||
      cert.student.userId === me.id ||
      (me.role === "TEACHER" && cert.course?.teacherId === me.id) ||
      (me.role === "PARENT" && (await canViewReceipt(req, cert.student.userId)));
    if (!allowed) return failure(res, "Access denied.", 403);
    if (cert.feeStatus !== "PAID" && me.role !== "ADMIN") {
      return failure(res, "The certificate fee of N" + Number(cert.feeAmount || 5000).toLocaleString("en-NG") + " must be paid before the certificate can be downloaded.", 402);
    }

    const name = `${cert.student.user.firstName} ${cert.student.user.lastName}`;
    const doc = startPdf(res, `Certificate_${name}_${cert.certificateNumber}`, {
      layout: "landscape",
      margin: 40
    });
    const w = doc.page.width;
    const h = doc.page.height;

    const verifyUrl = `${baseUrl(req)}/verify.html?no=${encodeURIComponent(cert.certificateNumber)}`;
    const issued = fmtDate(cert.completionDate || cert.issuedAt);

    // parchment background, ornate frame and corner ornaments
    doc.rect(0, 0, w, h).fill(CREAM);
    doc.lineWidth(6).strokeColor(GREEN).rect(20, 20, w - 40, h - 40).stroke();
    doc.lineWidth(1.2).strokeColor(GOLD).rect(31, 31, w - 62, h - 62).stroke();
    doc.lineWidth(0.6).strokeColor(GREEN).rect(37, 37, w - 74, h - 74).stroke();
    cornerOrnament(doc, 23, 23, 1, 1, 78);
    cornerOrnament(doc, w - 23, 23, -1, 1, 78);
    cornerOrnament(doc, 23, h - 23, 1, -1, 78);
    cornerOrnament(doc, w - 23, h - 23, -1, -1, 78);
    diamond(doc, w / 2, 23, 8, GOLD);
    diamond(doc, w / 2, h - 23, 8, GOLD);
    diamond(doc, 23, h / 2, 8, GOLD);
    diamond(doc, w - 23, h / 2, 8, GOLD);

    try {
      if (fs.existsSync(LOGO_PATH)) {
        doc.image(LOGO_PATH, w / 2 - 36, 44, { fit: [72, 72] });
      }
    } catch {
      /* optional */
    }

    doc.fillColor(GREEN).font("Serif-Bold").fontSize(24)
      .text("MAKNAZUL IRFAN ACADEMY", 0, 122, { align: "center", width: w });
    doc.fillColor(GREEN).font("Serif").fontSize(14)
      .text("for Arabic and Islamic Studies", 0, 150, { align: "center", width: w });

    doc.moveTo(w / 2 - 130, 174).lineTo(w / 2 + 130, 174).lineWidth(1).strokeColor(GOLD).stroke();

    doc.fillColor(GOLD).font("Serif-Bold").fontSize(28)
      .text("CERTIFICATE OF COMPLETION", 0, 184, { align: "center", width: w });

    doc.fillColor(GREY).font("Serif").fontSize(14)
      .text("Awarded to:", 0, 224, { align: "center", width: w });

    doc.fillColor("#111111").font("Serif-Bold").fontSize(26)
      .text(name, 70, 244, { align: "center", width: w - 140 });
    const nameBottom = doc.y;
    doc.moveTo(w / 2 - 200, nameBottom + 2).lineTo(w / 2 + 200, nameBottom + 2)
      .lineWidth(0.9).strokeColor(GOLD).stroke();

    doc.fillColor("#333333").font("Body").fontSize(10.5)
      .text(
        "having duly fulfilled all the academic requirements, attended the prescribed lectures and " +
        "satisfactorily completed the assessments of the course",
        100, nameBottom + 10, { align: "center", width: w - 200, lineGap: 2 }
      );

    doc.fillColor(GREEN).font("Serif-Bold").fontSize(19)
      .text((cert.course?.title || "Course").toUpperCase(), 70, doc.y + 5, { align: "center", width: w - 140 });

    const result: string[] = [];
    if (cert.grade) result.push(`Grade ${cert.grade}`);
    if (cert.score !== null && cert.score !== undefined) result.push(`${cert.score}%`);

    doc.fillColor("#333333").font("Body").fontSize(10.5)
      .text(
        "This certificate recognizes dedication, diligence, and academic excellence within the Academy's " +
        "comprehensive Arabic and Islamic studies curriculum" +
        (result.length ? `, achieved with a final result of ${result.join(" - ")}` : "") +
        `, and is issued under the seal of the Academy on ${issued}.`,
        100, doc.y + 6, { align: "center", width: w - 200, lineGap: 2 }
      );

    // date and signatures
    const lineY = h - 124;
    doc.fillColor("#222222").font("Body-Bold").fontSize(10)
      .text(`DATE: ${issued}`, 255, lineY + 20, { width: 200, align: "center", lineBreak: false });
    try {
      if (fs.existsSync(SIGNATURE_PATH)) {
        doc.image(SIGNATURE_PATH, 112, lineY - 46, { fit: [100, 44], align: "center", valign: "bottom" });
      }
      if (true) {
        principalSign(doc, 307, lineY - 46, 100, 44);
      }
    } catch {
      /* signature is optional */
    }
    doc.lineWidth(0.8).strokeColor(GREEN);
    doc.moveTo(80, lineY).lineTo(245, lineY).stroke();
    doc.moveTo(275, lineY).lineTo(440, lineY).stroke();
    doc.fillColor(GREY).font("Body-Bold").fontSize(9.5)
      .text("DIRECTOR", 80, lineY + 4, { width: 165, align: "center" });
    doc.text("PRINCIPAL", 275, lineY + 4, { width: 165, align: "center" });

    // barcode with the certificate number
    drawBarcode(doc, cert.certificateNumber, 80, h - 92, 200, 22);

    // official red seal
    drawStamp(doc, 545, h - 126, 70);

    // QR code with the certificate details
    const qrText = [
      "MAKNAZUL 'IRFAN ACADEMY",
      "CERTIFICATE OF COMPLETION",
      `No: ${cert.certificateNumber}`,
      `Name: ${name}`,
      `Course: ${cert.course?.title || "-"}`,
      cert.grade ? `Grade: ${cert.grade}` : "",
      cert.score !== null && cert.score !== undefined ? `Score: ${cert.score}%` : "",
      `Issued: ${issued}`,
      `Verify: ${verifyUrl}`
    ].filter(Boolean).join("\n");
    drawQr(doc, qrText, w - 150, h - 172, 84);

    doc.fillColor(GREY).font("Body").fontSize(7)
      .text(`Verify at: ${verifyUrl}`, 300, h - 62, { align: "right", width: w - 350 });

    doc.end();
  } catch (error) {
    console.error("certificatePdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the certificate PDF.", 500);
  }
}

/* =========================================================
   PROFILE
========================================================= */

export async function profilePdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const targetId = await resolveTargetUserId(req);

    if (!(await canViewStudent(req, targetId))) {
      return failure(res, "Access denied.", 403);
    }

    const user = await prisma.user.findUnique({
      where: { id: targetId },
      include: {
        studentProfile: {
          include: {
            level: { select: { name: true } },
            class: { select: { name: true } },
            enrollments: { include: { course: { select: { title: true } } } }
          }
        },
        teacherProfile: true,
        coursesTaught: { select: { title: true } }
      }
    });
    if (!user) return failure(res, "User not found.", 404);

    const fullName = `${user.firstName} ${user.lastName}`;
    const doc = startPdf(res, `Profile_${fullName}`);
    letterhead(doc, "Profile");

    const photo = photoBuffer(user.avatar);
    if (photo) {
      try {
        doc.image(photo, doc.page.width - 140, 122, { fit: [90, 90], align: "center", valign: "center" });
        doc.rect(doc.page.width - 140, 122, 90, 90).lineWidth(1).strokeColor(GREEN).stroke();
      } catch (e) {
        console.error("photo error:", e);
      }
    }

    doc.font("Body-Bold").fontSize(20).fillColor("#111111").text(fullName, 50, doc.y, { width: 390 });
    doc.moveDown(0.8);
    if (photo && doc.y < 222) doc.y = 222;

    row(doc, "Role", user.role);
    row(doc, "Email", user.email);
    row(doc, "Phone", user.phone || "-");
    row(doc, "Account status", user.isActive ? "Active" : "Disabled");
    row(doc, "Registered", fmtDate(user.createdAt));

    const sp: any = user.studentProfile;
    if (sp) {
      doc.moveDown(0.5);
      doc.font("Body-Bold").fontSize(13).fillColor(GREEN).text("Student information", 50);
      doc.moveDown(0.5);
      row(doc, "Status", String(sp.status));
      row(doc, "Level", sp.level?.name || "-");
      row(doc, "Class", sp.class?.name || "-");
      row(doc, "Gender", sp.gender || "-");
      row(doc, "Date of birth", fmtDate(sp.dateOfBirth));
      row(doc, "Guardian", sp.guardianName || "-");
      row(doc, "Guardian phone", sp.guardianPhone || "-");
      row(
        doc,
        "Courses",
        sp.enrollments.length
          ? sp.enrollments.map((e: any) => e.course.title).join(", ")
          : "None yet"
      );
    }

    const tp: any = user.teacherProfile;
    if (tp || user.role === "TEACHER") {
      doc.moveDown(0.5);
      doc.font("Body-Bold").fontSize(13).fillColor(GREEN).text("Teacher information", 50);
      doc.moveDown(0.5);
      row(doc, "Specialization", tp?.specialization || "-");
      row(doc, "Qualification", tp?.qualification || "-");
      row(doc, "About", tp?.bio || "-");
      row(
        doc,
        "Courses taught",
        user.coursesTaught.length
          ? user.coursesTaught.map((c) => c.title).join(", ")
          : "None assigned"
      );
    }

    doc.moveDown(1);
    if (doc.y > doc.page.height - 190) doc.addPage();
    const qy = doc.page.height - 150;
    drawQr(
      doc,
      [
        "MAKNAZUL IRFAN ACADEMY",
        "PROFILE",
        `Name: ${fullName}`,
        `Role: ${user.role}`,
        `Email: ${user.email}`,
        user.studentProfile ? `Status: ${user.studentProfile.status}` : "",
        user.studentProfile ? `Courses: ${user.studentProfile.enrollments.length}` : "",
        `Generated: ${fmtDate(new Date())}`
      ].filter(Boolean).join("\n"),
      doc.page.width - 140,
      qy,
      84
    );
    doc.font("Body").fontSize(9).fillColor(GREY)
      .text(`Generated on ${fmtDate(new Date())}`, 50, qy + 70, { width: 300 });

    doc.end();
  } catch (error) {
    console.error("profilePdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the profile PDF.", 500);
  }
}

/* =========================================================
   RESULTS
========================================================= */

export async function resultsPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const targetId = await resolveTargetUserId(req);

    if (!(await canViewStudent(req, targetId))) {
      return failure(res, "Access denied.", 403);
    }

    const user = await prisma.user.findUnique({
      where: { id: targetId },
      select: { firstName: true, lastName: true, email: true }
    });
    if (!user) return failure(res, "Student not found.", 404);

    const attempts = await prisma.testAttempt.findMany({
      where: {
        studentId: targetId,
        status: "SUBMITTED",
        ...(me.role === "TEACHER" && me.id !== targetId
          ? { test: { course: { teacherId: me.id } } }
          : {})
      },
      orderBy: { submittedAt: "desc" },
      include: {
        test: {
          select: { title: true, passMark: true, course: { select: { title: true } } }
        }
      }
    });

    const fullName = `${user.firstName} ${user.lastName}`;
    const doc = startPdf(res, `Results_${fullName}`);
    letterhead(doc, "Examination Results");

    doc.font("Body-Bold").fontSize(16).fillColor("#111111").text(fullName, 50);
    doc.font("Body").fontSize(10).fillColor(GREY).text(user.email, 50);
    doc.moveDown(1);

    const cols = [
      { t: "Test", x: 50, w: 140 },
      { t: "Course", x: 195, w: 115 },
      { t: "Date", x: 315, w: 75 },
      { t: "Score", x: 392, w: 45 },
      { t: "Grade", x: 440, w: 45 },
      { t: "Result", x: 488, w: 62 }
    ];

    function header() {
      const y = doc.y;
      doc.rect(50, y - 3, 500, 18).fill(GREEN);
      doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
      cols.forEach((c) => {
        doc.text(c.t, c.x + 2, y, { width: c.w });
      });
      doc.y = y + 22;
    }

    if (!attempts.length) {
      doc.font("Body").fontSize(12).fillColor(GREY).text("No submitted tests yet.", 50);
    } else {
      header();
      let passed = 0;
      let totalPct = 0;
      attempts.forEach((a, i) => {
        if (doc.y > doc.page.height - 90) {
          doc.addPage();
          doc.y = 50;
          header();
        }
        const y = doc.y;
        if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
        const pct = a.percentage !== null ? Number(a.percentage) : null;
        if (pct !== null) totalPct += pct;
        if (a.passed) passed++;
        doc.fillColor("#111111").font("Body").fontSize(9);
        doc.text(a.test.title, cols[0].x + 2, y, { width: cols[0].w - 4, height: 12, ellipsis: true });
        doc.text(a.test.course?.title || "-", cols[1].x + 2, y, { width: cols[1].w - 4, height: 12, ellipsis: true });
        doc.text(a.submittedAt ? new Date(a.submittedAt).toLocaleDateString("en-GB") : "-", cols[2].x + 2, y, { width: cols[2].w });
        doc.text(pct !== null ? `${pct.toFixed(0)}%` : "-", cols[3].x + 2, y, { width: cols[3].w });
        doc.text(a.grade || "-", cols[4].x + 2, y, { width: cols[4].w });
        doc.fillColor(a.passed ? "#176b3a" : "#a12626")
          .text(a.passed ? "Pass" : "Fail", cols[5].x + 2, y, { width: cols[5].w });
        doc.y = y + 20;
      });

      doc.moveDown(1);
      doc.x = 50;
      doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text(
        `Tests taken: ${attempts.length}    Passed: ${passed}    Average: ${(totalPct / attempts.length).toFixed(1)}%`,
        50
      );
    }

    doc.moveDown(1);
    if (doc.y > doc.page.height - 190) doc.addPage();
    const qy = doc.page.height - 150;
    const avg = attempts.length
      ? (attempts.reduce((t, a) => t + (a.percentage !== null ? Number(a.percentage) : 0), 0) / attempts.length).toFixed(1)
      : "0";
    drawQr(
      doc,
      [
        "MAKNAZUL IRFAN ACADEMY",
        "EXAMINATION RESULTS",
        `Name: ${fullName}`,
        `Email: ${user.email}`,
        `Tests taken: ${attempts.length}`,
        `Passed: ${attempts.filter((a) => a.passed).length}`,
        `Average: ${avg}%`,
        attempts[0]
          ? `Latest: ${attempts[0].test.title} - ${attempts[0].percentage !== null ? Number(attempts[0].percentage).toFixed(0) + "%" : "-"}`
          : "",
        `Generated: ${fmtDate(new Date())}`
      ].filter(Boolean).join("\n"),
      doc.page.width - 140,
      qy,
      84
    );
    doc.font("Body").fontSize(9).fillColor(GREY)
      .text(`Generated on ${fmtDate(new Date())}`, 50, qy + 70, { width: 300 });
    doc.end();
  } catch (error) {
    console.error("resultsPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the results PDF.", 500);
  }
}

/* =========================================================
   PAYMENT RECEIPT
========================================================= */

type ReceiptData = {
  reference: string;
  name: string;
  email: string;
  purpose: string;
  method: string;
  amount: number;
  currency: string;
  paidAt: Date;
  studentId?: string;
};

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function wordsBelowThousand(n: number): string {
  const out: string[] = [];
  if (n >= 100) {
    out.push(ONES[Math.floor(n / 100)] + " Hundred");
    n %= 100;
    if (n) out.push("and");
  }
  if (n >= 20) {
    out.push(TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : ""));
  } else if (n > 0) {
    out.push(ONES[n]);
  }
  return out.join(" ");
}

function nairaInWords(amount: number): string {
  const naira = Math.floor(Math.abs(amount));
  const kobo = Math.round((Math.abs(amount) - naira) * 100);
  const scales: Array<[number, string]> = [[1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]];
  let rest = naira;
  const parts: string[] = [];
  for (const [v, name] of scales) {
    if (rest >= v) {
      parts.push(wordsBelowThousand(Math.floor(rest / v)) + " " + name);
      rest %= v;
    }
  }
  if (rest) parts.push((parts.length && rest < 100 ? "and " : "") + wordsBelowThousand(rest));
  const nairaText = (parts.join(" ").trim() || "Zero") + " Naira";
  return kobo ? `${nairaText} and ${wordsBelowThousand(kobo)} Kobo Only` : `${nairaText} Only`;
}

async function renderReceipt(res: Response, d: ReceiptData) {
  try {
    let studentId = d.studentId || "";
    if (!studentId && d.email) {
      const u = await prisma.user
        .findUnique({ where: { email: d.email.toLowerCase() }, select: { studentProfile: { select: { matricNumber: true } } } })
        .catch(() => null);
      studentId = (u as any)?.studentProfile?.matricNumber || "";
    }
    if (!studentId) studentId = "Not yet issued";

    const when = new Date(d.paidAt);
    const dateStr = when.toLocaleDateString("en-GB", { timeZone: "Africa/Lagos", day: "2-digit", month: "long", year: "numeric" });
    const timeStr = when.toLocaleTimeString("en-GB", { timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hour12: false });
    const whole = Math.abs(d.amount - Math.round(d.amount)) < 0.005;
    const sym = d.currency === "NGN" ? "₦" : d.currency + " ";
    const money = sym + d.amount.toLocaleString("en-NG", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
    const method = String(d.method || "").replace(/_/g, " ");

    const doc = startPdf(res, `Receipt_${d.reference}`);
    const X = 50;
    const W = 495;
    const DARK = "#17372e";
    const GOLD = "#b8862b";

    function copy(oy: number, label: string) {
      doc.lineWidth(1.5).strokeColor(DARK).rect(X, oy, W, 352).stroke();
      try {
        if (fs.existsSync(LOGO_PATH)) doc.image(LOGO_PATH, X + 12, oy + 12, { fit: [46, 46] });
      } catch { /* optional */ }
      doc.font("Serif-Bold").fontSize(16).fillColor(DARK).text("Maknazul 'Irfan Academy", X + 66, oy + 14, { width: 290, lineBreak: false });
      doc.font("Serif-Bold").fontSize(7).fillColor(DARK)
        .text("Online Islamic & Arabic Institution — Knowledge · Faith · Excellence", X + 66, oy + 36, { width: 330, lineBreak: false });
      doc.font("Serif-Bold").fontSize(7).fillColor(DARK)
        .text("0808 492 9862 · maknazulirfanacademy@gmail.com", X + 66, oy + 46, { width: 330, lineBreak: false });

      doc.rect(X + W - 112, oy + 12, 100, 17).fill(GOLD);
      doc.font("Serif-Bold").fontSize(7).fillColor("#ffffff")
        .text(label, X + W - 112, oy + 17, { width: 100, align: "center", characterSpacing: 0.8, lineBreak: false });

      doc.lineWidth(0.8).strokeColor(DARK).moveTo(X + 12, oy + 66).lineTo(X + W - 12, oy + 66).stroke();
      doc.rect(X + 12, oy + 70, W - 24, 20).fill(DARK);
      doc.font("Serif-Bold").fontSize(10).fillColor("#ffffff")
        .text("OFFICIAL PAYMENT RECEIPT", X + 12, oy + 76, { width: W - 24, align: "center", characterSpacing: 1.6, lineBreak: false });

      const rows: Array<[string, string]> = [
        ["Received From", d.name],
        ["Student ID", studentId],
        ["Description", d.purpose],
        ["Payment Method", method],
        ["Transaction Reference", d.reference],
        ["Date & Time", `${dateStr}, ${timeStr}`]
      ];
      let y = oy + 102;
      rows.forEach(([k, v]) => {
        doc.font("Serif-Bold").fontSize(9).fillColor(GREY).text(k, X + 12, y, { width: 125, lineBreak: false });
        doc.font("Serif-Bold").fontSize(9.5).fillColor("#111111").text(v, X + 140, y, { width: W - 160, height: 12, ellipsis: true, lineBreak: false });
        y += 17;
      });

      const by = oy + 210;
      doc.lineWidth(2).strokeColor(DARK).rect(X + 12, by, W - 24, 36).stroke();
      doc.font("Serif-Bold").fontSize(10).fillColor(DARK).text("Total Amount Paid", X + 24, by + 13, { lineBreak: false });
      doc.font("Serif-Bold").fontSize(20).fillColor(DARK).text(money, X + 150, by + 8, { width: W - 186, align: "right", lineBreak: false });
      doc.font("Serif-Bold").fontSize(9).fillColor("#111111")
        .text(`Amount in words: ${nairaInWords(d.amount)}`, X + 12, by + 44, { width: W - 24, lineBreak: false });

      const ay = oy + 280;
      doc.font("Serif-Bold").fontSize(7.5).fillColor("#111111").text("Payment\nAcknowledged:", X + 12, ay, { width: 80 });
      drawBarcode(doc, d.reference, X + 100, ay - 2, 345, 26);
      try {
        if (fs.existsSync(BURSAR_SIGNATURE_PATH)) doc.image(BURSAR_SIGNATURE_PATH, X + 12, ay + 14, { fit: [100, 32] });
        else doc.fillColor("#1d2f9a").font("Times-BoldItalic").fontSize(17).text("olaAllah", X + 12, ay + 26, { width: 90, lineBreak: false });
      } catch { /* optional */ }
      doc.font("Serif-Bold").fontSize(7).fillColor(DARK).text("BURSAR", X + 12, ay + 47, { characterSpacing: 1.4, lineBreak: false });
      doc.lineWidth(0.5).strokeColor("#bbbbbb").moveTo(X + 12, ay + 58).lineTo(X + W - 12, ay + 58).stroke();
      doc.font("Serif").fontSize(7).fillColor("#111111")
        .text("System-generated receipt, valid without a signature. Thank you for your payment.", X + 12, ay + 62, { width: W - 24, lineBreak: false });
    }

    copy(40, "INSTITUTION COPY");
    doc.lineWidth(0.8).strokeColor("#888888").dash(3, { space: 3 }).moveTo(X, 416).lineTo(X + W, 416).stroke().undash();
    doc.rect(X + W / 2 - 38, 410, 76, 12).fill("#ffffff");
    doc.font("Body").fontSize(7).fillColor("#555555").text("✂ cut here", X + W / 2 - 38, 413, { width: 76, align: "center", lineBreak: false });
    copy(430, "STUDENT COPY");
    doc.end();
  } catch (error) {
    console.error("renderReceipt error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

/* Who may open a payment receipt: admin, bursar, the student, or a parent linked to that student. */
async function canViewReceipt(req: AuthenticatedRequest, ownerUserId: string): Promise<boolean> {
  const me = req.user!;
  if (["ADMIN", "BURSAR"].includes(me.role)) return true;
  if (me.id === ownerUserId) return true;
  if (me.role === "PARENT") return canViewStudent(req, ownerUserId);
  return false;
}

function shownEmail(e: string): string {
  return e.toLowerCase().endsWith("@noemail.maknazul.local") ? "" : e;
}

export async function receiptPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const payment = await prisma.payment.findUnique({
      where: { id: req.params.id },
      include: {
        course: { select: { title: true } },
        student: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } }
      }
    });
    if (!payment) return failure(res, "Payment not found.", 404);
    if (!(await canViewReceipt(req, payment.student.user.id))) {
      return failure(res, "Access denied.", 403);
    }
    if (payment.status !== "PAID") {
      return failure(res, "A receipt is only available for paid payments.", 400);
    }
    const u = payment.student.user;
    renderReceipt(res, {
      reference: payment.reference,
      name: `${u.firstName} ${u.lastName}`.trim(),
      email: shownEmail(u.email),
      purpose: payment.course?.title || "-",
      method: String(payment.provider).replace("_", " "),
      amount: Number(payment.amount),
      currency: payment.currency,
      paidAt: payment.updatedAt
    });
  } catch (error) {
    console.error("receiptPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

export async function admissionReceiptPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const fee = await prisma.admissionFee.findUnique({
      where: { id: req.params.id },
      include: { student: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } } }
    });
    if (!fee) return failure(res, "Payment not found.", 404);
    if (!(await canViewReceipt(req, fee.student.user.id))) return failure(res, "Access denied.", 403);
    if (fee.status !== "PAID") return failure(res, "A receipt is only available for paid fees.", 400);
    const u = fee.student.user;
    renderReceipt(res, {
      reference: fee.reference,
      name: `${u.firstName} ${u.lastName}`.trim(),
      email: shownEmail(u.email),
      purpose: "Admission Fee",
      method: String(fee.provider).replace("_", " "),
      amount: Number(fee.amount),
      currency: fee.currency,
      paidAt: fee.paidAt || fee.updatedAt
    });
  } catch (error) {
    console.error("admissionReceiptPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

/* Receipt looked up by payment reference: used to offer an instant download after any payment */
export async function receiptByReferencePdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const reference = String(req.params.reference);
    const userSel = { select: { id: true, firstName: true, lastName: true, email: true } };

    const term = await prisma.termFee.findUnique({ where: { reference }, select: { id: true } });
    if (term) { req.params.id = term.id; return termFeeReceiptPdf(req, res); }

    const adm = await prisma.admissionFee.findUnique({ where: { reference }, select: { id: true } });
    if (adm) { req.params.id = adm.id; return admissionReceiptPdf(req, res); }

    const pay = await prisma.payment.findUnique({ where: { reference }, select: { id: true } });
    if (pay) { req.params.id = pay.id; return receiptPdf(req, res); }

    const exam = await prisma.examRegistration.findUnique({
      where: { reference },
      include: {
        examSession: { select: { title: true } },
        student: { include: { user: userSel } }
      }
    });
    if (exam) {
      if (!me || !(await canViewReceipt(req, exam.student.user.id))) return failure(res, "Access denied.", 403);
      if (exam.status !== "PAID") return failure(res, "A receipt is only available for paid fees.", 400);
      const u = exam.student.user;
      return renderReceipt(res, {
        reference: exam.reference,
        name: `${u.firstName} ${u.lastName}`.trim(),
        email: shownEmail(u.email),
        purpose: `Exam Registration - ${exam.examSession.title}`,
        method: String(exam.provider).replace("_", " "),
        amount: Number(exam.amount),
        currency: "NGN",
        paidAt: exam.paidAt || exam.createdAt
      });
    }
    const crt = await prisma.certificate.findFirst({
      where: { feeReference: reference },
      include: {
        course: { select: { title: true } },
        student: { include: { user: userSel } }
      }
    });
    if (crt) {
      if (!me || !(await canViewReceipt(req, crt.student.user.id))) return failure(res, "Access denied.", 403);
      if (crt.feeStatus !== "PAID") return failure(res, "A receipt is only available for paid fees.", 400);
      const u = crt.student.user;
      return renderReceipt(res, {
        reference: crt.feeReference || reference,
        name: `${u.firstName} ${u.lastName}`.trim(),
        email: shownEmail(u.email),
        purpose: `Certificate Fee - ${crt.course?.title || "Academic Programme"}`,
        method: String(crt.feeProvider || "").replace("_", " "),
        amount: Number(crt.feeAmount || 0),
        currency: "NGN",
        paidAt: crt.feePaidAt || crt.createdAt
      });
    }
    return failure(res, "Payment not found.", 404);
  } catch (error) {
    console.error("receiptByReferencePdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

export async function termFeeReceiptPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const fee = await prisma.termFee.findUnique({
      where: { id: String(req.params.id) },
      include: { student: { include: { user: { select: { id: true, firstName: true, lastName: true, email: true } } } } }
    });
    if (!fee) return failure(res, "Payment not found.", 404);
    if (!(await canViewReceipt(req, fee.student.user.id))) return failure(res, "Access denied.", 403);
    if (fee.status !== "PAID") return failure(res, "A receipt is only available for paid fees.", 400);
    const u = fee.student.user;
    const m = /^(\d{4})-Q([1-4])$/.exec(fee.period);
    const label = m ? `Quarterly Fee - Quarter ${m[2]}, ${m[1]}` : "Quarterly Fee";
    renderReceipt(res, {
      reference: fee.reference,
      name: `${u.firstName} ${u.lastName}`.trim(),
      email: shownEmail(u.email),
      purpose: label,
      method: String(fee.provider).replace("_", " "),
      amount: Number(fee.amount),
      currency: "NGN",
      paidAt: fee.paidAt || fee.updatedAt
    });
  } catch (error) {
    console.error("termFeeReceiptPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

/* =========================================================
   REPORT CARD
========================================================= */

function gradeFor(pct: number): string {
  if (pct >= 70) return "A";
  if (pct >= 60) return "B";
  if (pct >= 50) return "C";
  if (pct >= 40) return "D";
  if (pct >= 30) return "E";
  return "F";
}

function remarkFor(pct: number, hasData: boolean): string {
  if (!hasData) return "No examination has been taken yet. Please take the available tests to receive a report.";
  if (pct >= 70) return "Excellent performance. Keep up the dedication and continue striving for excellence.";
  if (pct >= 60) return "Very good performance. A little more effort will lead to excellent results.";
  if (pct >= 50) return "Good effort. Regular revision and attending lectures will improve the results.";
  if (pct >= 40) return "Fair performance. More study time and class participation are needed.";
  return "Performance is below the expected level. Please seek help from your teachers and revise regularly.";
}

/* Overall position among classmates: the student's class if it has at least two students with results,
   otherwise everyone in the same level. Uses online tests and teacher-entered scores together. */
async function overallPosition(sp: any): Promise<{ text: string; of: number } | null> {
  try {
    if (!sp?.userId || (!sp.classId && !sp.levelId)) return null;
    const statuses: any = { in: ["APPROVED", "ENROLLED"] };
    const rankIn = async (where: any) => {
      const peers = await prisma.studentProfile.findMany({ where: { status: statuses, ...where }, select: { userId: true } });
      const ids = peers.map((x) => x.userId);
      if (!ids.length) return null;
      const [att, man] = await Promise.all([
        prisma.testAttempt.findMany({ where: { studentId: { in: ids }, status: "SUBMITTED" }, select: { studentId: true, percentage: true, test: { select: { courseId: true, kind: true } } } }),
        prisma.manualScore.findMany({ where: { studentUserId: { in: ids } }, select: { studentUserId: true, courseId: true, score: true, maxScore: true, kind: true } })
      ]);
      // each student: per course, tests count 30 and exams 70; the overall figure is the average of the courses
      const acc = new Map<string, Map<string, KindPcts>>();
      const add = (id: string, course: string, exam: boolean, pct: number) => {
        const cm = acc.get(id) || new Map<string, KindPcts>();
        const k = cm.get(course) || { test: [], exam: [] };
        (exam ? k.exam : k.test).push(pct);
        cm.set(course, k); acc.set(id, cm);
      };
      att.forEach((a) => add(a.studentId, a.test.courseId || "none", isExamKind(a.test.kind), a.percentage !== null ? Number(a.percentage) : 0));
      man.forEach((m) => add(m.studentUserId, m.courseId, isExamKind(m.kind), Math.max(0, Math.min(100, (Number(m.score) / (Number(m.maxScore) || 100)) * 100))));
      const avgs = Array.from(acc.entries())
        .map(([id, cm]) => { const ps = Array.from(cm.values()).map((k) => weightedScore(k).pct); return { id, avg: ps.reduce((t, n) => t + n, 0) / ps.length }; })
        .sort((a, b) => b.avg - a.avg);
      const mine = avgs.find((x) => x.id === sp.userId);
      if (!mine) return { of: avgs.length, pos: 0 };
      const pos = avgs.filter((x) => x.avg > mine.avg + 0.005).length + 1;
      return { of: avgs.length, pos };
    };
    let r: { of: number; pos: number } | null = null;
    if (sp.classId) {
      r = await rankIn({ classId: sp.classId });
      if (r && r.of < 2) r = null;
    }
    if (!r && sp.levelId) r = await rankIn({ levelId: sp.levelId });
    if (!r || !r.pos) return null;
    return { text: ordinal(r.pos), of: r.of };
  } catch (e) {
    console.error("overall position skipped:", e);
    return null;
  }
}


/* =========================================================
   SESSION (ANNUAL) REPORT CARD: the term results of one academic session together.
   A result belongs to the term whose Resumption date (Academic Calendar) is the latest one on or before the
   date the test was submitted / the score was entered.
========================================================= */
type TermWin = { session: string; name: string; start: Date };

async function termWindows(): Promise<TermWin[]> {
  const ev = await prisma.calendarEvent.findMany({ where: { type: "RESUMPTION", term: { not: null } }, orderBy: { startDate: "asc" } });
  const seen = new Set<string>();
  const wins: TermWin[] = [];
  for (const e of ev) {
    const k = `${e.session}|${e.term}`;
    if (seen.has(k)) continue;
    seen.add(k);
    wins.push({ session: e.session, name: String(e.term), start: e.startDate });
  }
  return wins;
}

function windowIndex(d: Date, wins: TermWin[]) {
  let idx = 0;
  wins.forEach((w, i) => { if (w.start.getTime() <= d.getTime()) idx = i; });
  return idx;
}

type SessionCourse = { title: string; teacherId: string | null; terms: KindPcts[] };

/* every student's results for the session, bucketed by course and term slot */
async function sessionBuckets(where: { userIds?: string[]; courseId?: string }, wins: TermWin[], slots: number[]) {
  const slotOf = new Map<number, number>();
  slots.forEach((g, i) => slotOf.set(g, i));
  const [att, man] = await Promise.all([
    prisma.testAttempt.findMany({
      where: { status: "SUBMITTED", ...(where.userIds ? { studentId: { in: where.userIds } } : {}), ...(where.courseId ? { test: { courseId: where.courseId } } : {}) },
      select: { studentId: true, percentage: true, submittedAt: true, startedAt: true, test: { select: { courseId: true, kind: true } } }
    }),
    prisma.manualScore.findMany({
      where: { ...(where.userIds ? { studentUserId: { in: where.userIds } } : {}), ...(where.courseId ? { courseId: where.courseId } : {}) },
      select: { studentUserId: true, courseId: true, score: true, maxScore: true, kind: true, createdAt: true }
    })
  ]);
  const out = new Map<string, Map<string, KindPcts[]>>();
  const add = (uid: string, cid: string, when: Date, exam: boolean, pct: number) => {
    const slot = slotOf.get(windowIndex(when, wins));
    if (slot === undefined) return;
    const cm = out.get(uid) || new Map<string, KindPcts[]>();
    const terms = cm.get(cid) || slots.map(() => ({ test: [], exam: [] } as KindPcts));
    (exam ? terms[slot].exam : terms[slot].test).push(pct);
    cm.set(cid, terms);
    out.set(uid, cm);
  };
  att.forEach((a) => add(a.studentId, a.test.courseId || "none", a.submittedAt || a.startedAt, isExamKind(a.test.kind), a.percentage !== null ? Number(a.percentage) : 0));
  man.forEach((m) => add(m.studentUserId, m.courseId, m.createdAt, isExamKind(m.kind), Math.max(0, Math.min(100, (Number(m.score) / (Number(m.maxScore) || 100)) * 100))));
  return out;
}

/* a course's yearly figure: the average of the terms that have results */
function annualOf(terms: KindPcts[]) {
  const ps = terms.filter((k) => k.test.length || k.exam.length).map((k) => weightedScore(k).pct);
  return ps.length ? ps.reduce((t, n) => t + n, 0) / ps.length : null;
}

async function buildSessionCard(sp: any, targetId: string, viewer: any, wantedSession: string) {
  const wins = await termWindows();
  if (!wins.length) return null;
  let session = wantedSession;
  if (!session || !wins.some((w) => w.session === session)) {
    const cur = wins.filter((w) => w.start.getTime() <= Date.now());
    session = (cur.length ? cur[cur.length - 1] : wins[0]).session;
  }
  const slots: number[] = [];
  wins.forEach((w, i) => { if (w.session === session && slots.length < 3) slots.push(i); });
  const termNames = slots.map((g, i) => `Term ${i + 1}`);
  const termLabels = slots.map((g) => wins[g].name);

  const mine = (await sessionBuckets({ userIds: [targetId] }, wins, slots)).get(targetId) || new Map<string, KindPcts[]>();
  const cids = Array.from(mine.keys()).filter((c) => c !== "none");
  const courses = cids.length ? await prisma.course.findMany({ where: { id: { in: cids } }, select: { id: true, title: true, teacherId: true } }) : [];
  const cmap = new Map(courses.map((c) => [c.id, c]));

  const rows: any[] = [];
  let count = 0;
  for (const [cid, terms] of Array.from(mine.entries())) {
    const c = cmap.get(cid);
    if (!c) continue;
    if (viewer.role === "TEACHER" && viewer.id !== targetId && c.teacherId !== viewer.id) continue;
    const avg = annualOf(terms);
    if (avg === null) continue;
    terms.forEach((k) => { count += k.test.length + k.exam.length; });
    rows.push({ cid, title: c.title, termTotals: terms.map((k) => (k.test.length || k.exam.length ? weightedScore(k).total : null)), avg, grade: gradeFor(avg), position: "-" });
  }
  rows.sort((a, b) => a.title.localeCompare(b.title));
  for (const r of rows.slice(0, 8)) {
    try {
      const all = await sessionBuckets({ courseId: r.cid }, wins, slots);
      const avgs = Array.from(all.entries()).map(([uid, cm]) => ({ uid, a: annualOf(cm.get(r.cid) || []) })).filter((x) => x.a !== null) as { uid: string; a: number }[];
      const me = avgs.find((x) => x.uid === targetId);
      if (me) r.position = `${ordinal(avgs.filter((x) => x.a > me.a + 0.005).length + 1)} of ${avgs.length}`;
    } catch { /* position is optional */ }
  }
  const overall = rows.length ? rows.reduce((t, r) => t + r.avg, 0) / rows.length : 0;

  // overall position among the class (or the level) for the same session
  let position: { text: string; of: number } | null = null;
  try {
    const rankIn = async (where: any) => {
      const peers = await prisma.studentProfile.findMany({ where: { status: { in: ["APPROVED", "ENROLLED"] as any }, ...where }, select: { userId: true } });
      const ids = peers.map((x) => x.userId);
      if (!ids.length) return null;
      const data = await sessionBuckets({ userIds: ids }, wins, slots);
      const avgs = Array.from(data.entries()).map(([uid, cm]) => {
        const ps = Array.from(cm.values()).map(annualOf).filter((x) => x !== null) as number[];
        return { uid, a: ps.length ? ps.reduce((t, n) => t + n, 0) / ps.length : null };
      }).filter((x) => x.a !== null) as { uid: string; a: number }[];
      const me = avgs.find((x) => x.uid === targetId);
      if (!me) return null;
      return { of: avgs.length, pos: avgs.filter((x) => x.a > me.a + 0.005).length + 1 };
    };
    let r: { of: number; pos: number } | null = null;
    if (sp?.classId) { r = await rankIn({ classId: sp.classId }); if (r && r.of < 2) r = null; }
    if (!r && sp?.levelId) r = await rankIn({ levelId: sp.levelId });
    if (r) position = { text: ordinal(r.pos), of: r.of };
  } catch (e) {
    console.error("session position skipped:", e);
  }
  return { session, termNames, termLabels, slotCount: slots.length, rows, overall, count, position };
}

export async function reportCardPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const targetId = await resolveTargetUserId(req);
    if (!(await canViewStudent(req, targetId))) return failure(res, "Access denied.", 403);

    const loaded = await loadIdCard(req);
    if ("error" in loaded) return failure(res, loaded.error, loaded.code);
    const { user, card } = loaded;
    if (user.role !== "STUDENT") return failure(res, "Report cards are for students only.", 400);
    const sp: any = user.studentProfile;

    const sessionScope = String((req.query as any)?.scope || "") === "session";
    let sess: Awaited<ReturnType<typeof buildSessionCard>> = null;
    if (sessionScope) {
      sess = await buildSessionCard(sp, targetId, me, String((req.query as any)?.session || ""));
      if (!sess) return failure(res, "The term dates are not set yet. The admin must add each term's Resumption date, with the term name, in the Academic Calendar.", 400);
    }

    const attempts = await prisma.testAttempt.findMany({
      where: {
        studentId: targetId,
        status: "SUBMITTED",
        ...(me.role === "TEACHER" && me.id !== targetId ? { test: { course: { teacherId: me.id } } } : {})
      },
      include: { test: { select: { courseId: true, kind: true, course: { select: { title: true } } } } }
    });

    const byCourse = new Map<string, { title: string; pcts: number[]; kinds: KindPcts; passed: number }>();
    attempts.forEach((a) => {
      const key = a.test.courseId || "none";
      const entry = byCourse.get(key) || { title: a.test.course?.title || "General", pcts: [], kinds: { test: [], exam: [] }, passed: 0 };
      const apct = a.percentage !== null ? Number(a.percentage) : 0;
      entry.pcts.push(apct);
      (isExamKind((a.test as any).kind) ? entry.kinds.exam : entry.kinds.test).push(apct);
      if (a.passed) entry.passed++;
      byCourse.set(key, entry);
    });
    // scores entered by teachers (class tests, assignments, exams marked outside the app) count too
    let manualCount = 0;
    let manualPctSum = 0;
    try {
      const manual = await prisma.manualScore.findMany({ where: { studentUserId: targetId } });
      const cids = Array.from(new Set(manual.map((m) => m.courseId)));
      const mcourses = cids.length
        ? await prisma.course.findMany({ where: { id: { in: cids } }, select: { id: true, title: true, teacherId: true } })
        : [];
      const cmap = new Map(mcourses.map((c) => [c.id, c]));
      manual.forEach((m) => {
        const c = cmap.get(m.courseId);
        if (!c) return;
        if (me.role === "TEACHER" && me.id !== targetId && c.teacherId !== me.id) return;
        const max = Number(m.maxScore) || 100;
        const pct = Math.max(0, Math.min(100, (Number(m.score) / max) * 100));
        const entry = byCourse.get(m.courseId) || { title: c.title, pcts: [], kinds: { test: [], exam: [] }, passed: 0 };
        entry.pcts.push(pct);
        (isExamKind((m as any).kind) ? entry.kinds.exam : entry.kinds.test).push(pct);
        if (pct >= 50) entry.passed++;
        byCourse.set(m.courseId, entry);
        manualCount++;
        manualPctSum += pct;
      });
    } catch (e) {
      console.error("report card manual scores skipped:", e);
    }
    let nScores = attempts.length + manualCount;
    if (sess) nScores = sess.count;
    const positions = new Map<string, string>();
    for (const cid of Array.from(byCourse.keys()).slice(0, 8)) {
      if (cid === "none") continue;
      try {
        const cs = await courseStats(cid);
        const mine = cs.rows.find((r) => r.userId === targetId);
        if (mine && mine.position) positions.set(cid, `${ordinal(mine.position)} of ${cs.withResults}`);
      } catch {
        /* position is optional */
      }
    }
    let rows: any[] = Array.from(byCourse.entries()).map(([cid, c]) => {
      const w = weightedScore(c.kinds);
      return { title: c.title, taken: c.pcts.length, test30: w.test30, exam70: w.exam70, total: w.total, avg: w.pct, grade: gradeFor(w.pct), position: positions.get(cid) || "-" };
    });
    // overall average: the average of the course results (each worked out with tests 30 and exams 70)
    let overall = rows.length ? rows.reduce((t, r) => t + r.avg, 0) / rows.length : 0;
    if (sess) { rows = sess.rows; overall = sess.overall; }

    // live class attendance for the student's enrolled courses
    let attendedCount = 0;
    let heldCount = 0;
    if (sp?.id) {
      const enrolled = await prisma.courseEnrollment.findMany({ where: { studentId: sp.id }, select: { courseId: true } });
      const courseIds = enrolled.map((e) => e.courseId);
      if (courseIds.length) {
        const held = await prisma.liveClass.findMany({
          where: { courseId: { in: courseIds }, published: true, scheduledStart: { lt: new Date() } },
          select: { id: true }
        });
        heldCount = held.length;
        if (heldCount) {
          attendedCount = await prisma.liveAttendance.count({
            where: { userId: targetId, liveClassId: { in: held.map((h) => h.id) } }
          });
        }
      }
    }
    const attendPct = heldCount ? (attendedCount / heldCount) * 100 : null;

    // affective (behaviour) and psychomotor (skills) ratings
    let domains: any = null;
    try {
      const qp = String((req.query as any)?.period || "");
      domains = await loadDomains(targetId, /^\d{4}-Q[1-4]$/.test(qp) ? qp : null, currentPeriod().period);
    } catch (e) {
      console.error("report card domains skipped:", e);
    }

    // class teacher: the teacher who rated this student's behaviour and skills, else the teacher of the student's course
    let classTeacher = "";
    try {
      const rated = await prisma.domainRating.findMany({
        where: { studentUserId: targetId, ...(domains ? { period: domains.period } : {}) },
        orderBy: { updatedAt: "desc" }, select: { updatedById: true }, take: 30
      });
      const ids = Array.from(new Set(rated.map((r) => r.updatedById).filter(Boolean))) as string[];
      if (ids.length) {
        const ts = await prisma.user.findMany({ where: { id: { in: ids }, role: "TEACHER" as any }, select: { id: true, firstName: true, lastName: true } });
        const first = ids.map((id) => ts.find((t) => t.id === id)).find(Boolean);
        if (first) classTeacher = `${first.firstName} ${first.lastName}`.trim();
      }
      if (!classTeacher) {
        const cids = Array.from(byCourse.keys()).filter((k) => k !== "none");
        if (cids.length) {
          const c = await prisma.course.findFirst({ where: { id: { in: cids }, teacherId: { not: null } }, select: { teacher: { select: { firstName: true, lastName: true } } } });
          if (c?.teacher) classTeacher = `${c.teacher.firstName} ${c.teacher.lastName}`.trim();
        }
      }
    } catch (e) {
      console.error("report card class teacher skipped:", e);
    }

    // the class teacher's own remark for this quarter (falls back to the standard remark)
    let teacherRemark = "";
    try {
      const rp = domains?.period || currentPeriod().period;
      const rc = await prisma.reportComment.findUnique({ where: { studentUserId_period: { studentUserId: targetId, period: rp } }, select: { comment: true } });
      teacherRemark = (rc?.comment || "").trim();
    } catch (e) {
      console.error("report card remark skipped:", e);
    }

    const doc = startPdf(res, `Report_Card_${card.name}`);
    const w = doc.page.width;
    const h = doc.page.height;
    letterhead(doc, "Student Report Card");

    // faint watermark
    try {
      if (fs.existsSync(LOGO_PATH)) {
        doc.save();
        doc.opacity(0.06);
        doc.image(LOGO_PATH, w / 2 - 150, 280, { fit: [300, 300] });
        doc.restore();
      }
    } catch {
      /* optional */
    }

    // student block
    const photo = photoBuffer(user.avatar);
    const px = w - 50 - 78;
    const py = 122;
    doc.rect(px, py, 78, 94).fill("#e8efe9");
    if (photo) {
      try {
        doc.image(photo, px, py, { fit: [78, 94], align: "center", valign: "center" });
      } catch {
        /* ignore */
      }
    } else {
      const ini = `${user.firstName[0] || ""}${user.lastName[0] || ""}`.toUpperCase();
      doc.fillColor(GREEN).font("Serif-Bold").fontSize(28).text(ini, px, py + 30, { width: 78, align: "center", lineBreak: false });
    }
    doc.lineWidth(1.2).strokeColor(GREEN).rect(px, py, 78, 94).stroke();

    doc.font("Serif-Bold").fontSize(20).fillColor("#111111").text(card.name, 50, 124, { width: 400 });
    let iy = 154;
    const info: Array<[string, string]> = [
      ["Student ID", card.idNumber],
      ["Level", sp?.level?.name || "-"],
      ["Class", sp?.class?.name || "-"],
      sess ? ["Session", `${sess.session} (annual report)`] : ["Status", sp?.status ? String(sp.status) : "-"],
      ["Date issued", fmtDate(new Date())]
    ];
    info.forEach(([k, v]) => {
      doc.font("Body").fontSize(9.5).fillColor(GREY).text(k, 50, iy, { width: 90, lineBreak: false });
      doc.font("Body-Bold").fontSize(10.5).fillColor("#111111").text(v, 145, iy, { width: 300, lineBreak: false });
      iy += 15;
    });

    // summary boxes
    const overallPos = sess ? sess.position : nScores && !(me.role === "TEACHER" && me.id !== targetId) ? await overallPosition(sp) : null;
    const by = 236;
    const boxes: Array<[string, string]> = [
      [overallPos ? `POSITION OF ${overallPos.of}` : "POSITION", overallPos ? overallPos.text : "-"],
      ["ASSESSMENTS", String(nScores)],
      ["AVERAGE", nScores ? `${overall.toFixed(1)}%` : "-"],
      ["OVERALL GRADE", nScores ? gradeFor(overall) : "-"],
      ["ATTENDANCE", attendPct === null ? "-" : `${attendPct.toFixed(0)}%`]
    ];
    const bw = (w - 100 - 4 * 8) / 5;
    boxes.forEach(([k, v], i) => {
      const bx = 50 + i * (bw + 8);
      doc.roundedRect(bx, by, bw, 50, 6).fill(i === 3 ? GREEN : "#f3f7f5");
      doc.fillColor(i === 3 ? "#e6c85a" : GREY).font("Body-Bold").fontSize(7.5).text(k, bx, by + 9, { width: bw, align: "center", lineBreak: false });
      doc.fillColor(i === 3 ? "#ffffff" : GREEN).font("Serif-Bold").fontSize(19).text(v, bx, by + 22, { width: bw, align: "center", lineBreak: false });
    });

    // layout budget: the footer starts at fy, so the course rows shrink to leave room for the domains and remark
    const fyTop = h - 212;
    const ROW_H = 15;
    const ATT_H = 26;
    const DOM_H = 120;
    const REM_H = 46;
    let y = by + 72;
    const rowsTop = y + 42;
    const maxRows = Math.max(2, Math.min(8, Math.floor((fyTop - 12 - rowsTop - ATT_H - DOM_H - REM_H) / ROW_H)));

    // COGNITIVE DOMAIN: course results table
    const shownRows = rows.slice(0, maxRows);
    doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text("COGNITIVE DOMAIN: ACADEMIC RESULTS", 50, y, { lineBreak: false });
    if (rows.length > shownRows.length) {
      doc.font("Body").fontSize(8).fillColor(GREY).text(`(top ${shownRows.length} of ${rows.length} courses)`, 330, y + 2, { width: 220, align: "right", lineBreak: false });
    }
    y += 20;
    const cols = sess
      ? [
          { t: "Course", x: 50, w: 140 },
          { t: sess.termNames[0] ? `${sess.termNames[0]} /100` : "", x: 192, w: 56 },
          { t: sess.termNames[1] ? `${sess.termNames[1]} /100` : "", x: 250, w: 56 },
          { t: sess.termNames[2] ? `${sess.termNames[2]} /100` : "", x: 308, w: 56 },
          { t: "Annual Avg", x: 366, w: 62 },
          { t: "Grade", x: 430, w: 44 },
          { t: "Position", x: 476, w: 74 }
        ]
      : [
          { t: "Course", x: 50, w: 190 },
          { t: "Test /30", x: 242, w: 56 },
          { t: "Exam /70", x: 300, w: 60 },
          { t: "Total /100", x: 362, w: 66 },
          { t: "Grade", x: 430, w: 44 },
          { t: "Position", x: 476, w: 74 }
        ];
    doc.rect(50, y - 3, 500, 18).fill(GREEN);
    doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
    cols.forEach((c) => doc.text(c.t, c.x + 3, y, { width: c.w, lineBreak: false }));
    y += 22;
    if (!rows.length) {
      doc.font("Body").fontSize(10).fillColor(GREY).text("No test or exam scores yet.", 53, y);
      y += ROW_H;
    }
    shownRows.forEach((r, i) => {
      if (i % 2 === 0) doc.rect(50, y - 3, 500, ROW_H).fill("#f3f7f5");
      doc.fillColor("#111111").font("Body").fontSize(9);
      doc.text(r.title, cols[0].x + 3, y, { width: cols[0].w - 6, height: 12, ellipsis: true, lineBreak: false });
      const gi = sess ? 5 : 4;
      if (sess) {
        for (let t = 0; t < 3; t++) {
          const v = sess.slotCount > t ? r.termTotals[t] : null;
          doc.text(sess.slotCount > t ? (v === null || v === undefined ? "-" : v.toFixed(1)) : "", cols[1 + t].x + 3, y, { width: cols[1 + t].w, lineBreak: false });
        }
        doc.font("Body-Bold").text(r.avg.toFixed(1), cols[4].x + 3, y, { width: cols[4].w, lineBreak: false });
      } else {
        doc.text(r.test30 === null ? "-" : r.test30.toFixed(1), cols[1].x + 3, y, { width: cols[1].w, lineBreak: false });
        doc.text(r.exam70 === null ? "-" : r.exam70.toFixed(1), cols[2].x + 3, y, { width: cols[2].w, lineBreak: false });
        doc.font("Body-Bold").text(r.total.toFixed(1), cols[3].x + 3, y, { width: cols[3].w, lineBreak: false });
      }
      doc.font("Body-Bold").fillColor(r.grade === "F" || r.grade === "E" ? "#a12626" : "#176b3a")
        .text(r.grade, cols[gi].x + 3, y, { width: cols[gi].w, lineBreak: false });
      doc.font("Body").fillColor("#111111")
        .text(r.position, cols[gi + 1].x + 3, y, { width: cols[gi + 1].w, lineBreak: false });
      y += ROW_H;
    });

    // attendance line
    y += 8;
    doc.font("Body-Bold").fontSize(10).fillColor(GREEN).text("LIVE CLASS ATTENDANCE", 50, y, { width: 160, lineBreak: false });
    doc.font("Body").fontSize(9).fillColor("#111111").text(
      heldCount
        ? `Attended ${attendedCount} of ${heldCount} live classes held (${attendPct!.toFixed(0)}%).`
        : "No live classes held yet for the enrolled courses.",
      212, y + 1, { width: 338, lineBreak: false, ellipsis: true }
    );
    y += 22;

    // AFFECTIVE and PSYCHOMOTOR domains
    if (domains) {
      doc.font("Body-Bold").fontSize(10.5).fillColor(GREEN).text("AFFECTIVE & PSYCHOMOTOR DOMAINS", 50, y, { width: 240, lineBreak: false });
      const keyText = `${periodInfo(domains.period).label.replace(/ \(.*\)$/, "")}   |   5 ${RATING_LABELS[5]}  4 ${RATING_LABELS[4]}  3 ${RATING_LABELS[3]}  2 ${RATING_LABELS[2]}  1 ${RATING_LABELS[1]}`;
      doc.font("Body").fontSize(7).fillColor(GREY).text(keyText, 250, y + 3, { width: 300, align: "right", lineBreak: false });
      y += 17;
      const blocks: Array<{ x: number; title: string; rows: Array<{ trait: string; rating: number }> }> = [
        { x: 50, title: "Affective (Behaviour)", rows: domains.affective },
        { x: 305, title: "Psychomotor (Skills)", rows: domains.psychomotor }
      ];
      blocks.forEach((b) => {
        doc.rect(b.x, y - 2, 245, 15).fill("#e8f3ee");
        doc.fillColor(GREEN).font("Body-Bold").fontSize(8.5).text(b.title, b.x + 5, y + 1, { width: 235, lineBreak: false });
        let ry = y + 18;
        b.rows.forEach((r) => {
          doc.fillColor("#111111").font("Body").fontSize(8).text(r.trait, b.x + 5, ry, { width: 168, lineBreak: false, ellipsis: true });
          for (let k = 1; k <= 5; k++) {
            const cx = b.x + 182 + (k - 1) * 11;
            if (k <= r.rating) doc.circle(cx, ry + 4.5, 3.4).fill(GREEN);
            else doc.circle(cx, ry + 4.5, 3.4).lineWidth(0.7).strokeColor("#b8c4bd").stroke();
          }
          ry += 12.5;
        });
      });
      y += 18 + 6 * 12.5 + 6;
      if (!domains.hasAny) {
        doc.font("Body").fontSize(7).fillColor(GREY).text("Behaviour and skills have not been rated yet for this quarter.", 50, y - 8, { width: 500, lineBreak: false });
        y += 4;
      }
    }

    // remark box
    doc.font("Body-Bold").fontSize(10.5).fillColor(GREEN).text(teacherRemark ? "CLASS TEACHER'S REMARK" : "REMARK", 50, y, { lineBreak: false });
    doc.roundedRect(50, y + 14, 500, 30, 6).lineWidth(0.8).strokeColor(GOLD).stroke();
    doc.font("Body").fontSize(9).fillColor("#111111")
      .text(teacherRemark || remarkFor(overall, nScores > 0), 58, y + 20, { width: 484, height: 20, ellipsis: true });

    // footer: QR, barcode, signatures, seal
    const fy = h - 212;
    doc.lineWidth(0.8).strokeColor(GREEN).moveTo(50, fy - 6).lineTo(w - 50, fy - 6).stroke();

    drawQr(
      doc,
      [
        "MAKNAZUL IRFAN ACADEMY",
        "STUDENT REPORT CARD",
        `ID: ${card.idNumber}`,
        `Name: ${card.name}`,
        `Level: ${sp?.level?.name || "-"}`,
        `Assessments: ${nScores}   Average: ${nScores ? overall.toFixed(1) + "%" : "-"}`,
        `Attendance: ${attendPct === null ? "-" : attendPct.toFixed(0) + "%"}`,
        `Issued: ${fmtDate(new Date())}`
      ].join("\n"),
      50,
      fy + 4,
      84
    );
    drawBarcode(doc, card.idNumber, 50, fy + 118, 160, 26);

    // class teacher line
    doc.lineWidth(0.8).strokeColor(GREEN);
    if (classTeacher) {
      doc.fillColor("#111111").font("Body-Bold").fontSize(8.5).text(classTeacher, 195, fy + 58, { width: 160, align: "center", lineBreak: false, ellipsis: true });
    }
    doc.lineWidth(0.8).strokeColor(GREEN);
    doc.moveTo(215, fy + 72).lineTo(335, fy + 72).stroke();
    doc.fillColor(GREY).font("Body-Bold").fontSize(8.5).text("CLASS TEACHER", 215, fy + 76, { width: 120, align: "center", lineBreak: false });

    // principal signature
    try {
      if (true) {
        principalSign(doc, 235, fy + 128 - 4, 90, 34);
      }
    } catch {
      /* optional */
    }
    doc.moveTo(215, fy + 166).lineTo(335, fy + 166).stroke();
    doc.fillColor(GREY).font("Body-Bold").fontSize(8.5).text("PRINCIPAL", 215, fy + 170, { width: 120, align: "center", lineBreak: false });

    drawStamp(doc, w - 120, fy + 92, 56);

    doc.font("Body").fontSize(7.5).fillColor(GREY).text(
      sess
        ? `Annual report: ${sess.termLabels.map((t, i) => `Term ${i + 1} = ${t}`).join(", ")}. Each term: tests 30 + exams 70 marks. Annual average = average of the terms with results.  Grade: A 70-100  B 60-69  C 50-59  D 40-49  E 30-39  F below 30.`
        : "Tests carry 30 marks and exams 70 marks.  Grade: A 70-100  B 60-69  C 50-59  D 40-49  E 30-39  F below 30.",
      50, h - 40, { width: w - 100, align: "center" }
    );
    doc.end();
  } catch (error) {
    console.error("reportCardPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the report card.", 500);
  }
}

/* =========================================================
   COURSE RESULT SHEET, PERFORMANCE SUMMARY, RANKING
========================================================= */

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10]}`;
}

/* Tests carry 30 marks and exams carry 70 marks. Several tests (or exams) are averaged first. */
type KindPcts = { test: number[]; exam: number[] };
const isExamKind = (k?: string | null) => String(k || "").toUpperCase() === "EXAM";
function weightedScore(k: KindPcts) {
  const av = (a: number[]) => a.reduce((t, n) => t + n, 0) / a.length;
  const t = k.test.length ? av(k.test) : null;
  const e = k.exam.length ? av(k.exam) : null;
  const test30 = t === null ? null : t * 0.3;
  const exam70 = e === null ? null : e * 0.7;
  const total = (test30 ?? 0) + (exam70 ?? 0);
  const avail = (t !== null ? 30 : 0) + (e !== null ? 70 : 0);
  // grade and position use the share of the marks available so far (so a student with no exam yet is not marked down)
  return { test30, exam70, total, pct: avail ? (total / avail) * 100 : 0 };
}

async function courseStats(courseId: string) {
  const [enrol, attempts, manual] = await Promise.all([
    prisma.courseEnrollment.findMany({
      where: { courseId },
      include: { student: { include: { user: { select: { id: true, firstName: true, lastName: true } } } } }
    }),
    prisma.testAttempt.findMany({
      where: { status: "SUBMITTED", test: { courseId } },
      select: { studentId: true, percentage: true, passed: true, test: { select: { kind: true } } }
    }),
    // scores entered by teachers also count towards the position
    prisma.manualScore.findMany({ where: { courseId }, select: { studentUserId: true, score: true, maxScore: true, kind: true } }).catch(() => [] as any[])
  ]);
  const per = new Map<string, { pcts: number[]; kinds: KindPcts; passed: number }>();
  const slot = (id: string) => per.get(id) || { pcts: [], kinds: { test: [], exam: [] }, passed: 0 };
  attempts.forEach((a) => {
    const e = slot(a.studentId);
    const pct = a.percentage !== null ? Number(a.percentage) : 0;
    e.pcts.push(pct);
    (isExamKind((a as any).test?.kind) ? e.kinds.exam : e.kinds.test).push(pct);
    if (a.passed) e.passed++;
    per.set(a.studentId, e);
  });
  (manual as any[]).forEach((m) => {
    const e = slot(m.studentUserId);
    const pct = Math.max(0, Math.min(100, (Number(m.score) / (Number(m.maxScore) || 100)) * 100));
    e.pcts.push(pct);
    (isExamKind(m.kind) ? e.kinds.exam : e.kinds.test).push(pct);
    if (pct >= 50) e.passed++;
    per.set(m.studentUserId, e);
  });
  const enrolledIds = new Set(enrol.map((en) => en.student.user.id));
  const extraIds = Array.from(per.keys()).filter((id) => !enrolledIds.has(id) && (manual as any[]).some((m) => m.studentUserId === id));
  const extraUsers = extraIds.length
    ? await prisma.user.findMany({ where: { id: { in: extraIds } }, select: { id: true, firstName: true, lastName: true } })
    : [];
  const people = [
    ...enrol.map((en) => en.student.user),
    ...extraUsers
  ];
  const rows = people.map((u) => {
    const p = per.get(u.id);
    const avg = p ? weightedScore(p.kinds).pct : null;
    return {
      userId: u.id,
      name: `${u.firstName} ${u.lastName}`.trim(),
      taken: p ? p.pcts.length : 0,
      avg,
      best: p ? Math.max(...p.pcts) : null,
      passed: p ? p.passed : 0,
      grade: avg === null ? "-" : gradeFor(avg),
      position: 0
    };
  });
  const ranked = rows.filter((r) => r.avg !== null).sort((a, b) => (b.avg as number) - (a.avg as number));
  ranked.forEach((r, i) => {
    r.position = i > 0 && Math.abs((ranked[i - 1].avg as number) - (r.avg as number)) < 0.005 ? ranked[i - 1].position : i + 1;
  });
  const sorted = [...ranked, ...rows.filter((r) => r.avg === null).sort((a, b) => a.name.localeCompare(b.name))];
  const totalAttempts = attempts.length;
  const passedAttempts = attempts.filter((a) => a.passed).length;
  return {
    rows: sorted,
    enrolled: rows.length,
    withResults: ranked.length,
    classAvg: ranked.length ? ranked.reduce((t, r) => t + (r.avg as number), 0) / ranked.length : null,
    passRate: totalAttempts ? (passedAttempts / totalAttempts) * 100 : null,
    highest: ranked.length ? (ranked[0].avg as number) : null,
    lowest: ranked.length ? (ranked[ranked.length - 1].avg as number) : null,
    totalAttempts
  };
}

function summaryBoxes(doc: any, y: number, items: Array<[string, string]>) {
  const w = doc.page.width;
  const bw = (w - 100 - (items.length - 1) * 8) / items.length;
  items.forEach(([k, v], i) => {
    const bx = 50 + i * (bw + 8);
    doc.roundedRect(bx, y, bw, 48, 6).fill("#f3f7f5");
    doc.fillColor(GREY).font("Body-Bold").fontSize(7.5).text(k, bx, y + 9, { width: bw, align: "center", lineBreak: false });
    doc.fillColor(GREEN).font("Serif-Bold").fontSize(17).text(v, bx, y + 22, { width: bw, align: "center", lineBreak: false });
  });
}

function sheetSignatures(doc: any, leftLabel: string) {
  const w = doc.page.width;
  const h = doc.page.height;
  if (doc.y > h - 190) {
    doc.addPage();
    doc.y = 60;
  }
  const y = Math.max(doc.y + 40, h - 170);
  doc.lineWidth(0.8).strokeColor(GREEN);
  doc.moveTo(60, y).lineTo(210, y).stroke();
  doc.moveTo(w - 260, y).lineTo(w - 110, y).stroke();
  doc.fillColor(GREY).font("Body-Bold").fontSize(9)
    .text(leftLabel, 60, y + 4, { width: 150, align: "center", lineBreak: false })
    .text("PRINCIPAL", w - 260, y + 4, { width: 150, align: "center", lineBreak: false });
  try {
    if (true) {
      principalSign(doc, w - 240, y - 40, 110, 38);
    }
  } catch {
    /* optional */
  }
  drawStamp(doc, w / 2, y - 6, 48);
}

export async function courseResultSheetPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const course = await prisma.course.findUnique({
      where: { id: req.params.courseId },
      include: { teacher: { select: { firstName: true, lastName: true } } }
    });
    if (!course) return failure(res, "Course not found.", 404);
    if (me.role !== "ADMIN" && !(me.role === "TEACHER" && course.teacherId === me.id)) {
      return failure(res, "Access denied.", 403);
    }
    const st = await courseStats(course.id);

    const doc = startPdf(res, `Result_Sheet_${course.title}`);
    const w = doc.page.width;
    letterhead(doc, "Course Result Sheet");

    doc.font("Serif-Bold").fontSize(18).fillColor("#111111").text(course.title, 50, 122, { width: w - 100 });
    doc.font("Body").fontSize(10).fillColor(GREY).text(
      `Teacher: ${course.teacher ? `${course.teacher.firstName} ${course.teacher.lastName}` : "-"}     Date: ${fmtDate(new Date())}`,
      50, doc.y + 2, { width: w - 100 }
    );

    summaryBoxes(doc, doc.y + 12, [
      ["ENROLLED", String(st.enrolled)],
      ["TOOK TESTS", String(st.withResults)],
      ["CLASS AVERAGE", st.classAvg === null ? "-" : `${st.classAvg.toFixed(1)}%`],
      ["PASS RATE", st.passRate === null ? "-" : `${st.passRate.toFixed(0)}%`],
      ["HIGHEST", st.highest === null ? "-" : `${st.highest.toFixed(0)}%`]
    ]);
    doc.y += 68;

    const cols = [
      { t: "Pos", x: 50, w: 36 },
      { t: "Student", x: 88, w: 190 },
      { t: "Tests", x: 280, w: 44 },
      { t: "Average", x: 326, w: 62 },
      { t: "Best", x: 390, w: 52 },
      { t: "Passed", x: 444, w: 54 },
      { t: "Grade", x: 500, w: 50 }
    ];
    function header() {
      const y = doc.y;
      doc.rect(50, y - 3, 500, 18).fill(GREEN);
      doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
      cols.forEach((c) => doc.text(c.t, c.x + 3, y, { width: c.w, lineBreak: false }));
      doc.y = y + 22;
    }
    header();
    if (!st.rows.length) {
      doc.font("Body").fontSize(10).fillColor(GREY).text("No students are enrolled in this course.", 53, doc.y);
    }
    st.rows.forEach((r, i) => {
      if (doc.y > doc.page.height - 120) {
        doc.addPage();
        doc.y = 60;
        header();
      }
      const y = doc.y;
      if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
      doc.fillColor("#111111").font("Body").fontSize(9);
      doc.text(r.position ? ordinal(r.position) : "-", cols[0].x + 3, y, { width: cols[0].w, lineBreak: false });
      doc.text(r.name, cols[1].x + 3, y, { width: cols[1].w - 6, height: 12, ellipsis: true, lineBreak: false });
      doc.text(String(r.taken), cols[2].x + 3, y, { width: cols[2].w, lineBreak: false });
      doc.text(r.avg === null ? "-" : `${r.avg.toFixed(1)}%`, cols[3].x + 3, y, { width: cols[3].w, lineBreak: false });
      doc.text(r.best === null ? "-" : `${r.best.toFixed(0)}%`, cols[4].x + 3, y, { width: cols[4].w, lineBreak: false });
      doc.text(r.taken ? `${r.passed}/${r.taken}` : "-", cols[5].x + 3, y, { width: cols[5].w, lineBreak: false });
      doc.font("Body-Bold").fillColor(r.grade === "F" || r.grade === "E" ? "#a12626" : "#176b3a")
        .text(r.grade, cols[6].x + 3, y, { width: cols[6].w, lineBreak: false });
      doc.y = y + 20;
    });

    sheetSignatures(doc, "COURSE TEACHER");
    doc.font("Body").fontSize(7.5).fillColor(GREY).text(
      "Position is by average score across submitted tests and teacher-entered scores. Grade scale: A 70-100  B 60-69  C 50-59  D 40-49  E 30-39  F below 30.",
      50, doc.page.height - 40, { width: w - 100, align: "center" }
    );
    doc.end();
  } catch (error) {
    console.error("courseResultSheetPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the result sheet.", 500);
  }
}

export async function performanceSummaryPdf(req: AuthenticatedRequest, res: Response) {
  try {
    if (req.user!.role !== "ADMIN") return failure(res, "Access denied.", 403);
    const courses = await prisma.course.findMany({
      orderBy: { title: "asc" },
      include: { teacher: { select: { firstName: true, lastName: true } } }
    });
    const stats = [] as Array<{ title: string; teacher: string; st: Awaited<ReturnType<typeof courseStats>> }>;
    for (const c of courses) {
      stats.push({
        title: c.title,
        teacher: c.teacher ? `${c.teacher.firstName} ${c.teacher.lastName}` : "-",
        st: await courseStats(c.id)
      });
    }

    // top students overall
    const grouped = await prisma.testAttempt.groupBy({
      by: ["studentId"],
      where: { status: "SUBMITTED" },
      _avg: { percentage: true },
      _count: { _all: true }
    });
    const topRaw = grouped
      .filter((g) => g._avg.percentage !== null)
      .sort((a, b) => Number(b._avg.percentage) - Number(a._avg.percentage))
      .slice(0, 10);
    const names = await prisma.user.findMany({
      where: { id: { in: topRaw.map((g) => g.studentId) } },
      select: { id: true, firstName: true, lastName: true }
    });
    const nameOf = new Map(names.map((n) => [n.id, `${n.firstName} ${n.lastName}`.trim()]));

    const totalStudents = await prisma.studentProfile.count();
    const totalAttempts = stats.reduce((t, c) => t + c.st.totalAttempts, 0);
    const avgs = stats.filter((c) => c.st.classAvg !== null);
    const overallAvg = avgs.length ? avgs.reduce((t, c) => t + (c.st.classAvg as number), 0) / avgs.length : null;

    const doc = startPdf(res, "Performance_Summary");
    const w = doc.page.width;
    letterhead(doc, "Academy Performance Summary");
    doc.font("Body").fontSize(10).fillColor(GREY).text(`Date: ${fmtDate(new Date())}`, 50, 122);

    summaryBoxes(doc, 142, [
      ["STUDENTS", String(totalStudents)],
      ["COURSES", String(courses.length)],
      ["TESTS TAKEN", String(totalAttempts)],
      ["AVERAGE SCORE", overallAvg === null ? "-" : `${overallAvg.toFixed(1)}%`]
    ]);
    doc.y = 208;

    doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text("PERFORMANCE BY COURSE", 50, doc.y);
    doc.y += 8;
    const cols = [
      { t: "Course", x: 50, w: 170 },
      { t: "Teacher", x: 222, w: 110 },
      { t: "Enrolled", x: 334, w: 50 },
      { t: "Tests", x: 386, w: 40 },
      { t: "Average", x: 428, w: 58 },
      { t: "Pass rate", x: 488, w: 62 }
    ];
    function header() {
      const y = doc.y + 6;
      doc.rect(50, y - 3, 500, 18).fill(GREEN);
      doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
      cols.forEach((c) => doc.text(c.t, c.x + 3, y, { width: c.w, lineBreak: false }));
      doc.y = y + 22;
    }
    header();
    stats.forEach((c, i) => {
      if (doc.y > doc.page.height - 120) {
        doc.addPage();
        doc.y = 50;
        header();
      }
      const y = doc.y;
      if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
      doc.fillColor("#111111").font("Body").fontSize(9);
      doc.text(c.title, cols[0].x + 3, y, { width: cols[0].w - 6, height: 12, ellipsis: true, lineBreak: false });
      doc.text(c.teacher, cols[1].x + 3, y, { width: cols[1].w - 6, height: 12, ellipsis: true, lineBreak: false });
      doc.text(String(c.st.enrolled), cols[2].x + 3, y, { width: cols[2].w, lineBreak: false });
      doc.text(String(c.st.totalAttempts), cols[3].x + 3, y, { width: cols[3].w, lineBreak: false });
      doc.text(c.st.classAvg === null ? "-" : `${c.st.classAvg.toFixed(1)}%`, cols[4].x + 3, y, { width: cols[4].w, lineBreak: false });
      doc.text(c.st.passRate === null ? "-" : `${c.st.passRate.toFixed(0)}%`, cols[5].x + 3, y, { width: cols[5].w, lineBreak: false });
      doc.y = y + 20;
    });
    if (!stats.length) doc.font("Body").fontSize(10).fillColor(GREY).text("No courses yet.", 53, doc.y);

    if (doc.y > doc.page.height - 260) {
      doc.addPage();
      doc.y = 50;
    }
    doc.y += 14;
    doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text("TOP STUDENTS (OVERALL AVERAGE)", 50, doc.y);
    doc.y += 8;
    const y0 = doc.y + 6;
    doc.rect(50, y0 - 3, 500, 18).fill(GREEN);
    doc.fillColor("#ffffff").font("Body-Bold").fontSize(9)
      .text("Pos", 53, y0, { width: 36, lineBreak: false })
      .text("Student", 92, y0, { width: 260, lineBreak: false })
      .text("Tests", 380, y0, { width: 50, lineBreak: false })
      .text("Average", 450, y0, { width: 90, lineBreak: false });
    doc.y = y0 + 22;
    if (!topRaw.length) doc.font("Body").fontSize(10).fillColor(GREY).text("No submitted tests yet.", 53, doc.y);
    topRaw.forEach((g, i) => {
      const y = doc.y;
      if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
      doc.fillColor("#111111").font("Body").fontSize(9)
        .text(ordinal(i + 1), 53, y, { width: 36, lineBreak: false })
        .text(nameOf.get(g.studentId) || "-", 92, y, { width: 260, lineBreak: false })
        .text(String(g._count._all), 380, y, { width: 50, lineBreak: false })
        .text(`${Number(g._avg.percentage).toFixed(1)}%`, 450, y, { width: 90, lineBreak: false });
      doc.y = y + 20;
    });

    sheetSignatures(doc, "REGISTRAR");
    doc.end();
  } catch (error) {
    console.error("performanceSummaryPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the performance summary.", 500);
  }
}

/* =========================================================
   ADMISSION LETTER, SCHEME OF WORK, ACADEMIC CALENDAR
========================================================= */

function longDate(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Lagos" });
}

export async function admissionLetterPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const me = req.user!;
    const targetId = await resolveTargetUserId(req);
    if (!(await canViewStudent(req, targetId))) return failure(res, "Access denied.", 403);
    const user = await prisma.user.findUnique({
      where: { id: targetId },
      include: {
        studentProfile: { include: { level: true, class: true, admissionFee: { select: { status: true, paidAt: true } } } }
      }
    });
    if (!user || !user.studentProfile) return failure(res, "Student not found.", 404);
    const sp = user.studentProfile;
    if (me.role !== "ADMIN" && !["APPROVED", "ENROLLED", "GRADUATED"].includes(sp.status)) {
      return failure(res, "Your admission letter is available after your admission has been approved.", 403);
    }

    let matric: string | null = sp.matricNumber || null;
    if (!matric && ["APPROVED", "ENROLLED", "GRADUATED"].includes(sp.status)) {
      try {
        matric = await ensureMatricNumber(sp.id, { announce: false });
      } catch {
        /* optional */
      }
    }

    const now = new Date();
    const events = await prisma.calendarEvent.findMany({ orderBy: { startDate: "asc" } });
    const upcoming = events.filter((e) => e.startDate >= new Date(now.getTime() - 86400000));
    const resumption = upcoming.find((e) => e.type === "RESUMPTION") || null;
    const sessionName = resumption ? resumption.session : events.length ? events[events.length - 1].session : "";
    const fullName = `${user.firstName} ${user.lastName}`.trim();
    const ref = `MIA/ADM/${now.getFullYear()}/${sp.id.slice(-6).toUpperCase()}`;

    const doc = startPdf(res, `Admission_Letter_${fullName}`);
    const w = doc.page.width;
    const H = doc.page.height;
    const k = w / 1122; // scale of the designed artwork
    const CREAM = "#FDF9EC";
    const art = (name: string) => path.join(LETTER_DIR, name);

    // paper
    doc.rect(0, 0, w, H).fill(CREAM);
    const headerH = 305 * k;
    const titleH = 95 * k;
    const footerH = 362 * k;
    const footerY = H - footerH;
    try {
      doc.image(art("header.jpg"), 0, 0, { width: w });
      doc.image(art("title.jpg"), 0, headerH, { width: w });
      doc.image(art("footer.jpg"), 0, footerY, { width: w });
    } catch (e) {
      console.error("admission letter artwork missing:", e);
    }

    const L = 50;
    const R = w - 50;
    const W = R - L;
    let y = headerH + titleH + 6;

    // reference and date
    doc.font("Serif").fontSize(10.5).fillColor("#111111")
      .text(`Ref. No.: ${ref}`, L, y, { width: W / 2, lineBreak: false })
      .text(`Date: ${longDate(now)}`, L + W / 2, y, { width: W / 2, align: "right", lineBreak: false });
    y += 24;

    doc.font("Serif-Bold").fontSize(13).fillColor("#111111")
      .text(`Dear ${fullName},`, L, y, { width: W, lineBreak: false });
    y += 24;

    doc.font("Serif-Bold").fontSize(30).fillColor(GREEN)
      .text("Congratulations!", L, y, { width: W, align: "center", lineBreak: false });
    y += 38;
    doc.lineWidth(2).strokeColor(GOLD).moveTo(w / 2 - 90, y).lineTo(w / 2 + 90, y).stroke();
    y += 12;

    doc.font("Serif").fontSize(11.5).fillColor("#111111")
      .text("We are pleased to inform you that you have been officially admitted into", L, y, { width: W, align: "center", lineBreak: false });
    y += 17;
    const segs: Array<{ t: string; f: string; c: string }> = [
      { t: "Maknazul \u2019Irfan Academy", f: "Serif-Bold", c: GREEN },
      { t: sessionName ? " for the " : " for the new academic session.", f: "Serif", c: "#111111" }
    ];
    if (sessionName) segs.push({ t: `${sessionName} Academic Session.`, f: "Serif-Bold", c: "#111111" });
    doc.fontSize(11.5);
    const total = segs.reduce((t, g) => t + doc.font(g.f).widthOfString(g.t), 0);
    let sx = (w - total) / 2;
    segs.forEach((g) => {
      doc.font(g.f).fontSize(11.5).fillColor(g.c).text(g.t, sx, y, { lineBreak: false });
      sx += doc.widthOfString(g.t);
    });
    y += 30;

    // details box
    const rowsL: Array<[string, string]> = [
      ["Student’s Name", fullName],
      ["Email", user.email],
      ["Level / Class", [sp.level?.name, sp.class?.name].filter(Boolean).join(" / ") || "-"],
      ["Status", sp.status === "APPROVED" ? "Approved" : sp.status.charAt(0) + sp.status.slice(1).toLowerCase()]
    ];
    const rowsR: Array<[string, string]> = [
      ["Matric No.", matric || "To be issued"],
      ["Admission Fee", sp.admissionFee ? (sp.admissionFee.status === "PAID" ? "Paid" : sp.admissionFee.status) : "-"],
      ["Session", sessionName || "-"],
      ["Resumption", resumption ? longDate(resumption.startDate) : "As announced"]
    ];
    const rowGap = 19;
    const boxH = 16 + rowGap * 4;
    doc.roundedRect(L, y, W, boxH, 12).lineWidth(1.5).fillAndStroke("#FBF6DF", GREEN);
    doc.lineWidth(1).strokeColor(GREEN).moveTo(L + W * 0.52, y + 8).lineTo(L + W * 0.52, y + boxH - 8).stroke();
    const colL = L + 14;
    const colR = L + W * 0.52 + 14;
    const field = (label: string, value: string, x: number, yy: number, labelW: number, valW: number) => {
      doc.font("Serif-Bold").fontSize(9.5).fillColor("#111111").text(label, x, yy, { width: labelW, lineBreak: false });
      doc.text(":", x + labelW, yy, { width: 8, lineBreak: false });
      doc.font("Serif").fontSize(9.5).fillColor("#111111")
        .text(value || "-", x + labelW + 12, yy, { width: valW, height: 12, ellipsis: true, lineBreak: false });
    };
    rowsL.forEach(([k, v], i) => field(k, v, colL, y + 10 + i * rowGap, 78, 140));
    rowsR.forEach(([k, v], i) => field(k, v, colR, y + 10 + i * rowGap, 76, 110));
    y += boxH + 12;

    doc.font("Serif").fontSize(10.5).fillColor("#111111")
      .text("Please log in to your student portal to access your courses, live classes, lectures and tests. Kindly read and observe the following:", L, y, { width: W, align: "justify", lineGap: 1.5 });
    y = doc.y + 5;
    [
      "Attend live classes and complete your lectures and tests on time.",
      "Pay all course fees through the official portal and keep your receipts.",
      "Keep your login details private. Do not share your password.",
      "Conduct yourself with good Islamic manners (adab) towards teachers and fellow students.",
      "Check your notifications and the academic calendar regularly."
    ].forEach((r, i) => {
      doc.font("Serif").fontSize(10).fillColor("#111111").text(`${i + 1}.  ${r}`, L + 12, y, { width: W - 20, lineGap: 1 });
      y = doc.y + 2.5;
    });
    y += 4;
    doc.font("Serif").fontSize(10.5).fillColor("#111111")
      .text("We congratulate you and pray that Allah grants you beneficial knowledge. Welcome to the Maknazul ’Irfan family.", L, y, { width: W, align: "justify", lineGap: 1.5 });

    // principal's signature, stamp and verification code
    try {
      if (true) {
        principalSign(doc, 40, footerY + 28, 130, 46);
      }
    } catch {
      /* optional */
    }
    doc.lineWidth(1).strokeColor("#222222").moveTo(26, footerY + 76).lineTo(272, footerY + 76).stroke();
    drawStamp(doc, 340, footerY + 84, 46);
    doc.font("Serif-Bold").fontSize(10.5).fillColor("#111111")
      .text("Ustadh Abdul Qadir Adeshina Shittu", 26, footerY + 81, { width: 262, lineBreak: false });
    doc.font("Serif").fontSize(10).fillColor("#111111").text("Registrar", 26, footerY + 96, { width: 262, lineBreak: false });
    doc.font("Serif-Bold").fontSize(10).fillColor(GREEN).text("Maknazul ’Irfan Academy", 26, footerY + 109, { width: 262, lineBreak: false });
    drawQr(doc, `MAKNAZUL IRFAN ADMISSION|${ref}|${fullName}`, 448, footerY + 44, 62);
    doc.font("Body").fontSize(6.5).fillColor(GREY).text(ref, 430, footerY + 110, { width: 98, align: "center", lineBreak: false });
    doc.end();
  } catch (error) {
    console.error("admissionLetterPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the admission letter.", 500);
  }
}

export async function schemePdf(req: AuthenticatedRequest, res: Response) {
  try {
    const course = await prisma.course.findUnique({
      where: { id: req.params.courseId },
      include: { teacher: { select: { firstName: true, lastName: true } } }
    });
    if (!course) return failure(res, "Course not found.", 404);
    const items = await prisma.schemeItem.findMany({
      where: { courseId: course.id },
      orderBy: [{ week: "asc" }, { createdAt: "asc" }]
    });
    const doc = startPdf(res, `Scheme_of_Work_${course.title}`);
    const w = doc.page.width;
    letterhead(doc, "Scheme of Work");
    doc.font("Serif-Bold").fontSize(17).fillColor("#111111").text(course.title, 50, 122, { width: w - 100 });
    doc.font("Body").fontSize(10).fillColor(GREY).text(
      `Teacher: ${course.teacher ? `${course.teacher.firstName} ${course.teacher.lastName}` : "-"}     Date: ${fmtDate(new Date())}`,
      50, doc.y + 2, { width: w - 100 }
    );
    doc.y += 14;

    const cols = [
      { t: "Week", x: 50, w: 40 },
      { t: "Topic", x: 92, w: 150 },
      { t: "Objectives", x: 244, w: 160 },
      { t: "Activities", x: 406, w: 144 }
    ];
    function header() {
      const y = doc.y;
      doc.rect(50, y - 3, 500, 18).fill(GREEN);
      doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
      cols.forEach((c) => doc.text(c.t, c.x + 3, y, { width: c.w, lineBreak: false }));
      doc.y = y + 22;
    }
    header();
    if (!items.length) doc.font("Body").fontSize(10).fillColor(GREY).text("No scheme of work has been entered yet.", 53, doc.y);
    items.forEach((it, i) => {
      doc.font("Body").fontSize(9);
      const vals = [String(it.week), it.topic, it.objectives || "-", it.activities || "-"];
      const hts = vals.map((v, k) => doc.heightOfString(v, { width: cols[k].w - 6 }));
      const rh = Math.max(...hts) + 8;
      if (doc.y + rh > doc.page.height - 70) {
        doc.addPage();
        doc.y = 50;
        header();
      }
      const y = doc.y;
      if (i % 2 === 0) doc.rect(50, y - 3, 500, rh).fill("#f3f7f5");
      doc.fillColor("#111111");
      vals.forEach((v, k) => doc.font(k === 0 ? "Body-Bold" : "Body").fontSize(9).text(v, cols[k].x + 3, y, { width: cols[k].w - 6 }));
      doc.y = y + rh;
    });
    doc.end();
  } catch (error) {
    console.error("schemePdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the scheme of work.", 500);
  }
}

export async function calendarPdf(_req: AuthenticatedRequest, res: Response) {
  try {
    const events = await prisma.calendarEvent.findMany({ orderBy: { startDate: "asc" } });
    const doc = startPdf(res, "Academic_Calendar");
    const w = doc.page.width;
    letterhead(doc, "Academic Calendar");
    const sessions = Array.from(new Set(events.map((e) => e.session)));
    if (!sessions.length) doc.font("Body").fontSize(11).fillColor(GREY).text("No calendar events have been added yet.", 50, 130);
    const cols = [
      { t: "Date", x: 50, w: 150 },
      { t: "Event", x: 202, w: 200 },
      { t: "Type", x: 404, w: 146 }
    ];
    sessions.forEach((sess) => {
      if (doc.y > doc.page.height - 140) {
        doc.addPage();
        doc.y = 50;
      }
      doc.font("Serif-Bold").fontSize(14).fillColor(GREEN).text(`${sess} Academic Session`, 50, doc.y + 4, { width: w - 100 });
      doc.y += 6;
      const hy = doc.y;
      doc.rect(50, hy - 3, 500, 18).fill(GREEN);
      doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
      cols.forEach((c) => doc.text(c.t, c.x + 3, hy, { width: c.w, lineBreak: false }));
      doc.y = hy + 22;
      events.filter((e) => e.session === sess).forEach((e, i) => {
        const date = e.endDate && e.endDate.getTime() !== e.startDate.getTime()
          ? `${fmtDate(e.startDate)} - ${fmtDate(e.endDate)}`
          : fmtDate(e.startDate);
        const title = e.term ? `${e.title} (${e.term})` : e.title;
        doc.font("Body").fontSize(9);
        const rh = Math.max(doc.heightOfString(date, { width: cols[0].w - 6 }), doc.heightOfString(title, { width: cols[1].w - 6 })) + 8;
        if (doc.y + rh > doc.page.height - 60) {
          doc.addPage();
          doc.y = 50;
        }
        const y = doc.y;
        if (i % 2 === 0) doc.rect(50, y - 3, 500, rh).fill("#f3f7f5");
        doc.fillColor("#111111").font("Body").fontSize(9)
          .text(date, cols[0].x + 3, y, { width: cols[0].w - 6 })
          .text(title, cols[1].x + 3, y, { width: cols[1].w - 6 });
        doc.font("Body-Bold").fillColor(GREEN).text(e.type.charAt(0) + e.type.slice(1).toLowerCase(), cols[2].x + 3, y, { width: cols[2].w - 6 });
        doc.y = y + rh;
      });
      doc.y += 10;
    });
    doc.end();
  } catch (error) {
    console.error("calendarPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the calendar.", 500);
  }
}

/* =========================================================
   EXAM DOCKET
========================================================= */

export async function examDocketPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const targetId = await resolveTargetUserId(req);
    if (!(await canViewStudent(req, targetId))) return failure(res, "Access denied.", 403);
    const sessionId = String(req.query.sessionId || "");
    const user = await prisma.user.findUnique({
      where: { id: targetId },
      include: { studentProfile: { include: { level: true, class: true } } }
    });
    if (!user || !user.studentProfile) return failure(res, "Student not found.", 404);
    const sp = user.studentProfile;
    const reg = await prisma.examRegistration.findFirst({
      where: {
        studentId: sp.id,
        status: "PAID",
        submittedAt: { not: null },
        ...(sessionId ? { examSessionId: sessionId } : {})
      },
      orderBy: { submittedAt: "desc" },
      include: {
        examSession: true,
        courses: { include: { course: { include: { teacher: { select: { firstName: true, lastName: true } } } } } }
      }
    });
    if (!reg) return failure(res, "No completed exam registration was found. Pay the exam fee and register your subjects first.", 404);

    const fullName = `${user.firstName} ${user.lastName}`.trim();
    const doc = startPdf(res, `Exam_Docket_${fullName}`);
    const w = doc.page.width;
    letterhead(doc, "Examination Docket");

    const photo = photoBuffer(user.avatar);
    const px = w - 150;
    doc.rect(px, 122, 100, 120).lineWidth(1).strokeColor(GREEN).stroke();
    if (photo) {
      try {
        doc.image(photo, px + 2, 124, { fit: [96, 116], align: "center", valign: "center" });
      } catch (e) {
        console.error("docket photo error:", e);
      }
    } else {
      doc.font("Body").fontSize(8).fillColor(GREY).text("PASTE PASSPORT PHOTO", px, 176, { width: 100, align: "center" });
    }

    doc.font("Serif-Bold").fontSize(16).fillColor("#111111").text(reg.examSession.title, 50, 124, { width: w - 220 });
    doc.font("Body").fontSize(10).fillColor(GREY).text(
      `${reg.examSession.session} session${reg.examSession.term ? ` - ${reg.examSession.term}` : ""}`,
      50, doc.y + 2, { width: w - 220 }
    );
    doc.y += 12;
    row(doc, "Name", fullName);
    row(doc, "Student ID number", sp.matricNumber || "-");
    row(doc, "Exam number", reg.examNumber || "-");
    row(doc, "Level / Class", [sp.level?.name, sp.class?.name].filter(Boolean).join(" / ") || "-");
    row(doc, "Fee status", "Paid");
    if (doc.y < 252) doc.y = 252;

    doc.moveDown(0.6);
    doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text("REGISTERED SUBJECTS", 50, doc.y);
    doc.y += 8;
    const cols = [
      { t: "No", x: 50, w: 36 },
      { t: "Subject", x: 88, w: 280 },
      { t: "Teacher", x: 370, w: 180 }
    ];
    let y0 = doc.y;
    doc.rect(50, y0 - 3, 500, 18).fill(GREEN);
    doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
    cols.forEach((c) => doc.text(c.t, c.x + 3, y0, { width: c.w, lineBreak: false }));
    doc.y = y0 + 22;
    reg.courses.forEach((c, i) => {
      if (doc.y > doc.page.height - 260) {
        doc.addPage();
        doc.y = 60;
      }
      const y = doc.y;
      if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
      const t = c.course.teacher ? `${c.course.teacher.firstName} ${c.course.teacher.lastName}` : "-";
      doc.fillColor("#111111").font("Body").fontSize(9.5)
        .text(String(i + 1), cols[0].x + 3, y, { width: cols[0].w, lineBreak: false })
        .text(c.course.title, cols[1].x + 3, y, { width: cols[1].w - 6, height: 13, ellipsis: true, lineBreak: false })
        .text(t, cols[2].x + 3, y, { width: cols[2].w - 6, height: 13, ellipsis: true, lineBreak: false });
      doc.y = y + 20;
    });

    doc.moveDown(0.8);
    doc.font("Body-Bold").fontSize(10).fillColor(GREEN).text("INSTRUCTIONS", 50, doc.y);
    doc.moveDown(0.3);
    [
      "You may attempt only the subjects listed on this docket.",
      "Log in to your student portal and start each exam within its available time.",
      "Keep your login private. Malpractice leads to disqualification.",
      "Present this docket (printed or on your phone) whenever you are asked."
    ].forEach((r, i) => {
      doc.font("Body").fontSize(9.5).fillColor("#111111").text(`${i + 1}.  ${r}`, 60, doc.y, { width: w - 120, lineGap: 2 });
      doc.moveDown(0.2);
    });

    const h = doc.page.height;
    const sy = Math.max(doc.y + 40, h - 170);
    drawStamp(doc, w / 2, sy, 48);
    try {
      if (fs.existsSync(SIGNATURE_PATH)) doc.image(SIGNATURE_PATH, 70, sy - 38, { fit: [110, 38] });
    } catch {
      /* optional */
    }
    doc.lineWidth(0.8).strokeColor(GREEN).moveTo(60, sy + 2).lineTo(210, sy + 2).stroke();
    doc.font("Body-Bold").fontSize(9).fillColor(GREY).text("EXAMINATIONS OFFICER", 60, sy + 6, { width: 150, lineBreak: false });
    drawQr(doc, `MAKNAZUL IRFAN EXAM DOCKET|${reg.examNumber}|${fullName}`, w - 130, sy - 34, 66);
    drawBarcode(doc, reg.examNumber || "EXAM", 50, h - 82, 200, 28);
    doc.end();
  } catch (error) {
    console.error("examDocketPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the exam docket.", 500);
  }
}

/* =========================================================
   ID CARD
========================================================= */

async function loadIdCard(req: AuthenticatedRequest) {
  const targetId = await resolveTargetUserId(req);
  if (!(await canViewStudent(req, targetId))) return { error: "Access denied.", code: 403 } as const;

  const user = await prisma.user.findUnique({
    where: { id: targetId },
    include: {
      studentProfile: {
        include: {
          level: { select: { name: true } },
          class: { select: { name: true } }
        }
      },
      teacherProfile: true
    }
  });
  if (!user) return { error: "User not found.", code: 404 } as const;

  const prefix = user.role === "TEACHER" ? "T" : user.role === "ADMIN" ? "A" : "S";
  const digest = crypto.createHash("sha1").update(user.id).digest("hex");
  const serial = String(parseInt(digest.slice(0, 8), 16) % 10000).padStart(4, "0");
  const year = new Date(user.createdAt).getFullYear();
  const sp: any = user.studentProfile;
  const tp: any = user.teacherProfile;
  let matric: string | null = sp?.matricNumber || null;
  if (!matric && sp && ["APPROVED", "ENROLLED", "GRADUATED"].includes(sp.status)) {
    try {
      matric = await ensureMatricNumber(sp.id, { announce: false });
    } catch {
      /* optional */
    }
  }

  const title =
    user.role === "TEACHER"
      ? "TEACHER IDENTITY CARD"
      : user.role === "ADMIN"
      ? "STAFF IDENTITY CARD"
      : "STUDENT IDENTITY CARD";

  const shortDate = (d: Date | null | undefined) =>
    d ? new Date(d).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-";
  const now = new Date();
  const validYear = now.getMonth() > 5 || (now.getMonth() === 5 && now.getDate() > 30) ? now.getFullYear() + 1 : now.getFullYear();
  const validUntil = `30 Jun ${validYear}`;

  const details: Array<[string, string]> = [];
  if (user.role === "STUDENT") {
    details.push(["LEVEL", sp?.level?.name || "-"]);
    details.push(["PROGRAM", sp?.class?.name || "General Islamic & Arabic Studies"]);
    details.push(["DOB", shortDate(sp?.dateOfBirth)]);
    details.push(["BLOOD GP", sp?.bloodGroup || "-"]);
  } else if (user.role === "TEACHER") {
    details.push(["SPECIALIZATION", tp?.specialization || "-"]);
    details.push(["QUALIFICATION", tp?.qualification || "-"]);
    details.push(["EMAIL", user.email]);
  } else {
    details.push(["POSITION", "Administrator"]);
    details.push(["EMAIL", user.email]);
  }
  details.push(["VALID UNTIL", validUntil]);

  return {
    user,
    card: {
      userId: user.id,
      name: `${user.firstName} ${user.lastName}`,
      role: user.role,
      title,
      idLabel: user.role === "STUDENT" ? "STUDENT ID NO" : "STAFF ID",
      idNumber: user.role === "STUDENT" ? (matric || "PENDING APPROVAL") : `MIA-${prefix}-${year}-${serial}`,
      details,
      issued: fmtDate(user.createdAt)
    }
  } as const;
}

export async function idCardJson(req: AuthenticatedRequest, res: Response) {
  try {
    const result = await loadIdCard(req);
    if ("error" in result) return failure(res, result.error, result.code);
    return res.json({ success: true, card: result.card });
  } catch (error) {
    console.error("idCardJson error:", error);
    return failure(res, "Unable to load the ID card.", 500);
  }
}

export async function idCardPdf(req: AuthenticatedRequest, res: Response) {
  try {
    const result = await loadIdCard(req);
    if ("error" in result) return failure(res, result.error, result.code);
    const { user, card } = result;

    const doc = startPdf(res, `ID_Card_${card.name}`);
    const pw = doc.page.width;
    const CW = 480;
    const CH = 300;
    const x = (pw - CW) / 2;
    const DARK = "#0c4a2e";

    doc.font("Body").fontSize(8).fillColor(GREY)
      .text("Identity card - print and cut along the outline. Front on top, back below.", 50, 34, {
        width: pw - 100,
        align: "center"
      });

    function frame(cy: number) {
      doc.roundedRect(x, cy, CW, CH, 12).fill(CREAM);
    }
    function borders(cy: number) {
      doc.lineWidth(2).strokeColor(DARK).roundedRect(x, cy, CW, CH, 12).stroke();
      doc.lineWidth(0.8).strokeColor(GOLD).roundedRect(x + 5, cy + 5, CW - 10, CH - 10, 9).stroke();
    }
    function watermark(cy: number) {
      try {
        if (fs.existsSync(LOGO_PATH)) {
          doc.save();
          doc.opacity(0.08);
          doc.image(LOGO_PATH, x + CW / 2 - 90, cy + 80, { fit: [180, 180] });
          doc.restore();
        }
      } catch {
        /* optional */
      }
    }
    function hologram(hx: number, hy: number, hw: number, text: string) {
      const g = doc.linearGradient(hx, hy, hx + hw, hy + 24);
      g.stop(0, "#dfe8f1").stop(0.3, "#c9f1e1").stop(0.55, "#f2dcf6").stop(0.8, "#fbefc4").stop(1, "#d3e4f4");
      doc.roundedRect(hx, hy, hw, 24, 4).fill(g);
      doc.lineWidth(0.5).strokeColor("#9aa7b3").roundedRect(hx, hy, hw, 24, 4).stroke();
      doc.fillColor("#4b5563").font("Body-Bold").fontSize(5.2)
        .text(text, hx + 2, hy + 9, { width: hw - 4, align: "center", lineBreak: false });
    }

    /* ---------------- FRONT ---------------- */
    const fy = 62;
    frame(fy);
    doc.save();
    doc.roundedRect(x, fy, CW, CH, 12).clip();
    doc.rect(x, fy, CW, 80).fill(DARK);
    doc.restore();
    watermark(fy);
    borders(fy);

    doc.fillColor("#ffffff").font("Serif-Bold").fontSize(21)
      .text("MAKNAZUL IRFAN ACADEMY", x, fy + 17, { width: CW, align: "center", lineBreak: false });
    doc.fillColor("#e6c85a").font("Serif-Bold").fontSize(13)
      .text(card.title, x, fy + 48, { width: CW, align: "center", lineBreak: false });

    // photo
    const px = x + 22;
    const py = fy + 94;
    const PW = 104;
    const PH = 124;
    const photo = photoBuffer(user.avatar);
    doc.rect(px, py, PW, PH).fill("#ffffff");
    if (photo) {
      try {
        doc.image(photo, px, py, { fit: [PW, PH], align: "center", valign: "center" });
      } catch (e) {
        console.error("photo error:", e);
      }
    } else {
      const initials = `${user.firstName[0] || ""}${user.lastName[0] || ""}`.toUpperCase();
      doc.fillColor(DARK).font("Serif-Bold").fontSize(36)
        .text(initials, px, py + 40, { width: PW, align: "center", lineBreak: false });
    }
    doc.lineWidth(2).strokeColor(GOLD).rect(px, py, PW, PH).stroke();
    doc.lineWidth(0.6).strokeColor(GOLD).rect(px + 3, py + 3, PW - 6, PH - 6).stroke();

    // fields
    const lx = x + 146;
    const vx = x + 232;
    const vw = CW - 232 - 18;
    let ty = fy + 92;
    function row(label: string, value: string, big = false) {
      doc.font("Body-Bold").fontSize(8.5).fillColor("#222222")
        .text(`${label}:`, lx, ty + (big ? 4 : 1), { width: 84, lineBreak: false });
      doc.font(big ? "Serif-Bold" : "Body-Bold").fontSize(big ? 16 : 10).fillColor("#0b0b0b")
        .text(value, vx, ty, { width: vw, height: big ? 20 : 13, ellipsis: true, lineBreak: false });
      ty += big ? 25 : 18;
    }
    row("FULL NAME", card.name, true);
    row(card.idLabel, card.idNumber);
    card.details.slice(0, 5).forEach(([l, v]) => row(l, v));

    // holograms
    hologram(x + 22, fy + 238, 110, "KNOWLEDGE \u2022 FAITH \u2022 EXCELLENCE");
    hologram(x + 140, fy + 238, 96, "FAITH \u2022 EXCELLENCE");
    doc.fillColor("#222222").font("Body-Bold").fontSize(6.5)
      .text("UNIQUE NUMBER", x + 22, fy + 266, { width: 110, align: "center", lineBreak: false });

    // principal signature
    try {
      if (true) {
        principalSign(doc, x + 276, fy + 222, 110, 38);
      }
    } catch {
      /* optional */
    }
    doc.lineWidth(0.6).strokeColor("#555555").moveTo(x + 268, fy + 264).lineTo(x + 398, fy + 264).stroke();
    doc.fillColor("#222222").font("Body-Bold").fontSize(6.5)
      .text("PRINCIPAL'S SIGNATURE", x + 268, fy + 268, { width: 130, align: "center", lineBreak: false });

    // gold shield
    const sx = x + CW - 52;
    const sy = fy + 236;
    doc.save();
    doc.moveTo(sx, sy).lineTo(sx + 28, sy).lineTo(sx + 28, sy + 18)
      .bezierCurveTo(sx + 28, sy + 28, sx + 14, sy + 34, sx + 14, sy + 36)
      .bezierCurveTo(sx + 14, sy + 34, sx, sy + 28, sx, sy + 18)
      .closePath().fillAndStroke(GOLD, DARK);
    doc.lineWidth(2).strokeColor("#ffffff").moveTo(sx + 8, sy + 16).lineTo(sx + 13, sy + 22).lineTo(sx + 21, sy + 10).stroke();
    doc.restore();

    /* ---------------- BACK ---------------- */
    const by = fy + CH + 46;
    frame(by);
    doc.save();
    doc.roundedRect(x, by, CW, CH, 12).clip();
    doc.rect(x, by, CW, 62).fill(DARK);
    doc.restore();
    watermark(by);
    borders(by);

    try {
      if (fs.existsSync(LOGO_PATH)) {
        doc.circle(x + CW / 2, by + 34, 27).fill("#ffffff");
        doc.image(LOGO_PATH, x + CW / 2 - 23, by + 11, { fit: [46, 46] });
      }
    } catch {
      /* optional */
    }
    doc.fillColor(DARK).font("Serif-Bold").fontSize(20)
      .text("MAKNAZUL IRFAN ACADEMY", x, by + 74, { width: CW, align: "center", lineBreak: false });

    const site = baseUrl(req).replace(/^https?:\/\//, "");
    doc.fillColor("#222222").font("Body").fontSize(8.5);
    doc.text(`Web: ${site}`, x + 22, by + 106, { width: 230, lineBreak: false });
    doc.text("Address: Online Campus & Registered Offices", x + 22, by + 120, { width: 230, lineBreak: false });
    doc.text(`Email: ${ACADEMY_EMAIL}`, x + 262, by + 106, { width: 200, lineBreak: false });
    doc.text(`Phone: ${ACADEMY_PHONE}`, x + 262, by + 120, { width: 200, lineBreak: false });

    doc.fillColor("#444444").font("Body").fontSize(6.8)
      .text(
        "THIS CARD IS THE PROPERTY OF MAKNAZUL IRFAN ACADEMY. IT IS NON-TRANSFERABLE AND MUST BE " +
        "PRESENTED UPON REQUEST. IF FOUND, PLEASE RETURN IT TO THE ADDRESS ABOVE.",
        x + 22, by + 142, { width: CW - 44, align: "center", lineGap: 1.5 }
      );

    doc.fillColor("#111111").font("Body-Bold").fontSize(9)
      .text("Emergency Contacts:", x + 22, by + 180, { width: 100, lineBreak: false });
    doc.lineWidth(0.6).strokeColor("#444444").moveTo(x + 124, by + 190).lineTo(x + 300, by + 190).stroke();

    drawBarcode(doc, card.idNumber, x + 22, by + 206, 250, 36);
    doc.fillColor(GREY).font("Body").fontSize(7)
      .text("Library & Campus Access", x + 22, by + 268, { width: 250, align: "center", lineBreak: false });

    drawQr(
      doc,
      [
        "MAKNAZUL IRFAN ACADEMY",
        card.title,
        `ID: ${card.idNumber}`,
        `Name: ${card.name}`,
        `Role: ${card.role}`,
        `Issued: ${card.issued}`,
        `Web: ${baseUrl(req)}`
      ].join("\n"),
      x + CW - 22 - 80,
      by + 196,
      80
    );

    doc.fillColor(DARK).font("Serif-Bold").fontSize(9.5)
      .text("EMBARK ON YOUR PATH TO ILLUMINATION & EXCELLENCE.", x - 20, by + CH + 14, { width: CW + 40, align: "center", lineBreak: false });

    doc.end();
  } catch (error) {
    console.error("idCardPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the ID card PDF.", 500);
  }
}


/* =========================================================
   ADMISSION RECEIPT FOR SIGN-UP (public: the payment reference is the key)
========================================================= */
export async function registrationReceiptPdf(req: any, res: Response) {
  try {
    const reference = String(req.params.reference || "");
    const regPay = await prisma.registrationPayment.findUnique({ where: { reference } });
    if (!regPay) return failure(res, "Payment not found.", 404);
    if (regPay.status !== "PAID") return failure(res, "A receipt is only available for paid fees.", 400);
    return renderReceipt(res, {
      reference: regPay.reference,
      name: regPay.email,
      email: regPay.email,
      purpose: "Admission Fee",
      method: "PAYSTACK",
      amount: Number(regPay.amount),
      currency: "NGN",
      paidAt: regPay.updatedAt || regPay.createdAt
    });
  } catch (error) {
    console.error("registrationReceiptPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the receipt.", 500);
  }
}

/* =========================================================
   FINANCE REPORT (admin): quarterly fees collected, paid and owing
========================================================= */
export async function financeReportPdf(req: AuthenticatedRequest, res: Response) {
  try {
    if (!["ADMIN", "BURSAR"].includes(req.user!.role)) return failure(res, "Access denied.", 403);
    const period = periodInfo(String(req.query.period || currentPeriod().period));
    const naira = (n: number) => "N" + Math.round(n).toLocaleString("en-NG");

    const students = await prisma.studentProfile.findMany({
      where: { status: { in: ["APPROVED", "ENROLLED"] } },
      select: {
        matricNumber: true,
        user: { select: { firstName: true, lastName: true } },
        level: { select: { name: true } },
        termFees: { where: { period: period.period } }
      },
      orderBy: { createdAt: "asc" }
    });

    type Row = { name: string; id: string; level: string; amount: number; paid: boolean; method: string; date: Date | null };
    const rows: Row[] = [];
    for (const s of students) {
      const amount = feeForLevel(s.level?.name);
      if (amount === null) continue;
      const f = s.termFees[0];
      const paid = f?.status === "PAID";
      rows.push({
        name: `${s.user.firstName} ${s.user.lastName}`.trim(),
        id: s.matricNumber || "-",
        level: s.level?.name || "-",
        amount: paid ? Number(f!.amount) : amount,
        paid,
        method: paid ? String(f!.provider).replace("_", " ") : "",
        date: paid ? f!.paidAt || null : null
      });
    }
    const paidRows = rows.filter((r) => r.paid);
    const owingRows = rows.filter((r) => !r.paid);
    const collected = paidRows.reduce((t, r) => t + r.amount, 0);
    const outstanding = owingRows.reduce((t, r) => t + r.amount, 0);
    const rate = rows.length ? Math.round((paidRows.length / rows.length) * 100) : 0;

    const levels = new Map<string, { n: number; paid: number; got: number; owe: number }>();
    rows.forEach((r) => {
      const l = levels.get(r.level) || { n: 0, paid: 0, got: 0, owe: 0 };
      l.n += 1;
      if (r.paid) { l.paid += 1; l.got += r.amount; } else l.owe += r.amount;
      levels.set(r.level, l);
    });

    const history = await prisma.termFee.groupBy({
      by: ["period"],
      where: { status: "PAID" },
      _sum: { amount: true },
      _count: { _all: true },
      orderBy: { period: "desc" },
      take: 8
    });

    const doc = startPdf(res, `Finance_Report_${period.period}`);
    letterhead(doc, "Quarterly Fees Finance Report");
    doc.font("Body").fontSize(10).fillColor(GREY).text(`${period.label}   |   Prepared: ${fmtDate(new Date())}`, 50, 122);

    summaryBoxes(doc, 142, [
      ["EXPECTED", naira(collected + outstanding)],
      ["COLLECTED", naira(collected)],
      ["OUTSTANDING", naira(outstanding)],
      ["PAID", `${paidRows.length}/${rows.length} (${rate}%)`]
    ]);
    doc.y = 208;

    type Col = { t: string; x: number; w: number };
    function table(title: string, cols: Col[], data: string[][], empty: string) {
      if (doc.y > doc.page.height - 140) { doc.addPage(); doc.y = 50; }
      doc.font("Body-Bold").fontSize(11).fillColor(GREEN).text(title, 50, doc.y);
      doc.y += 8;
      const head = () => {
        const y = doc.y + 6;
        doc.rect(50, y - 3, 500, 18).fill(GREEN);
        doc.fillColor("#ffffff").font("Body-Bold").fontSize(9);
        cols.forEach((c) => doc.text(c.t, c.x + 3, y, { width: c.w, lineBreak: false }));
        doc.y = y + 22;
      };
      head();
      if (!data.length) doc.font("Body").fontSize(10).fillColor(GREY).text(empty, 53, doc.y);
      data.forEach((r, i) => {
        if (doc.y > doc.page.height - 90) { doc.addPage(); doc.y = 50; head(); }
        const y = doc.y;
        if (i % 2 === 0) doc.rect(50, y - 3, 500, 18).fill("#f3f7f5");
        doc.fillColor("#111111").font("Body").fontSize(9);
        r.forEach((v, k) => doc.text(v, cols[k].x + 3, y, { width: cols[k].w - 6, height: 12, ellipsis: true, lineBreak: false }));
        doc.y = y + 20;
      });
      doc.y += 12;
    }

    table(
      "FEES PER QUARTER (ALL PAYMENTS RECEIVED)",
      [{ t: "Quarter", x: 50, w: 200 }, { t: "Payments", x: 252, w: 100 }, { t: "Total collected", x: 354, w: 196 }],
      history.map((h) => [periodInfo(h.period).label, String(h._count._all), naira(Number(h._sum.amount || 0))]),
      "No fees paid yet."
    );

    table(
      `BY LEVEL - ${period.label.toUpperCase()}`,
      [
        { t: "Level", x: 50, w: 150 }, { t: "Students", x: 202, w: 55 }, { t: "Paid", x: 259, w: 45 },
        { t: "Owing", x: 306, w: 45 }, { t: "Collected", x: 353, w: 100 }, { t: "Outstanding", x: 455, w: 95 }
      ],
      Array.from(levels.entries()).map(([k, v]) => [k, String(v.n), String(v.paid), String(v.n - v.paid), naira(v.got), naira(v.owe)]),
      "No students with a fee level yet."
    );

    table(
      "STUDENTS WHO HAVE PAID",
      [
        { t: "Student", x: 50, w: 165 }, { t: "ID number", x: 217, w: 90 }, { t: "Level", x: 309, w: 100 },
        { t: "Amount", x: 411, w: 70 }, { t: "Method / date", x: 483, w: 67 }
      ],
      paidRows.map((r) => [r.name, r.id, r.level, naira(r.amount), `${r.method.slice(0, 4)} ${r.date ? new Date(r.date).toLocaleDateString("en-GB") : ""}`]),
      "Nobody has paid for this quarter yet."
    );

    table(
      "STUDENTS WHO OWE",
      [
        { t: "Student", x: 50, w: 190 }, { t: "ID number", x: 242, w: 100 },
        { t: "Level", x: 344, w: 110 }, { t: "Amount owed", x: 456, w: 94 }
      ],
      owingRows.map((r) => [r.name, r.id, r.level, naira(r.amount)]),
      "Everyone has paid for this quarter."
    );

    sheetSignatures(doc, "ADMINISTRATOR");
    doc.end();
  } catch (error) {
    console.error("financeReportPdf error:", error);
    if (!res.headersSent) failure(res, "Unable to create the finance report.", 500);
  }
}


/* Builds the admission letter as a PDF in memory (used to e-mail it after approval). */
export async function admissionLetterBuffer(userId: string): Promise<Buffer | null> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Writable } = require("stream");
  const chunks: Buffer[] = [];
  let failed = false;
  const fakeRes: any = new Writable({
    write(chunk: any, _enc: any, cb: any) {
      chunks.push(Buffer.from(chunk));
      cb();
    }
  });
  fakeRes.headersSent = false;
  fakeRes.setHeader = () => fakeRes;
  fakeRes.status = () => fakeRes;
  fakeRes.json = () => {
    failed = true;
    fakeRes.end();
    return fakeRes;
  };
  const done = new Promise<void>((resolve) => fakeRes.on("finish", () => resolve()));
  const fakeReq: any = { query: { userId }, params: {}, user: { id: userId, role: "ADMIN" } };
  await admissionLetterPdf(fakeReq, fakeRes);
  await Promise.race([done, new Promise<void>((r) => setTimeout(r, 20000))]);
  if (failed || !chunks.length) return null;
  return Buffer.concat(chunks);
}

/* =========================================================
   REPORT CARD AS A FILE (used to e-mail report cards to parents)
   Runs the normal report card builder against an in-memory response.
========================================================= */
export async function reportCardBuffer(studentUserId: string, viewer: any): Promise<Buffer | null> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PassThrough } = require("stream");
  return new Promise<Buffer | null>((resolve) => {
    const chunks: Buffer[] = [];
    const sink: any = new PassThrough();
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolve(v); } };
    sink.setHeader = () => sink;
    sink.status = () => sink;
    sink.json = () => { finish(null); return sink; };
    sink.on("data", (c: Buffer) => chunks.push(c));
    sink.on("end", () => finish(Buffer.concat(chunks)));
    sink.on("error", () => finish(null));
    const fakeReq: any = { user: viewer, query: { userId: studentUserId }, params: {}, body: {}, headers: {} };
    reportCardPdf(fakeReq, sink).catch(() => finish(null));
    setTimeout(() => finish(null), 45000);
  });
}
