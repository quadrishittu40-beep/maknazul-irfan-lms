/* Staff payroll: month names, payslip and payroll-sheet PDFs, and the payslip e-mail. */
import fs from "fs";
import path from "path";
import { sendMail } from "./mail.service";

const FONT_DIR = path.resolve(__dirname, "../../fonts");
const GREEN = "#064e3b";
const GOLD = "#b8932a";
const GREY = "#555555";
const ASSETS = path.resolve(__dirname, "../../web/assets");
const LOGO_PATH = path.join(ASSETS, "logo.png");
/* Put the bursar's signature image at web/assets/bursar-signature.png and it appears on every payslip and payroll sheet */
const BURSAR_SIGNATURE_TEXT = "olaAllah";
const BURSAR_SIGNATURE_PATH = path.join(ASSETS, "bursar-signature.png");

function signatureBlock(doc: any, x: number, y: number, label: string, withImage: boolean) {
  if (withImage) {
    try {
      if (false && fs.existsSync(BURSAR_SIGNATURE_PATH)) {
        doc.image(BURSAR_SIGNATURE_PATH, x + 10, y - 44, { fit: [120, 42], align: "center", valign: "bottom" });
      } else {
        doc.fillColor("#1d2f9a").font("Times-BoldItalic").fontSize(24).text(BURSAR_SIGNATURE_TEXT, x, y - 32, { width: 140, align: "center", lineBreak: false });
      }
    } catch { /* optional */ }
  }
  doc.lineWidth(0.8).strokeColor(GREEN).moveTo(x, y).lineTo(x + 140, y).stroke();
  doc.fillColor(GREY).font("Body-Bold").fontSize(9).text(label, x, y + 4, { width: 140, align: "center", lineBreak: false });
}

export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function num(v: any): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

export function naira(v: any): string {
  return "₦" + Math.round(num(v)).toLocaleString("en-NG");
}

/* "2026-12" -> "December 2026" */
export function periodLabel(period: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (!m) return period;
  return `${MONTHS[Math.max(0, Math.min(11, Number(m[2]) - 1))]} ${m[1]}`;
}

export function validPeriod(p: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
}

export function currentPeriodLagos(): string {
  const d = new Date(Date.now() + 3600000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function netPay(basic: any, allowances: any, bonus: any, deductions: any): number {
  return Math.max(0, num(basic) + num(allowances) + num(bonus) - num(deductions));
}

export function maskAccount(a?: string | null): string {
  const s = String(a || "");
  return s.length > 4 ? "******" + s.slice(-4) : s;
}

function newDoc(): any {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const PDFDocument = require("pdfkit");
  const doc = new PDFDocument({ size: "A4", margin: 50 });
  doc.registerFont("Body", path.join(FONT_DIR, "DejaVuSans.ttf"));
  doc.registerFont("Body-Bold", path.join(FONT_DIR, "DejaVuSans-Bold.ttf"));
  return doc;
}

function collect(doc: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

function header(doc: any, title: string, sub: string) {
  const w = doc.page.width;
  try {
    if (fs.existsSync(LOGO_PATH)) doc.image(LOGO_PATH, 50, 30, { fit: [66, 66] });
  } catch { /* logo is optional */ }
  doc.fillColor(GREEN).font("Body-Bold").fontSize(13).text("MAKNAZUL IRFAN ONLINE ISLAMIC & ARABIC INSTITUTE", 126, 40, { width: w - 176 });
  doc.fillColor(GOLD).font("Body-Bold").fontSize(12).text(title, 126, 76, { width: w - 176 });
  doc.moveTo(50, 106).lineTo(w - 50, 106).lineWidth(2).strokeColor(GOLD).stroke();
  doc.fillColor("#111111").font("Body-Bold").fontSize(13).text(sub, 50, 118, { width: w - 100, align: "center" });
  doc.y = 142;
}

export type LineData = {
  id: string;
  staffName: string;
  staffRole: string;
  email: string;
  basic: any;
  allowances: any;
  bonus: any;
  deductions: any;
  net: any;
  bankName?: string | null;
  accountNumber?: string | null;
  accountName?: string | null;
  note?: string | null;
  status: string;
  paidAt?: Date | null;
  reference?: string | null;
};

const ROLE_NAME: Record<string, string> = { ADMIN: "Administrator", TEACHER: "Teacher", BURSAR: "Bursar" };

export async function payslipPdf(line: LineData, period: string): Promise<Buffer> {
  const doc = newDoc();
  const done = collect(doc);
  header(doc, "PAYSLIP", periodLabel(period));
  const left = 50;
  let y = 160;
  const row = (k: string, v: string) => {
    doc.font("Body-Bold").fontSize(10).fillColor(GREEN).text(k, left, y, { width: 150 });
    doc.font("Body").fontSize(11).fillColor("#111111").text(v || "-", left + 155, y, { width: 340 });
    y += 22;
  };
  row("Staff name", line.staffName);
  row("Position", ROLE_NAME[line.staffRole] || line.staffRole);
  row("Pay period", periodLabel(period));
  row("Bank", line.bankName || "-");
  row("Account name", line.accountName || "-");
  row("Account number", maskAccount(line.accountNumber) || "-");
  y += 8;

  const tw = doc.page.width - 100;
  const line2 = (label: string, amt: string, bold = false, shade = false) => {
    if (shade) doc.rect(left, y - 4, tw, 24).fill("#e8f3ee");
    doc.fillColor("#111111").font(bold ? "Body-Bold" : "Body").fontSize(11).text(label, left + 8, y, { width: tw - 160 });
    doc.text(amt, left + tw - 150, y, { width: 142, align: "right" });
    y += 26;
  };
  doc.rect(left, y - 4, tw, 24).fill(GREEN);
  doc.fillColor("#ffffff").font("Body-Bold").fontSize(11).text("Description", left + 8, y);
  doc.text("Amount", left + tw - 150, y, { width: 142, align: "right" });
  y += 28;
  line2("Basic salary", naira(line.basic));
  line2("Allowances", naira(line.allowances));
  if (num(line.bonus) > 0) line2("Bonus", naira(line.bonus));
  const gross = num(line.basic) + num(line.allowances) + num(line.bonus);
  line2("Gross pay", naira(gross), true);
  if (num(line.deductions) > 0) line2("Deductions" + (line.note ? ` (${line.note})` : ""), "- " + naira(line.deductions));
  line2("NET PAY", naira(line.net), true, true);
  y += 10;
  doc.font("Body").fontSize(10).fillColor(GREY);
  if (line.status === "PAID") {
    doc.text(
      `Paid on ${line.paidAt ? new Date(line.paidAt).toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric", timeZone: "Africa/Lagos" }) : "-"}` +
        (line.reference ? `   |   Reference: ${line.reference}` : ""),
      left, y, { width: tw }
    );
  } else {
    doc.text("Status: awaiting payment", left, y, { width: tw });
  }
  signatureBlock(doc, left + tw - 150, Math.max(y + 70, 640), "BURSAR", true);
  doc.font("Body").fontSize(8).fillColor(GREY).text("This payslip is computer generated and valid without a signature.", left, 770, { width: tw, align: "center" });
  doc.end();
  return done;
}

export async function payrollSheetPdf(period: string, status: string, lines: LineData[]): Promise<Buffer> {
  const doc = newDoc();
  const done = collect(doc);
  header(doc, "STAFF PAYROLL SHEET", `${periodLabel(period)}  (${status})`);
  const left = 40;
  const cols = [
    { t: "#", w: 22, a: "left" },
    { t: "Staff", w: 130, a: "left" },
    { t: "Basic", w: 62, a: "right" },
    { t: "Allow.", w: 56, a: "right" },
    { t: "Bonus", w: 52, a: "right" },
    { t: "Deduct.", w: 54, a: "right" },
    { t: "Net pay", w: 70, a: "right" },
    { t: "Paid", w: 36, a: "center" }
  ];
  let y = 150;
  const head = () => {
    doc.rect(left, y - 3, 482, 20).fill(GREEN);
    let x = left;
    doc.fillColor("#ffffff").font("Body-Bold").fontSize(8);
    cols.forEach((c) => { doc.text(c.t, x + 2, y + 2, { width: c.w - 4, align: c.a as any }); x += c.w; });
    y += 22;
  };
  head();
  const tot = { basic: 0, allowances: 0, bonus: 0, deductions: 0, net: 0 };
  lines.forEach((l, i) => {
    if (y > 740) { doc.addPage(); y = 50; head(); }
    tot.basic += num(l.basic); tot.allowances += num(l.allowances); tot.bonus += num(l.bonus); tot.deductions += num(l.deductions); tot.net += num(l.net);
    const cells = [String(i + 1), l.staffName, naira(l.basic), naira(l.allowances), naira(l.bonus), naira(l.deductions), naira(l.net), l.status === "PAID" ? "Yes" : "No"];
    let x = left;
    doc.fillColor("#111111").font("Body").fontSize(8);
    cells.forEach((c, k) => { doc.text(c, x + 2, y, { width: cols[k].w - 4, align: cols[k].a as any, lineBreak: false, ellipsis: true }); x += cols[k].w; });
    y += 18;
    doc.moveTo(left, y - 3).lineTo(left + 482, y - 3).strokeColor("#dddddd").lineWidth(0.5).stroke();
  });
  if (y > 730) { doc.addPage(); y = 50; }
  y += 6;
  const cells = ["", "TOTAL", naira(tot.basic), naira(tot.allowances), naira(tot.bonus), naira(tot.deductions), naira(tot.net), ""];
  let x = left;
  doc.fillColor(GREEN).font("Body-Bold").fontSize(8);
  cells.forEach((c, k) => { doc.text(c, x + 2, y, { width: cols[k].w - 4, align: cols[k].a as any, lineBreak: false }); x += cols[k].w; });
  y += 70;
  if (y > 760) { doc.addPage(); y = 120; }
  signatureBlock(doc, left, y, "PREPARED BY (BURSAR)", true);
  signatureBlock(doc, left + 340, y, "APPROVED BY (ADMIN)", false);
  doc.end();
  return done;
}

export function transfersCsv(lines: LineData[]): string {
  const q = (v: any) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
  const rows = [["Account name", "Bank", "Account number", "Amount (NGN)", "Narration"].map(q).join(",")];
  for (const l of lines) {
    rows.push([l.accountName || l.staffName, l.bankName || "", l.accountNumber || "", Math.round(num(l.net)), "Salary - " + l.staffName].map(q).join(","));
  }
  return "﻿" + rows.join("\r\n");
}

export async function emailPayslip(line: LineData, period: string): Promise<boolean> {
  if (!line.email) return false;
  try {
    const pdf = await payslipPdf(line, period);
    const first = String(line.staffName).split(" ")[0] || "Staff";
    return await sendMail(
      line.email,
      `Your payslip for ${periodLabel(period)}`,
      `Assalamu alaikum ${first},\n\nYour salary for ${periodLabel(period)} has been paid.\n\nNet pay: ${naira(line.net)}\n` +
        (line.reference ? `Reference: ${line.reference}\n` : "") +
        `\nYour payslip is attached as a PDF.\n\nJazakumullahu khayran.\nMAKNAZUL IRFAN ACADEMY`,
      [{ filename: `payslip-${period}.pdf`, content: pdf }]
    );
  } catch (e) {
    console.error("payslip email failed:", e);
    return false;
  }
}
