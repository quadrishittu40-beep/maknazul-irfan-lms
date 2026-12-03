/* Sends email. Uses the Brevo web API (works on Render's free plan, which blocks SMTP ports)
   when BREVO_API_KEY is set, otherwise falls back to SMTP_* settings. Never throws. */
export function mailConfigured(): boolean {
  return Boolean(
    (process.env.BREVO_API_KEY && (process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER)) ||
      (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
  );
}

async function sendViaBrevo(to: string, subject: string, text: string): Promise<boolean> {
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
      textContent: text
    })
  });
  if (!res.ok) {
    console.error("Brevo email failed:", res.status, await res.text().catch(() => ""));
    return false;
  }
  return true;
}

export async function sendMail(to: string, subject: string, text: string): Promise<boolean> {
  if (!mailConfigured()) return false;
  try {
    if (process.env.BREVO_API_KEY) return await sendViaBrevo(to, subject, text);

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
      text
    });
    return true;
  } catch (e) {
    console.error("sendMail failed:", e);
    return false;
  }
}
