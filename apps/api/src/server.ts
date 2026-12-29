import "dotenv/config";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import path from "path";

import { env } from "./config/env";
import { prisma } from "./config/prisma";

import authRoutes from "./routes/auth.routes";
import adminRoutes from "./routes/admin.routes";
import academicRoutes from "./routes/academic.routes";
import enrollmentRoutes from "./routes/enrollment.routes";
import studentRoutes from "./routes/student.routes";
import lectureRoutes from "./routes/lecture.routes";
import progressRoutes from "./routes/progress.routes";
import examRoutes from "./routes/exam.routes";
import liveClassRoutes from "./routes/live-class.routes";
import paymentRoutes from "./routes/payment.routes";
import notificationRoutes from "./routes/notification.routes";
import certificateRoutes from "./routes/certificate.routes";
import teacherRoutes from "./routes/teacher.routes";
import pdfRoutes from "./routes/pdf.routes";
import avatarRoutes from "./routes/avatar.routes";
import verifyRoutes from "./routes/verify.routes";
import admissionRoutes from "./routes/admission.routes";
import registrationRoutes from "./routes/registration.routes";
import passwordRoutes from "./routes/password.routes";
import parentRoutes from "./routes/parent.routes";
import planRoutes from "./routes/plan.routes";
import userAdminRoutes from "./routes/user-admin.routes";
import examRegRoutes, { examRegistrationGuard } from "./routes/exam-reg.routes";
import teacherTestsRoutes from "./routes/teacher-tests.routes";
import presenceRoutes from "./routes/presence.routes";
import staffAccessRoutes from "./routes/staff-access.routes";
import courseAdminRoutes from "./routes/course-admin.routes";
import courseRequestRoutes from "./routes/course-request.routes";
import termFeeRoutes, { termFeeGuard } from "./routes/term-fee.routes";
import opsRoutes from "./routes/ops.routes";
import birthdayRoutes from "./routes/birthday.routes";
import profileRoutes from "./routes/profile.routes";
import bursarRoutes from "./routes/bursar.routes";
import domainsRoutes from "./routes/domains.routes";
import scoresRoutes from "./routes/scores.routes";
import reportMailRoutes from "./routes/report-mail.routes";
import myPayRoutes from "./routes/my-pay.routes";
import examImportRoutes from "./routes/exam-import.routes";
import payrollRoutes from "./routes/payroll.routes";
import attendanceRoutes from "./routes/attendance.routes";
import assignmentRoutes from "./routes/assignment.routes";
import messageRoutes from "./routes/message.routes";
import quranRoutes from "./routes/quran.routes";
import dashboardRoutes from "./routes/dashboard.routes";
import liveNextRoutes from "./routes/live-next.routes";
import announceRoutes from "./routes/announce.routes";
import recitationRoutes from "./routes/recitation.routes";
import studentImportRoutes from "./routes/student-import.routes";
import expenseRoutes from "./routes/expense.routes";
import { startScheduler } from "./services/scheduler.service";
import { requireAuth as examRequireAuth } from "./middleware/auth";

import { notFoundHandler as notFound } from "./middleware/error";

const app = express();

app.set("trust proxy", 1);

/* =========================================================
   BASIC SECURITY
========================================================= */

app.disable("x-powered-by");

app.use(
  helmet({
    crossOriginResourcePolicy: false,
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        "script-src": ["'self'", "'unsafe-inline'"],
        "script-src-attr": ["'unsafe-inline'"]
      }
    }
  })
);

/* =========================================================
   CORS
========================================================= */

app.use(
  cors({
    origin: env.APP_URL,
    credentials: true
  })
);

/* =========================================================
   PAYSTACK WEBHOOK
   Raw body must be captured before express.json()
========================================================= */

app.use(
  "/api/payments/webhook/paystack",
  express.raw({
    type: "application/json",
    limit: "1mb"
  }),
  (req, _res, next) => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body.toString("utf8")
      : "";

    (req as any).rawBody = rawBody;

    if (Buffer.isBuffer(req.body)) {
      try {
        req.body = JSON.parse(rawBody);
      } catch {
        req.body = {};
      }
    }

    next();
  }
);

/* =========================================================
   BODY PARSING
========================================================= */

app.use(
  express.json({
    limit: "1mb"
  })
);

app.use(
  express.urlencoded({
    extended: true,
    limit: "1mb"
  })
);

app.use(cookieParser());

/* =========================================================
   GENERAL API RATE LIMIT
========================================================= */

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 1500,
  standardHeaders: true,
  legacyHeaders: true,
  message: {
    success: false,
    message: "Too many requests. Please try again later."
  }
});

app.use("/api", apiLimiter);

/* =========================================================
   HEALTH CHECK
========================================================= */

app.get("/api/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;

    res.json({
      success: true,
      message: "Maknazul Irfan LMS API is running",
      service: "maknazul-irfan-lms-api",
      database: "connected",
      environment: env.NODE_ENV
    });
  } catch (error) {
    console.error(
      "Health check database error:",
      error
    );

    res.status(503).json({
      success: false,
      message: "API is running but database is unavailable",
      service: "maknazul-irfan-lms-api",
      database: "disconnected",
      environment: env.NODE_ENV
    });
  }
});

/* =========================================================
   API ROUTES
========================================================= */

/* Quarterly fee must be paid before lectures, classes, live classes, exams and results */
app.use(
  [
    "/api/lectures",
    "/api/live-classes",
    "/api/live-next",
    "/api/exams",
    "/api/exam-reg",
    "/api/progress",
    "/api/pdf/results",
    "/api/pdf/reportcard",
    "/api/pdf/course-results",
    "/api/pdf/exam-docket"
  ],
  examRequireAuth,
  termFeeGuard
);
app.use("/api/term-fee", termFeeRoutes);
app.use("/api/course-requests", courseRequestRoutes);
app.use("/api/presence", presenceRoutes);
app.use("/api/staff-access", staffAccessRoutes);
app.use("/api/course-admin", courseAdminRoutes);
app.use("/api/teacher-tests", teacherTestsRoutes);
app.use("/api/ops", opsRoutes);
app.use("/api/birthday", birthdayRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/bursar", bursarRoutes);
app.use("/api/domains", domainsRoutes);
app.use("/api/scores", scoresRoutes);
app.use("/api/report-mail", reportMailRoutes);
app.use("/api/my-pay", myPayRoutes);
app.use("/api/exam-import", examImportRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/assignments", assignmentRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/quran", quranRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/live-next", liveNextRoutes);
app.use("/api/announce", announceRoutes);
app.use("/api/recitations", recitationRoutes);
app.use("/api/import-students", studentImportRoutes);
app.use("/api/expenses", expenseRoutes);

/* Authentication */
app.use(
  "/api/auth",
  authRoutes
);

/* Teacher workspace */
app.use(
  "/api/teacher",
  teacherRoutes
);

/* Administration */
app.use(
  "/api/admin",
  adminRoutes
);

/* Academic structure */
app.use(
  "/api/academic",
  academicRoutes
);

/* Student profile */
app.use(
  "/api/students",
  studentRoutes
);

/* Student enrollment */
app.use(
  "/api/enrollment",
  enrollmentRoutes
);

/* Lectures and learning materials */
app.use(
  "/api/lectures",
  lectureRoutes
);

/* Profile photos */
app.use(
  "/api/avatar",
  avatarRoutes
);

/* Public certificate verification */
app.use(
  "/api/verify",
  verifyRoutes
);

/* PDF downloads */
app.use(
  "/api/pdf",
  pdfRoutes
);

/* Student learning progress */
app.use(
  "/api/progress",
  progressRoutes
);

/* Exam registration: only registered subjects can be attempted */
app.post("/api/exams/tests/:testId/start", examRequireAuth, examRegistrationGuard);
app.use("/api/exam-reg", examRegRoutes);

/* Tests and examinations */
app.use(
  "/api/exams",
  examRoutes
);

/* Live classes */
app.use(
  "/api/live-classes",
  liveClassRoutes
);

/* Admin: manage / delete accounts */
app.use("/api/manage", userAdminRoutes);

/* Scheme of work and academic calendar */
app.use("/api/plan", planRoutes);

/* Parent access */
app.use("/api/parent", parentRoutes);

/* Forgot / reset password */
app.use(
  "/api/password",
  passwordRoutes
);

/* Admission fee paid before registration (public) */
app.use(
  "/api/registration",
  registrationRoutes
);

/* Admission fee */
app.use(
  "/api/admission",
  admissionRoutes
);

/* Payments and Paystack */
app.use(
  "/api/payments",
  paymentRoutes
);

/* Notifications */
app.use(
  "/api/notifications",
  notificationRoutes
);

/* Certificates */
app.use(
  "/api/certificates",
  certificateRoutes
);

/* =========================================================
   API INFORMATION
========================================================= */

app.get("/api", (_req, res) => {
  res.json({
    success: true,
    name: "MAKNAZUL IRFAN LMS",
    message: "Online Islamic & Arabic Institute LMS API",
    version: "1.0.0",

    endpoints: {
      health: "/api/health",
      auth: "/api/auth",
      admin: "/api/admin",
      academic: "/api/academic",
      students: "/api/students",
      enrollment: "/api/enrollment",
      lectures: "/api/lectures",
      progress: "/api/progress",
      exams: "/api/exams",
      liveClasses: "/api/live-classes",
      payments: "/api/payments",
      notifications: "/api/notifications",
      certificates: "/api/certificates"
    }
  });
});

/* =========================================================
   FRONTEND STATIC FILES
========================================================= */

const webDir = path.resolve(__dirname, "../web");

app.use(
  express.static(webDir)
);

/* =========================================================
   FRONTEND HOME PAGE
========================================================= */

app.get("/", (_req, res) => {
  res.sendFile(
    path.join(webDir, "index.html")
  );
});

/* =========================================================
   404 HANDLER
========================================================= */

app.use(notFound);

/* =========================================================
   GLOBAL ERROR HANDLER
========================================================= */

app.use(
  (
    err: any,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction
  ) => {
    console.error(
      "Unhandled API error:",
      err
    );

    const statusCode =
      typeof err?.statusCode === "number"
        ? err.statusCode
        : 500;

    res.status(statusCode).json({
      success: false,
      message:
        statusCode === 500
          ? "Internal server error"
          : err?.message || "Request failed"
    });
  }
);

/* =========================================================
   START SERVER
========================================================= */

const PORT = env.PORT || 6700;

const server = app.listen(PORT, () => {
  console.log(
    `MAKNAZUL IRFAN LMS running on port ${PORT}`
  );

  console.log(
    `Environment: ${env.NODE_ENV}`
  );

  console.log(
    `Frontend: http://localhost:${PORT}/`
  );

  startScheduler();
});

/* =========================================================
   GRACEFUL SHUTDOWN
========================================================= */

async function shutdown(signal: string) {
  console.log(
    `${signal} received. Shutting down...`
  );

  server.close(async () => {
    try {
      await prisma.$disconnect();

      console.log(
        "Database connection closed."
      );

      process.exit(0);
    } catch (error) {
      console.error(
        "Error while closing database:",
        error
      );

      process.exit(1);
    }
  });
}

process.on(
  "SIGINT",
  () => shutdown("SIGINT")
);

process.on(
  "SIGTERM",
  () => shutdown("SIGTERM")
);