/* Sends email. Uses the Brevo web API (works on Render's free plan, which blocks SMTP ports)
   when BREVO_API_KEY is set, otherwise falls back to SMTP_* settings. Never throws. */
import { prisma } from "../config/prisma";

/* Young applicants with no e-mail of their own get a private placeholder login address.
   Anything addressed to it is delivered to the parent/guardian e-mail saved on the student record. */
export const NOEMAIL_DOMAIN = "noemail.maknazul.local";

async function realRecipient(to: string): Promise<string | null> {
  if (!to.toLowerCase().endsWith("@" + NOEMAIL_DOMAIN)) return to;
  try {
    const u = await prisma.user.findUnique({ where: { email: to.toLowerCase() }, select: { studentProfile: { select: { guardianEmail: true } } } });
    return (u && (u.studentProfile as any)?.guardianEmail) || null;
  } catch {
    return null;
  }
}

export function mailConfigured(): boolean {
  return Boolean(
    (process.env.BREVO_API_KEY && (process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER)) ||
      (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
  );
}

export type MailAttachment = { filename: string; content: Buffer };

async function sendViaBrevo(to: string, subject: string, text: string, attachments?: MailAttachment[]): Promise<boolean> {
  const senderEmail = process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER || "";
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": String(process.env.BREVO_API_KEY),
      "content-type": "application/json",
      accept: "application/json"
    },
    body: JSON.stringify({
      sender: { name: process.env.MAIL_FROM_NAME || "MAKNAZUL IRFAN ACADEMY", email: senderEmail },
      to: [{ email: to }],
      subject,
      textContent: text,
      ...(attachments && attachments.length
        ? { attachment: attachments.map((a) => ({ name: a.filename, content: a.content.toString("base64") })) }
        : {})
    })
  });
  if (!res.ok) {
    console.error("Brevo email failed:", res.status, await res.text().catch(() => ""));
    return false;
  }
  return true;
}

export async function sendMail(to: string, subject: string, text: string, attachments?: MailAttachment[]): Promise<boolean> {
  if (!mailConfigured()) return false;
  const target = await realRecipient(to);
  if (!target) return false;
  to = target;
  try {
    if (process.env.BREVO_API_KEY) return await sendViaBrevo(to, subject, text, attachments);

    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const nodemailer = require("nodemailer");
    const port = Number(process.env.SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    });
    await transporter.sendMail({
      from: process.env.SMTP_FROM || `"MAKNAZUL IRFAN ACADEMY" <${process.env.SMTP_USER}>`,
      to,
      subject,
      text,
      attachments: (attachments || []).map((a) => ({ filename: a.filename, content: a.content }))
    });
    return true;
  } catch (e) {
    console.error("sendMail failed:", e);
    return false;
  }
}
