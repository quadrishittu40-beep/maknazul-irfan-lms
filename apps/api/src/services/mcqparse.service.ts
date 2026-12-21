/* Reads ready-written multiple-choice questions from plain text (pasted, or taken from a PDF / Word / text file).
   Understands:  1. Question?   A. one   B. two   C. three   D. four   Answer: B
   Also: "A)" or "(A)" options, options on one line, Arabic letters, True/False questions,
   a * or tick next to the right option, and an answer key at the end ("1. B  2. C ..."). */

export type ParsedQuestion = {
  number: number | null;
  text: string;
  type: "MCQ" | "TRUE_FALSE";
  explanation?: string;
  options: { text: string; isCorrect: boolean }[];
  needsAnswer: boolean;
};

const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const LETTERS = ["A", "B", "C", "D", "E", "F"];
const AR_LETTERS = ["أ", "ب", "ج", "د", "ه", "و"];

function digits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

function letterIndex(tok: string): number {
  const t = String(tok || "").replace(/[()\[\].\s]/g, "");
  if (t.length !== 1) return -1;
  const i = LETTERS.indexOf(t.toUpperCase());
  if (i >= 0) return i;
  return AR_LETTERS.indexOf(t);
}

const OPTION_RE = /^\s*[(\[]?([A-Fa-f]|[أبجدهو])[)\].\-:–]\s*(\S.*)$/;
const QUESTION_RE = /^\s*(?:(?:Q|Question|السؤال|س)\s*)?([0-9٠-٩]{1,3})\s*[.)\-:–]\s*(\S.*)$/i;
const QUESTION_Q_RE = /^\s*(?:Q|Question)\s*[:.]\s*(\S.*)$/i;
const ANSWER_RE = /^\s*(?:the\s+)?(?:correct\s+)?(?:answer|ans|key|solution|الإجابة|الاجابة|الجواب)(?:\s+is)?\s*[:\-=–]?\s*[(\[]?\s*(True|False|[A-Fa-f]|[أبجدهو]|T|F)(?=[\s.)\]\-,;:]|$)/i;
const EXPLAIN_RE = /^\s*(?:explanation|reason|rationale|note|التعليل|الشرح)\s*[:\-–]\s*(.*)$/i;
const KEY_HEAD_RE = /^\s*(?:answers?|answer\s*key|answer\s*sheet|marking\s*scheme|key|solutions?|الإجابات|الاجابات)\s*[:\-–]?\s*$/i;
const KEY_PAIR_RE = /([0-9٠-٩]{1,3})\s*[.)\-:=–]?\s*[(\[]?\s*([A-Fa-f]|[أبجدهو])\s*[)\]]?(?=[\s,;.]|$)/g;
const KEY_LINE_RE = /^\s*(?:(?:[0-9٠-٩]{1,3})\s*[.)\-:=–]?\s*[(\[]?\s*(?:[A-Fa-f]|[أبجدهو])\s*[)\]]?[\s,;.]*)+$/;
const HEADING_RE = /^\s*(?:section|part|paper|instructions?|time allowed|name|class|date)\b/i;
const MARK_RE = /(?:\s*[*✓✔√]+\s*$|^\s*[*✓✔√]+\s*|\s*[(\[](?:correct|right|answer)[)\]]\s*$)/i;

/* "A. one B. two C. three" on one line -> separate lines */
function splitInline(line: string): string[] {
  const re = /(?:^|\s)([(\[]?[A-Fa-f][)\].])\s+(?=\S)/g;
  const hits: { idx: number; at: number }[] = [];
  let m: RegExpExecArray | null;
  let expect = 0;
  while ((m = re.exec(line))) {
    const li = letterIndex(m[1]);
    if (li === expect) {
      hits.push({ idx: li, at: m.index + (m[0].startsWith(" ") || m[0].startsWith("\t") ? 1 : 0) });
      expect++;
    }
  }
  if (hits.length < 2 || hits[0].idx !== 0) return [line];
  const out: string[] = [];
  const pre = line.slice(0, hits[0].at).trim();
  if (pre) out.push(pre);
  hits.forEach((h, k) => out.push(line.slice(h.at, k + 1 < hits.length ? hits[k + 1].at : undefined).trim()));
  return out;
}

type Draft = {
  number: number | null;
  text: string;
  options: { text: string; isCorrect: boolean }[];
  correct: number;
  tf: boolean | null;
  explanation: string;
};

export function parseMcq(raw: string): { questions: ParsedQuestion[]; skipped: number } {
  const lines = String(raw || "")
    .replace(/\r/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/\\([.)(\]\[*_#>|:-])/g, "$1") // markdown escapes such as "1\\."
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\*\*/g, "")
    .split("\n")
    .flatMap((l) => splitInline(l.replace(/\t/g, " ").trimEnd()));

  const out: ParsedQuestion[] = [];
  const keyMap = new Map<number, number>();
  let skipped = 0;
  let cur: Draft | null = null;
  let inKey = false;
  let keyBlob = "";

  const finish = () => {
    if (!cur) return;
    const d = cur;
    cur = null;
    d.text = d.text.replace(/\s+/g, " ").trim();
    if (d.text.length < 3) return;
    if (d.options.length >= 2) {
      const isTF = d.options.length === 2 && d.options.every((o) => /^(true|false)$/i.test(o.text.trim()));
      d.options.forEach((o, i) => (o.isCorrect = i === d.correct));
      out.push({
        number: d.number, text: d.text, type: isTF ? "TRUE_FALSE" : "MCQ",
        explanation: d.explanation.trim() || undefined, options: d.options, needsAnswer: d.correct < 0
      });
    } else if (d.options.length === 0 && d.tf !== null) {
      out.push({
        number: d.number, text: d.text, type: "TRUE_FALSE", explanation: d.explanation.trim() || undefined,
        options: [{ text: "True", isCorrect: d.tf }, { text: "False", isCorrect: !d.tf }], needsAnswer: false
      });
    } else if (d.text.length > 12) {
      skipped++;
    }
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;

    if (KEY_HEAD_RE.test(t)) { finish(); inKey = true; continue; }
    if (inKey || (!cur && KEY_LINE_RE.test(digits(t)))) {
      const d = digits(t);
      if (inKey) keyBlob += " " + d + "\n";
      if (KEY_LINE_RE.test(d) || inKey) {
        let m: RegExpExecArray | null;
        KEY_PAIR_RE.lastIndex = 0;
        while ((m = KEY_PAIR_RE.exec(d))) keyMap.set(Number(m[1]), letterIndex(m[2]));
        continue;
      }
    }

    const am = ANSWER_RE.exec(t);
    if (am && cur) {
      const tok = am[1];
      if (/^(true|t)$/i.test(tok) || /^(false|f)$/i.test(tok)) {
        const val = /^t/i.test(tok);
        const at = cur.options.findIndex((o) => o.text.trim().toLowerCase() === (val ? "true" : "false"));
        if (at >= 0) cur.correct = at;
        else if (cur.options.length === 0) cur.tf = val;
        else if (/^f$/i.test(tok) || /^t$/i.test(tok)) cur.correct = letterIndex(tok);
      } else {
        cur.correct = letterIndex(tok);
      }
      continue;
    }

    const em = EXPLAIN_RE.exec(t);
    if (em && cur) { cur.explanation = em[1]; continue; }

    const om = OPTION_RE.exec(t);
    if (om && cur) {
      const li = letterIndex(om[1]);
      if (li === cur.options.length && li >= 0) {
        let txt = om[2].trim();
        let marked = false;
        if (MARK_RE.test(txt)) { marked = true; txt = txt.replace(MARK_RE, "").trim(); }
        cur.options.push({ text: txt, isCorrect: false });
        if (marked) cur.correct = li;
        continue;
      }
    }

    const qm = QUESTION_RE.exec(t);
    const q2 = qm ? null : QUESTION_Q_RE.exec(t);
    if (qm || q2) {
      const isNewBlock = !cur || cur.options.length >= 2 || cur.correct >= 0 || cur.tf !== null || cur.options.length === 0;
      if (isNewBlock) {
        finish();
        cur = { number: qm ? Number(digits(qm[1])) : null, text: (qm ? qm[2] : q2![1]).trim(), options: [], correct: -1, tf: null, explanation: "" };
        continue;
      }
    }

    if (!cur) continue;
    if (HEADING_RE.test(t) || (t.length < 40 && t === t.toUpperCase() && /[A-Z]/.test(t) && cur.options.length)) continue;
    if (cur.options.length) cur.options[cur.options.length - 1].text += " " + t;
    else cur.text += " " + t;
  }
  finish();

  // Answer key laid out as a table or in columns ("| 1 | B | 14 | D |", "6C19A", one cell per line):
  // read the whole key block as a stream of numbers and single letters, and pair each number with the letter after it.
  if (keyBlob) {
    const toks: { n?: number; l?: string }[] = [];
    const TOK = /(\d{1,3})|(?<![A-Za-z])([A-Fa-f])(?![A-Za-z])/g;
    let m: RegExpExecArray | null;
    while ((m = TOK.exec(keyBlob))) toks.push(m[1] ? { n: Number(m[1]) } : { l: m[2] });
    for (let i = 0; i + 1 < toks.length; i++) {
      if (toks[i].n !== undefined && toks[i + 1].l !== undefined && !keyMap.has(toks[i].n!)) keyMap.set(toks[i].n!, letterIndex(toks[i + 1].l!));
    }
  }

  out.forEach((q) => {
    if (q.needsAnswer && q.number !== null && keyMap.has(q.number)) {
      const k = keyMap.get(q.number)!;
      if (k >= 0 && k < q.options.length) {
        q.options.forEach((o, i) => (o.isCorrect = i === k));
        q.needsAnswer = false;
      }
    }
  });
  return { questions: out.slice(0, 200), skipped };
}
