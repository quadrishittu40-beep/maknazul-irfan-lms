/* Import an exam: turn ready-written multiple-choice questions (pasted, PDF, Word, text) into a draft test,
   or create new questions from notes with the AI / built-in generator. The teacher reviews, then publishes. */
import { Router } from "express";
import express from "express";
import { z } from "zod";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { generateBuiltIn, generateWithAI, aiConfigured } from "../services/examgen.service";
import { fileToTextAsync } from "../services/filetext.service";
import { parseMcq } from "../services/mcqparse.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("TEACHER"));

const MAX_TEXT = 60000;

async function ownCourse(req: any, courseId: string) {
  const c = await prisma.course.findUnique({
    where: { id: courseId },
    select: { id: true, title: true, teacherId: true, subjectId: true, levelId: true, classId: true }
  });
  if (!c) return null;
  if (req.user.role !== "ADMIN" && c.teacherId !== req.user.id) return null;
  return c;
}

router.get("/courses", async (req: any, res) => {
  try {
    const courses = await prisma.course.findMany({
      where: req.user.role === "ADMIN" ? {} : { teacherId: req.user.id },
      orderBy: { title: "asc" },
      select: { id: true, title: true, level: { select: { name: true } } }
    });
    return success(res, {
      courses: courses.map((c) => ({ id: c.id, title: c.title, level: c.level?.name || "" })),
      aiReady: aiConfigured()
    });
  } catch (e) {
    console.error("exam-import courses error:", e);
    return failure(res, "Unable to load your courses.", 500);
  }
});

/* Read text out of an uploaded PDF / Word / text file (the file is sent as the raw request body) */
router.post("/extract", express.raw({ type: () => true, limit: "12mb" }), async (req: any, res) => {
  try {
    const buf: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) return failure(res, "No file received.", 400);
    const name = String(req.query.name || "file").slice(0, 200);
    const text = await fileToTextAsync(name, String(req.headers["content-type"] || ""), buf);
    const t = String(text || "").replace(/\r/g, "").trim();
    if (!t || t.replace(/\s/g, "").length < 20) {
      return failure(
        res,
        "No readable text was found. A scanned PDF (a photo of pages) cannot be read - paste the text instead, or use a PDF/Word file made on a computer.",
        400
      );
    }
    return success(res, { text: t.slice(0, MAX_TEXT), truncated: t.length > MAX_TEXT });
  } catch (e) {
    console.error("exam-import extract error:", e);
    return failure(res, "Unable to read that file.", 500);
  }
});

const convertSchema = z.object({
  mode: z.enum(["PARSE", "GENERATE"]),
  text: z.string().min(10).max(MAX_TEXT),
  count: z.coerce.number().int().min(1).max(60).default(10),
  kind: z.enum(["MCQ", "TRUE_FALSE", "MIXED"]).default("MCQ")
});

router.post("/convert", async (req: any, res) => {
  try {
    const b = convertSchema.parse(req.body);
    if (b.mode === "PARSE") {
      const r = parseMcq(b.text);
      if (!r.questions.length) {
        return failure(
          res,
          "No questions were recognised. Each question should start with a number, with options A. B. C. D. and an Answer line (or an answer key at the end).",
          400
        );
      }
      return success(res, { questions: r.questions, skipped: r.skipped, source: "parsed" });
    }
    const ai = await generateWithAI(b.text, b.count, b.kind);
    if (ai && ai.length) return success(res, { questions: ai.map((q) => ({ ...q, needsAnswer: false })), skipped: 0, source: "ai" });
    const built = generateBuiltIn(b.text, b.count, b.kind);
    if (!built.length) return failure(res, "Not enough text to make questions. Paste more notes.", 400);
    return success(res, {
      questions: built.map((q) => ({ ...q, needsAnswer: false })),
      skipped: 0,
      source: "builtin",
      note: aiConfigured() ? "The AI did not answer, so the simple built-in generator was used." : "AI is not switched on, so the simple built-in generator was used."
    });
  } catch (e: any) {
    if (e?.issues) return failure(res, "Please paste at least a few lines of text.", 400);
    console.error("exam-import convert error:", e);
    return failure(res, "Unable to convert the text.", 500);
  }
});

const createSchema = z.object({
  kind: z.enum(["TEST", "EXAM"]).default("TEST"),
  title: z.string().trim().min(2).max(200),
  durationMinutes: z.coerce.number().int().min(1).max(1440).default(30),
  passMark: z.coerce.number().min(0).max(100).default(50),
  maxAttempts: z.coerce.number().int().min(1).max(20).default(1),
  questions: z
    .array(
      z.object({
        text: z.string().trim().min(2).max(2000),
        type: z.enum(["MCQ", "TRUE_FALSE"]).default("MCQ"),
        explanation: z.string().trim().max(2000).optional().nullable(),
        options: z.array(z.object({ text: z.string().trim().min(1).max(500), isCorrect: z.boolean() })).min(2).max(8)
      })
    )
    .min(1)
    .max(200)
});

router.post("/course/:courseId/create", async (req: any, res) => {
  try {
    const course = await ownCourse(req, String(req.params.courseId));
    if (!course) return failure(res, "Course not found, or it is not yours.", 403);
    const b = createSchema.parse(req.body);
    for (let i = 0; i < b.questions.length; i++) {
      if (b.questions[i].options.filter((o) => o.isCorrect).length !== 1) {
        return failure(res, `Question ${i + 1} needs exactly one correct answer.`, 400);
      }
    }
    const testId = await prisma.$transaction(async (tx) => {
      const test = await tx.test.create({
        data: {
          title: b.title,
          kind: b.kind,
          courseId: course.id,
          createdById: req.user.id,
          subjectId: course.subjectId,
          durationMinutes: b.durationMinutes,
          passMark: b.passMark,
          maxAttempts: b.maxAttempts,
          randomQuestions: false,
          randomOptions: false,
          published: false
        }
      });
      let order = 1;
      for (const q of b.questions) {
        const question = await tx.question.create({
          data: {
            text: q.text,
            type: q.type,
            explanation: q.explanation || null,
            createdById: req.user.id,
            subjectId: course.subjectId,
            levelId: course.levelId,
            classId: course.classId,
            options: { create: q.options.map((o) => ({ text: o.text, isCorrect: o.isCorrect })) }
          }
        });
        await tx.testQuestion.create({ data: { testId: test.id, questionId: question.id, order: order++ } });
      }
      return test.id;
    }, { timeout: 60000, maxWait: 15000 });
    return success(res, { testId, courseId: course.id, added: b.questions.length, message: "Draft test created. Review it, then publish." }, 201);
  } catch (e: any) {
    if (e?.issues) return failure(res, "Please check the title and the questions.", 400);
    console.error("exam-import create error:", e);
    return failure(res, "Unable to create the test.", 500);
  }
});

export default router;
