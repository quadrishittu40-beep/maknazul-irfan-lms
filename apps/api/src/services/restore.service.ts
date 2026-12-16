import zlib from "zlib";
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";

/* Restores records from a backup file made by the Data backup feature.
   SAFE BY DESIGN: it only ADDS records that are missing. Nothing is deleted and nothing that already exists is changed.
   Everything is applied in one transaction: if any part fails, nothing is restored. */

type Model = (typeof Prisma.dmmf.datamodel.models)[number];

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const models = (): Model[] => Prisma.dmmf.datamodel.models as unknown as Model[];

/* Parents before children, so foreign keys are satisfied. */
function insertOrder(): Model[] {
  const all = models();
  const byName = new Map(all.map((m) => [m.name, m]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  const out: Model[] = [];
  const visit = (m: Model) => {
    if (done.has(m.name) || visiting.has(m.name)) return;
    visiting.add(m.name);
    for (const f of m.fields as any[]) {
      if (f.kind === "object" && f.relationFromFields && f.relationFromFields.length && f.type !== m.name) {
        const dep = byName.get(f.type);
        if (dep) visit(dep);
      }
    }
    visiting.delete(m.name);
    done.add(m.name);
    out.push(m);
  };
  all.forEach(visit);
  return out;
}

/* The daily e-mail is a PDF report with the backup saved inside it (stored uncompressed). Take the backup file back out. */
function extractFromPdf(buf: Buffer): Buffer {
  const marker = buf.indexOf("/Type /EmbeddedFile");
  if (marker < 0) throw new Error("This PDF does not contain a backup. Use the PDF report from the daily backup e-mail.");
  const start = buf.indexOf("stream\n", marker);
  if (start < 0) throw new Error("This PDF could not be read.");
  const from = start + "stream\n".length;
  const end = buf.indexOf("endstream", from);
  if (end < 0) throw new Error("This PDF could not be read.");
  let slice = buf.subarray(from, end);
  if (slice[slice.length - 1] === 0x0a) slice = slice.subarray(0, slice.length - 1);
  return slice;
}

export function parseBackup(input: Buffer): { tables: Record<string, any[]>; createdAt: string | null } {
  if (!input || !input.length) throw new Error("The file is empty.");
  let buf = input;
  if (buf.subarray(0, 4).toString("latin1") === "%PDF") buf = extractFromPdf(buf);
  let text: string;
  try {
    text = (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf, { maxOutputLength: 300 * 1024 * 1024 }) : buf).toString("utf8");
  } catch {
    throw new Error("This file could not be opened. Use the PDF report from the daily backup e-mail, or a .json.gz file made by 'Download backup'.");
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("This file is not a valid backup.");
  }
  if (!data || data.app !== "maknazul-irfan-lms" || typeof data.tables !== "object") {
    throw new Error("This is not a Maknazul Irfan backup file.");
  }
  return { tables: data.tables, createdAt: data.createdAt || null };
}

/* Turns stored JSON values back into what Prisma expects, and drops fields the current schema no longer has. */
function decodeRow(m: Model, row: any) {
  const out: any = {};
  for (const f of m.fields as any[]) {
    if (f.kind === "object") continue;
    if (!(f.name in row)) continue;
    let v = row[f.name];
    if (v === null || v === undefined) {
      out[f.name] = null;
      continue;
    }
    if (f.type === "DateTime") v = new Date(v);
    else if (f.type === "BigInt") v = BigInt(v);
    else if (f.type === "Bytes") v = v && v.__bytes ? Buffer.from(v.__bytes, "base64") : v;
    out[f.name] = v;
  }
  return out;
}

function idField(m: Model): string | null {
  const ids = (m.fields as any[]).filter((f) => f.isId);
  return ids.length === 1 ? ids[0].name : null;
}

export async function previewRestore(buf: Buffer) {
  const { tables, createdAt } = parseBackup(buf);
  const rows: { table: string; inFile: number; missing: number | null }[] = [];
  let totalMissing = 0;
  const unknown: string[] = [];
  for (const name of Object.keys(tables)) if (!models().some((m) => m.name === name)) unknown.push(name);

  for (const m of insertOrder()) {
    const list = Array.isArray(tables[m.name]) ? tables[m.name] : [];
    if (!list.length) continue;
    const key = idField(m);
    let missing: number | null = null;
    if (key) {
      const existing = await (prisma as any)[lowerFirst(m.name)].findMany({ select: { [key]: true } });
      const have = new Set(existing.map((r: any) => String(r[key])));
      missing = list.filter((r: any) => !have.has(String(r[key]))).length;
      totalMissing += missing;
    }
    rows.push({ table: m.name, inFile: list.length, missing });
  }
  return { createdAt, rows, totalMissing, unknownTables: unknown };
}

export async function applyRestore(buf: Buffer) {
  const { tables } = parseBackup(buf);
  const order = insertOrder();
  const added: Record<string, number> = {};
  await prisma.$transaction(
    async (tx: any) => {
      for (const m of order) {
        const list = Array.isArray(tables[m.name]) ? tables[m.name] : [];
        if (!list.length) continue;
        const data = list.map((r: any) => decodeRow(m, r));
        let n = 0;
        for (let i = 0; i < data.length; i += 500) {
          const res = await tx[lowerFirst(m.name)].createMany({ data: data.slice(i, i + 500), skipDuplicates: true });
          n += res.count;
        }
        if (n) added[m.name] = n;
      }
    },
    { timeout: 180000, maxWait: 15000 }
  );
  const total = Object.values(added).reduce((t, n) => t + n, 0);
  console.log("Restore applied:", JSON.stringify(added));
  return { added, total };
}
