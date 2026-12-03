import zlib from "zlib";

export type GenQuestion = {
  text: string;
  type: "MCQ" | "TRUE_FALSE";
  explanation?: string;
  options: { text: string; isCorrect: boolean }[];
};

/* ------------------------------------------------------------------
   Reading notes from uploaded files (.txt, .md, .csv, .docx)
------------------------------------------------------------------ */
function readZipEntry(buf: Buffer, wanted: string): Buffer | null {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (name === wanted) {
      const ln = buf.readUInt16LE(localOff + 26);
      const le = buf.readUInt16LE(localOff + 28);
      const start = localOff + 30 + ln + le;
      const data = buf.subarray(start, start + compSize);
      return method === 0 ? data : zlib.inflateRawSync(data);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

export function docxToText(buf: Buffer): string {
  const xml = readZipEntry(buf, "word/document.xml");
  if (!xml) return "";
  return xml
    .toString("utf8")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<w:tab\/>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

export function fileToText(name: string, mime: string | null | undefined, data: Buffer): string | null {
  const n = (name || "").toLowerCase();
  try {
    if (/\.(txt|md|csv)$/.test(n) || (mime || "").startsWith("text/")) return data.toString("utf8");
    if (n.endsWith(".docx")) return docxToText(data);
  } catch {
    return null;
  }
  return null;
}

/* ------------------------------------------------------------------
   Built-in generator (no external service): turns sentences from the
   notes into fill-in-the-blank and true/false questions.
------------------------------------------------------------------ */
const STOP = new Set(
  ("about above after again against all also and any are because been before being below between both but can could did does doing down during each " +
    "few for from further had has have having her here hers him his how into its itself just more mostname not now off once only other our ours out over own " +
    "same she should some such than that the their theirs them then there these they this those through too under until upon very was were what when where " +
    "which while who whom why will with would you your yours said says may might must shall one two three first second").split(" ")
);

function clean(w: string) {
  return w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}
function shape(w: string) {
  if (/^\d+$/.test(w)) return "num";
  if (/[؀-ۿ]/.test(w)) return "ar";
  return /^\p{Lu}/u.test(w) ? "cap" : "low";
}
function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

function splitSentences(text: string): string[] {
  const seen = new Set<string>();
  return text
    .replace(/\r/g, "\n")
    .split(/\n+/)
    .flatMap((line) => line.replace(/\s+/g, " ").trim().split(/(?<=[.!?؟۔])\s+/))
    .map((s) => s.trim())
    .filter((s) => {
      const n = s.split(" ").length;
      if (n < 6 || n > 40 || seen.has(s)) return false;
      seen.add(s);
      return true;
    });
}

export function generateBuiltIn(text: string, count: number, kind: "MCQ" | "TRUE_FALSE" | "MIXED"): GenQuestion[] {
  const sentences = shuffle(splitSentences(text));
  const pool = new Map<string, string>(); // lower -> original
  for (const s of sentences) {
    for (const raw of s.split(" ")) {
      const w = clean(raw);
      if (w.length >= 4 && !STOP.has(w.toLowerCase())) pool.set(w.toLowerCase(), w);
    }
  }
  const all = [...pool.values()];
  const out: GenQuestion[] = [];

  for (const s of sentences) {
    if (out.length >= count) break;
    const words = s.split(" ");
    const cands = words
      .map((raw, i) => ({ i, w: clean(raw) }))
      .filter((c) => c.i > 0 && c.w.length >= 4 && !STOP.has(c.w.toLowerCase()));
    if (!cands.length) continue;
    const pref = cands.filter((c) => shape(c.w) === "cap" || shape(c.w) === "num" || shape(c.w) === "ar");
    const pick = (pref.length ? pref : cands.sort((a, b) => b.w.length - a.w.length).slice(0, 3))[
      Math.floor(Math.random() * (pref.length ? pref.length : Math.min(3, cands.length)))
    ];
    const answer = pick.w;
    const sh = shape(answer);
    const distract = shuffle(all.filter((w) => w.toLowerCase() !== answer.toLowerCase() && shape(w) === sh)).slice(0, 3);
    const swap = (rep: string) => words.map((w, i) => (i === pick.i ? w.replace(answer, rep) : w)).join(" ");

    const wantTF = kind === "TRUE_FALSE" || (kind === "MIXED" && out.length % 2 === 1);
    if (wantTF) {
      if (!distract.length) continue;
      const makeTrue = Math.random() < 0.5;
      out.push({
        text: "True or False: " + (makeTrue ? s : swap(distract[0])),
        type: "TRUE_FALSE",
        explanation: makeTrue ? undefined : `The correct word is "${answer}".`,
        options: [
          { text: "True", isCorrect: makeTrue },
          { text: "False", isCorrect: !makeTrue }
        ]
      });
    } else {
      if (distract.length < 3) continue;
      const opts = shuffle([answer, ...distract]).map((t) => ({ text: t, isCorrect: t === answer }));
      out.push({ text: "Fill in the blank: " + swap("_____"), type: "MCQ", options: opts });
    }
  }
  return out;
}

/* ------------------------------------------------------------------
   Optional AI generator (used when ANTHROPIC_API_KEY is set in Render)
------------------------------------------------------------------ */
export function aiConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY);
}

function buildPrompt(text: string, count: number, kind: "MCQ" | "TRUE_FALSE" | "MIXED"): string {
  const kindText =
    kind === "MCQ" ? "all multiple-choice (exactly 4 options)" :
    kind === "TRUE_FALSE" ? "all True/False" :
    "mostly multiple-choice (exactly 4 options) with a few True/False";
  return (
    `You are an experienced Islamic studies and Arabic teacher writing an examination for school students.\n` +
    `Write ${count} high-quality exam questions (${kindText}) from the study notes below, in the same language as the notes.\n\n` +
    `Rules:\n` +
    `- Test understanding, reasons, meanings, rulings and application - not copying a sentence with a word missing.\n` +
    `- Write each question as a complete, natural, polite question or statement. Never say "according to the text/notes/passage".\n` +
    `- Cover different parts of the notes; no two questions about the same fact; mix easy and harder questions.\n` +
    `- MCQ: exactly 4 options, exactly one correct. Wrong options must be believable (related terms, common mistakes), similar in length to the right one, and never "all of the above" or "none of the above". Put the correct option in a random position.\n` +
    `- True/False: options are "True" and "False"; make false statements subtly wrong, not absurd.\n` +
    `- Use only facts that are in the notes. Add a one-sentence explanation of why the answer is correct.\n\n` +
    `Reply with ONLY a JSON array, no other text, in this shape:\n` +
    `[{"type":"MCQ","text":"...","options":[{"text":"...","isCorrect":false},{"text":"...","isCorrect":true},{"text":"...","isCorrect":false},{"text":"...","isCorrect":false}],"explanation":"..."}]\n\n` +
    `NOTES:\n${text.slice(0, 24000)}`
  );
}

async function callAnthropic(prompt: string): Promise<string | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: process.env.EXAM_AI_MODEL || "claude-sonnet-5-5",
      max_tokens: 8000,
      messages: [{ role: "user", content: prompt }]
    })
  });
  if (!r.ok) {
    console.error("Anthropic question generation failed:", r.status, (await r.text().catch(() => "")).slice(0, 300));
    return null;
  }
  const data: any = await r.json();
  return (data.content || []).map((c: any) => c.text || "").join("");
}

async function callGemini(prompt: string): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  // Google retires model names often, so try a few current ones until one answers.
  const models = [process.env.GEMINI_MODEL, "gemini-2.5-flash", "gemini-flash-latest", "gemini-2.5-flash-lite", "gemini-2.0-flash"].filter(Boolean) as string[];
  for (const model of models) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 16000, responseMimeType: "application/json" }
      })
    });
    if (!r.ok) {
      console.error(`Gemini (${model}) question generation failed:`, r.status, (await r.text().catch(() => "")).slice(0, 300));
      if (r.status === 404 || r.status === 400 || r.status === 503) continue;
      return null;
    }
    const data: any = await r.json();
    const out = (data.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
    if (out) return out;
  }
  return null;
}

function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

function splitSentences(text: string): string[] {
  const seen = new Set<string>();
  return text
    .replace(/\r/g, "\n")
    .split(/\n+/)
    .flatMap((line) => line.replace(/\s+/g, " ").trim().split(/(?<=[.!?؟۔])\s+/))
    .map((s) => s.trim())
    .filter((s) => {
      const n = s.split(" ").length;
      if (n < 6 || n > 40 || seen.has(s)) return false;
      seen.add(s);
      return true;
    });
}

export function generateBuiltIn(text: string, count: number, kind: "MCQ" | "TRUE_FALSE" | "MIXED"): GenQuestion[] {
  const sentences = shuffle(splitSentences(text));
  const pool = new Map<string, string>(); // lower -> original
  for (const s of sentences) {
    for (const raw of s.split(" ")) {
      const w = clean(raw);
      if (w.length >= 4 && !STOP.has(w.toLowerCase())) pool.set(w.toLowerCase(), w);
    }
  }
  const all = [...pool.values()];
  const out: GenQuestion[] = [];

  for (const s of sentences) {
    if (out.length >= count) break;
    const words = s.split(" ");
    const cands = words
      .map((raw, i) => ({ i, w: clean(raw) }))
      .filter((c) => c.i > 0 && c.w.length >= 4 && !STOP.has(c.w.toLowerCase()));
    if (!cands.length) continue;
    const pref = cands.filter((c) => shape(c.w) === "cap" || shape(c.w) === "num" || shape(c.w) === "ar");
    const pick = (pref.length ? pref : cands.sort((a, b) => b.w.length - a.w.length).slice(0, 3))[
      Math.floor(Math.random() * (pref.length ? pref.length : Math.min(3, cands.length)))
    ];
    const answer = pick.w;
    const sh = shape(answer);
    const distract = shuffle(all.filter((w) => w.toLowerCase() !== answer.toLowerCase() && shape(w) === sh)).slice(0, 3);
    const swap = (rep: string) => words.map((w, i) => (i === pick.i ? w.replace(answer, rep) : w)).join(" ");

    const wantTF = kind === "TRUE_FALSE" || (kind === "MIXED" && out.length % 2 === 1);
    if (wantTF) {
      if (!distract.length) continue;
      const makeTrue = Math.random() < 0.5;
      out.push({
        text: "True or False: " + (makeTrue ? s : swap(distract[0])),
        type: "TRUE_FALSE",
        explanation: makeTrue ? undefined : `The correct word is "${answer}".`,
        options: [
          { text: "True", isCorrect: makeTrue },
          { text: "False", isCorrect: !makeTrue }
        ]
      });
    } else {
      if (distract.length < 3) continue;
      const opts = shuffle([answer, ...distract]).map((t) => ({ text: t, isCorrect: t === answer }));
      out.push({ text: "Fill in the blank: " + swap("_____"), type: "MCQ", options: opts });
    }
  }
  return out;
}

/* ------------------------------------------------------------------
   Optional AI generator (used when ANTHROPIC_API_KEY is set in Render)
------------------------------------------------------------------ */
export function aiConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.GEMINI_API_KEY);
}

function buildPrompt(text: string, count: number, kind: "MCQ" | "TRUE_FALSE" | "MIXED"): string {
  const kindText =
    kind === "MCQ" ? "all multiple-choice (exactly 4 options)" :
    kind === "TRUE_FALSE" ? "all True/False" :
    "mostly multiple-choice (exactly 4 options) with a few True/False";
  return (
    `You are an experienced Islamic studies and Arabic teacher writing an examination for school students.\n` +
    `Write ${count} high-quality exam questions (${kindText}) from the study notes below, in the same language as the notes.\n\n` +
    `Rules:\n` +
    `- Test understanding, reasons, meanings, rulings and application - not copying a sentence with a word missing.\n` +
    `- Write each question as a complete, natural, polite question or statement. Never say "according to the text/notes/passage".\n` +
    `- Cover different parts of the notes; no two questions about the same fact; mix easy and harder questions.\n` +
    `- MCQ: exactly 4 options, exactly one correct. Wrong options must be believable (related terms, common mistakes), similar in length to the right one, and never "all of the above" or "none of the above". Put the correct option in a random position.\n` +
    `- True/False: options are "True" and "False"; make false statements subtly wrong, not absurd.\n` +
    `- Use only facts that are in the notes. Add a one-sentence explanation of why the answer is correct.\n\n` +
    `Reply with ONLY a JSON array, no other text, in this shape:\n` +
    `[{"type":"MCQ","text":"...","options":[{"text":"...","isCorrect":false},{"text":"...","isCorrect":true},{"text":"...","isCorrect":false},{"text":"...","isCorrect":false}],"explanation":"..."}]\n\n` +
    `NOTES:\n${text.slice(0, 24000)}`
  );
}

async function callAnthropic(prompt: string): Promise<string | null> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: process.env.EXAM_AI_MODEL || "claude-sonnet-5-5",
      max_tokens: 8000,
      messages: [{ role: "user", content: prompt }]
    })
  });
  if (!r.ok) {
    console.error("Anthropic question generation failed:", r.status, (await r.text().catch(() => "")).slice(0, 300));
    return null;
  }
  const data: any = await r.json();
  return (data.content || []).map((c: any) => c.text || "").join("");
}

async function callGemini(prompt: string): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const model = process.env.GEMINI_MODEL || "gemini-2.0-flash";
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 8000, responseMimeType: "application/json" }
    })
  });
  if (!r.ok) {
    console.error("Gemini question generation failed:", r.status, (await r.text().catch(() => "")).slice(0, 300));
    return null;
  }
  const data: any = await r.json();
  return (data.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("");
}

function shuffle<T>(a: T[]): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

export async function generateWithAI(text: string, count: number, kind: "MCQ" | "TRUE_FALSE" | "MIXED"): Promise<GenQuestion[] | null> {
  if (!aiConfigured()) return null;
  const prompt = buildPrompt(text, count, kind);
  try {
    const raw = (await callAnthropic(prompt)) || (await callGemini(prompt));
    if (!raw) return null;
    const a = raw.indexOf("["), b = raw.lastIndexOf("]");
    if (a < 0 || b < a) return null;
    const arr = JSON.parse(raw.slice(a, b + 1));
    const good: GenQuestion[] = [];
    for (const q of arr) {
      const type = q.type === "TRUE_FALSE" ? "TRUE_FALSE" : "MCQ";
      let options = Array.isArray(q.options)
        ? q.options.map((o: any) => ({ text: String(o.text || "").trim(), isCorrect: Boolean(o.isCorrect) })).filter((o: any) => o.text)
        : [];
      if (!q.text || options.length < 2 || options.filter((o: any) => o.isCorrect).length !== 1) continue;
      if (type === "MCQ") options = shuffle(options);
      good.push({ text: String(q.text).trim(), type, explanation: q.explanation ? String(q.explanation) : undefined, options });
    }
    return good.length ? good.slice(0, count) : null;
  } catch (e) {
    console.error("generateWithAI error:", e);
    return null;
  }
}
