import { Router } from "express";
import crypto from "crypto";
import { prisma } from "../config/prisma";
import { success, failure } from "../utils/http";
import { requireAuth } from "../middleware/auth";
import { requireRole } from "../middleware/role";
import { hashPassword } from "../utils/password";
import { ensureMatricNumber } from "../services/matric.service";
import { NOEMAIL_DOMAIN } from "../services/mail.service";

const router = Router();
router.use(requireAuth);
router.use(requireRole("ADMIN"));

const MAX_ROWS = 300;

/* Small CSV reader: quotes, commas and line breaks inside quotes, BOM, ; or , separators */
function parseCsv(text: string): string[][] {
  text = text.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/)[0] || "";
  const sep = (firstLine.match(/;/g) || []).length > (firstLine.match(/,/g) || []).length ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z]/g, "");
const ALIASES: Record<string, string> = {
  firstname: "firstName", first: "firstName", givenname: "firstName",
  lastname: "lastName", surname: "lastName", last: "lastName", familyname: "lastName",
  gender: "gender", sex: "gender",
  dateofbirth: "dob", dob: "dob", birthdate: "dob",
  level: "level", class: "class", classname: "class",
  phone: "phone", studentphone: "phone",
  studentemail: "studentEmail", email: "studentEmail",
  parentname: "parentName", guardianname: "parentName", guardian: "parentName", parent: "parentName",
  parentemail: "parentEmail", guardianemail: "parentEmail",
  parentphone: "parentPhone", guardianphone: "parentPhone"
};

type Row = {
  line: number;
  firstName: string; lastName: string; gender: string; dob: string; level: string; klass: string;
  phone: string; studentEmail: string; parentName: string; parentEmail: string; parentPhone: string;
};

function readRows(csv: string): { rows: Row[]; error?: string } {
  const table = parseCsv(csv);
  if (table.length < 2) return { rows: [], error: "The file needs a header line and at least one student." };
  const map: Record<string, number> = {};
  table[0].forEach((h, i) => { const k = ALIASES[norm(h)]; if (k && map[k] === undefined) map[k] = i; });
  for (const need of ["firstName", "lastName", "level"]) {
    if (map[need] === undefined) return { rows: [], error: `The header line has no "${need}" column.` };
  }
  const get = (r: string[], k: string) => (map[k] === undefined ? "" : String(r[map[k]] ?? "").trim());
  const rows: Row[] = table.slice(1).map((r, i) => ({
    line: i + 2,
    firstName: get(r, "firstName"), lastName: get(r, "lastName"), gender: get(r, "gender"), dob: get(r, "dob"),
    level: get(r, "level"), klass: get(r, "class"), phone: get(r, "phone"), studentEmail: get(r, "studentEmail").toLowerCase(),
    parentName: get(r, "parentName"), parentEmail: get(r, "parentEmail").toLowerCase(), parentPhone: get(r, "parentPhone")
  }));
  if (rows.length > MAX_ROWS) return { rows: [], error: `Import at most ${MAX_ROWS} students at a time.` };
  return { rows };
}

function parseDob(s: string): Date | null | undefined {
  if (!s) return undefined;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1930 || dt.getTime() > Date.now()) return null;
  return dt;
}

const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function tempPassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXYZ234679";
  const b = crypto.randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += chars[b[i] % chars.length];
  return out;
}

type Checked = {
  line: number; name: string; level: string; klass: string; parent: string; ok: boolean; problems: string[];
  levelId?: string; classId?: string; dob?: Date; email: string;
};

async function check(rows: Row[]): Promise<Checked[]> {
  const levels = await prisma.level.findMany({ select: { id: true, name: true } });
  const classes = await prisma.class.findMany({ select: { id: true, name: true, levelId: true } });
  const lv = new Map(levels.map((l) => [l.name.trim().toLowerCase(), l]));

  const emails = rows.flatMap((r) => (r.studentEmail ? [r.studentEmail] : []));
  const existing = emails.length ? await prisma.user.findMany({ where: { email: { in: emails } }, select: { email: true } }) : [];
  const taken = new Set(existing.map((e) => e.email.toLowerCase()));
  const seen = new Set<string>();
  const seenName = new Set<string>();

  return rows.map((r) => {
    const problems: string[] = [];
    if (!r.firstName || !r.lastName) problems.push("First and last name are required");
    const level = lv.get(r.level.trim().toLowerCase());
    if (!r.level) problems.push("Level is missing");
    else if (!level) problems.push(`Level "${r.level}" does not exist`);
    let classId: string | undefined;
    if (r.klass && level) {
      const c = classes.find((x) => x.levelId === level.id && x.name.trim().toLowerCase() === r.klass.trim().toLowerCase());
      if (!c) problems.push(`Class "${r.klass}" does not exist in ${level.name}`);
      else classId = c.id;
    }
    let dob: Date | undefined;
    if (r.dob) {
      const p = parseDob(r.dob);
      if (p === null) problems.push(`Date of birth "${r.dob}" is not valid (use YYYY-MM-DD or DD/MM/YYYY)`);
      else dob = p;
    }
    if (r.studentEmail && !emailOk(r.studentEmail)) problems.push("Student e-mail is not valid");
    if (r.parentEmail && !emailOk(r.parentEmail)) problems.push("Parent e-mail is not valid");
    if (!r.studentEmail && !r.parentEmail) problems.push("Give the student's e-mail or the parent's e-mail");
    if (r.studentEmail && taken.has(r.studentEmail)) problems.push("That student e-mail already has an account");
    if (r.studentEmail) {
      if (seen.has(r.studentEmail)) problems.push("Student e-mail appears twice in this file");
      seen.add(r.studentEmail);
    } else {
      const key = `${r.firstName}|${r.lastName}|${r.parentEmail}`.toLowerCase();
      if (seenName.has(key)) problems.push("Same student and parent appear twice in this file");
      seenName.add(key);
    }
    return {
      line: r.line,
      name: `${r.firstName} ${r.lastName}`.trim(),
      level: r.level, klass: r.klass, parent: r.parentEmail || r.parentName,
      ok: problems.length === 0, problems,
      levelId: level?.id, classId, dob,
      email: r.studentEmail
    };
  });
}

router.post("/preview", async (req, res) => {
  try {
    const csv = String(req.body?.csv || "");
    if (!csv.trim()) return failure(res, "Choose a CSV file first.", 400);
    const { rows, error } = readRows(csv);
    if (error) return failure(res, error, 400);
    const checked = await check(rows);
    return success(res, {
      total: checked.length,
      valid: checked.filter((c) => c.ok).length,
      rows: checked.map((c) => ({ line: c.line, name: c.name, level: c.level, class: c.klass, parent: c.parent, ok: c.ok, problems: c.problems }))
    });
  } catch (e) {
    console.error("import preview error:", e);
    return failure(res, "Unable to read the file.", 500);
  }
});

router.post("/commit", async (req, res) => {
  try {
    const csv = String(req.body?.csv || "");
    if (!csv.trim()) return failure(res, "Choose a CSV file first.", 400);
    const { rows, error } = readRows(csv);
    if (error) return failure(res, error, 400);
    const checked = await check(rows);
    const byLine = new Map(rows.map((r) => [r.line, r]));

    const results: { line: number; name: string; status: string; matric: string; password: string; parentEmail: string; parentPassword: string; note: string }[] = [];

    for (const c of checked) {
      const r = byLine.get(c.line)!;
      const base = { line: c.line, name: c.name, matric: "", password: "", parentEmail: r.parentEmail, parentPassword: "", note: "" };
      if (!c.ok) { results.push({ ...base, status: "SKIPPED", note: c.problems.join("; ") }); continue; }
      try {
        const password = tempPassword();
        const email = r.studentEmail || `ward-${crypto.randomBytes(5).toString("hex")}@${NOEMAIL_DOMAIN}`;
        const g = r.gender.toUpperCase().startsWith("M") ? "Male" : r.gender.toUpperCase().startsWith("F") ? "Female" : undefined;
        const user = await prisma.user.create({
          data: {
            email,
            passwordHash: await hashPassword(password),
            firstName: r.firstName,
            lastName: r.lastName,
            phone: r.phone || null,
            role: "STUDENT",
            studentProfile: {
              create: {
                dateOfBirth: c.dob,
                gender: g,
                guardianName: r.parentName || undefined,
                guardianPhone: r.parentPhone || undefined,
                guardianEmail: r.parentEmail || undefined,
                levelId: c.levelId,
                classId: c.classId,
                status: "APPROVED"
              }
            }
          },
          select: { id: true, studentProfile: { select: { id: true } } }
        });
        const matric = user.studentProfile ? await ensureMatricNumber(user.studentProfile.id, { announce: false }) : null;

        let parentPassword = "";
        let note = "";
        if (r.parentEmail) {
          let parent = await prisma.user.findUnique({ where: { email: r.parentEmail }, select: { id: true, role: true } });
          if (parent && parent.role !== "PARENT") {
            note = "Parent e-mail belongs to a non-parent account, so the parent was not linked";
            parent = null;
          } else if (!parent) {
            parentPassword = tempPassword();
            const [fn, ...rest] = (r.parentName || "Parent").split(/\s+/);
            parent = await prisma.user.create({
              data: { email: r.parentEmail, passwordHash: await hashPassword(parentPassword), firstName: fn || "Parent", lastName: rest.join(" ") || r.lastName, phone: r.parentPhone || null, role: "PARENT" },
              select: { id: true, role: true }
            });
          }
          if (parent) {
            await prisma.parentLink.upsert({
              where: { parentId_studentUserId: { parentId: parent.id, studentUserId: user.id } },
              update: {},
              create: { parentId: parent.id, studentUserId: user.id }
            });
          }
        }
        results.push({ ...base, status: "CREATED", matric: matric || "", password, parentPassword, note });
      } catch (e) {
        console.error("import row error:", c.line, e);
        results.push({ ...base, status: "FAILED", note: "Could not be saved" });
      }
    }

    return success(res, {
      created: results.filter((x) => x.status === "CREATED").length,
      skipped: results.filter((x) => x.status !== "CREATED").length,
      results
    });
  } catch (e) {
    console.error("import commit error:", e);
    return failure(res, "The import failed.", 500);
  }
});

export default router;
