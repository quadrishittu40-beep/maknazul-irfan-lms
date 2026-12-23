import crypto from "crypto";

import { prisma } from "../config/prisma";
import { env } from "../config/env";
import { feeForLevel, currentPeriod, periodInfo } from "./termfee.service";
import { NOEMAIL_DOMAIN } from "./mail.service";

type PaystackInitializeResponse = {
  status: boolean;
  message: string;
  data?: {
    authorization_url: string;
    access_code: string;
    reference: string;
  };
};

type PaystackVerifyResponse = {
  status: boolean;
  message: string;
  data?: {
    status: string;
    reference: string;
    amount: number;
    currency: string;
    customer?: {
      email?: string;
    };
    metadata?: Record<string, unknown>;
  };
};

function getPaystackSecretKey(): string {
  const key = process.env.PAYSTACK_SECRET_KEY;

  if (!key) {
    throw new Error("PAYSTACK_SECRET_KEY is not configured.");
  }

  /* Remove hidden characters (spaces, direction marks) that get copied along with the key on phones. */
  const clean = key.replace(/[^\x21-\x7E]/g, "");

  if (!clean) {
    throw new Error("PAYSTACK_SECRET_KEY is not configured.");
  }

  return clean;
}

function generateReference(): string {
  return `MIA-${Date.now()}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
}

/* Email given to Paystack. A young applicant with no email of their own pays with the parent/guardian email. */
function payerEmail(student: { guardianEmail?: string | null; user: { email: string } }): string {
  const e = student.user.email;
  if (e.toLowerCase().endsWith("@" + NOEMAIL_DOMAIN)) {
    if (student.guardianEmail) return student.guardianEmail;
    throw new Error("A parent or guardian email is needed for card payment. Please contact the academy.");
  }
  return e;
}

async function paystackRequest<T>(endpoint: string, options: RequestInit): Promise<T> {
  const response = await fetch(`https://api.paystack.co${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${getPaystackSecretKey()}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json();

  if (!response.ok) {
    throw new Error(data?.message || "Paystack request failed.");
  }

  return data as T;
}

export async function initializeCoursePayment(userId: string, courseId: string, callbackUrl?: string) {
  const student = await prisma.studentProfile.findUnique({
    where: { userId },
    include: { user: true }
  });

  if (!student) {
    throw new Error("Student profile not found.");
  }

  if (student.status !== "APPROVED" && student.status !== "ENROLLED") {
    throw new Error("Your student account is not approved for enrollment.");
  }

  const course = await prisma.course.findUnique({ where: { id: courseId } });

  if (!course) {
    throw new Error("Course not found.");
  }

  if (course.status !== "PUBLISHED") {
    throw new Error("This course is not currently available.");
  }

  /* The current LMS treats a course with a null price as free. */
  const amount = Number((course as any).price ?? 0);

  if (amount <= 0) {
    throw new Error("This course does not require payment.");
  }

  const existingEnrollment = await prisma.courseEnrollment.findUnique({
    where: { studentId_courseId: { studentId: student.id, courseId } }
  });

  if (existingEnrollment) {
    throw new Error("You are already enrolled in this course.");
  }

  const existingPayment = await prisma.payment.findFirst({
    where: { studentId: student.id, courseId, status: "PAID" }
  });

  if (existingPayment) {
    throw new Error("This course has already been paid for.");
  }

  const email = payerEmail(student as any);
  const reference = generateReference();

  /* Paystack amounts are expressed in the smallest currency unit (NGN 5,000 = 500000 kobo). */
  const amountInKobo = Math.round(amount * 100);

  const payment = await prisma.payment.create({
    data: {
      studentId: student.id,
      courseId,
      amount,
      currency: "NGN",
      status: "PENDING",
      provider: "PAYSTACK",
      reference
    } as any
  });

  try {
    const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify({
        email,
        amount: amountInKobo,
        currency: "NGN",
        reference,
        callback_url: callbackUrl || `${env.APP_URL}/payments.html`,
        metadata: { paymentId: payment.id, studentId: student.id, courseId }
      })
    });

    if (!result.status || !result.data) {
      throw new Error(result.message || "Unable to initialize payment.");
    }

    return {
      payment,
      authorizationUrl: result.data.authorization_url,
      accessCode: result.data.access_code,
      reference: result.data.reference
    };
  } catch (error) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: "FAILED" } as any
    });

    throw error;
  }
}

export async function verifyCoursePayment(userId: string, reference: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId } });

  if (!student) {
    throw new Error("Student profile not found.");
  }

  const payment = await prisma.payment.findFirst({
    where: { reference, studentId: student.id },
    include: { course: true }
  });

  if (!payment) {
    throw new Error("Payment record not found.");
  }

  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );

  if (!result.status || !result.data) {
    throw new Error(result.message || "Unable to verify payment.");
  }

  const transaction = result.data;

  const expectedAmount = Math.round(Number((payment as any).amount) * 100);

  if (transaction.reference !== payment.reference) {
    throw new Error("Payment reference mismatch.");
  }

  if (transaction.currency !== payment.currency) {
    throw new Error("Payment currency mismatch.");
  }

  if (transaction.amount !== expectedAmount) {
    throw new Error("Payment amount mismatch.");
  }

  if (transaction.status !== "success") {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: "FAILED" } as any
    });

    throw new Error("Payment was not successful.");
  }

  const updatedPayment = await prisma.$transaction(async (tx) => {
    const updated = await tx.payment.update({
      where: { id: payment.id },
      data: { status: "PAID" } as any
    });

    await tx.courseEnrollment.upsert({
      where: { studentId_courseId: { studentId: student.id, courseId: payment.courseId } },
      create: { studentId: student.id, courseId: payment.courseId },
      update: {}
    });

    if (student.status === "APPROVED") {
      await tx.studentProfile.update({
        where: { id: student.id },
        data: { status: "ENROLLED" }
      });
    }

    await tx.notification.create({
      data: {
        userId,
        type: "SYSTEM",
        title: "Payment Successful",
        message: `Your payment for "${payment.course.title}" was successful. You are now enrolled in the course.`
      } as any
    });

    return updated;
  });

  return { payment: updatedPayment, course: payment.course, enrollment: true };
}

export async function verifyPaystackWebhook(rawBody: string, signature: string): Promise<boolean> {
  const secret = getPaystackSecretKey();

  const expectedSignature = crypto.createHmac("sha512", secret).update(rawBody).digest("hex");

  const expected = Buffer.from(expectedSignature);
  const received = Buffer.from(signature);

  if (expected.length !== received.length) {
    return false;
  }

  return crypto.timingSafeEqual(expected, received);
}

export async function processPaystackWebhook(payload: any) {
  if (payload?.event !== "charge.success") {
    return { processed: false };
  }

  const reference = payload?.data?.reference;

  if (!reference) {
    throw new Error("Webhook payment reference is missing.");
  }

  /* Admission fee paid before registration */
  if (String(reference).startsWith("REG-")) {
    const rp = await prisma.registrationPayment.findUnique({ where: { reference } });
    if (!rp) return { processed: false };
    if (rp.status === "PAID") return { processed: true, alreadyProcessed: true };
    if (
      payload.data.amount !== Math.round(Number(rp.amount) * 100) ||
      payload.data.currency !== "NGN"
    ) {
      throw new Error("Webhook payment amount or currency mismatch.");
    }
    await prisma.registrationPayment.update({ where: { id: rp.id }, data: { status: "PAID" } });
    return { processed: true };
  }

  /* Quarterly tuition fee */
  if (String(reference).startsWith("TRM-")) {
    const fee = await prisma.termFee.findUnique({
      where: { reference },
      include: { student: { select: { userId: true } } }
    });
    if (!fee) return { processed: false };
    if (fee.status === "PAID") return { processed: true, alreadyProcessed: true };
    if (
      payload.data.amount !== Math.round(Number(fee.amount) * 100) ||
      payload.data.currency !== "NGN"
    ) {
      throw new Error("Webhook payment amount or currency mismatch.");
    }
    await prisma.termFee.update({ where: { id: fee.id }, data: { status: "PAID", paidAt: new Date() } });
    await prisma.notification.create({
      data: {
        userId: fee.student.userId,
        type: "PAYMENT",
        title: "Quarterly fee received",
        message: `Your quarterly fee for ${periodInfo(fee.period).label} was received. You now have full access.`
      }
    });
    return { processed: true };
  }

  /* Exam registration fee */
  if (String(reference).startsWith("EXM-")) {
    const reg = await prisma.examRegistration.findUnique({
      where: { reference },
      include: { student: { select: { userId: true } } }
    });
    if (!reg) return { processed: false };
    if (reg.status === "PAID") return { processed: true, alreadyProcessed: true };
    if (
      payload.data.amount !== Math.round(Number(reg.amount) * 100) ||
      payload.data.currency !== "NGN"
    ) {
      throw new Error("Webhook payment amount or currency mismatch.");
    }
    await prisma.examRegistration.update({ where: { id: reg.id }, data: { status: "PAID", paidAt: new Date() } });
    await prisma.notification.create({
      data: {
        userId: reg.student.userId,
        type: "PAYMENT",
        title: "Exam registration fee received",
        message: "Your exam registration fee was received. You can now choose your exam subjects."
      }
    });
    return { processed: true };
  }

  /* Certificate fee */
  if (String(reference).startsWith("CRT-")) {
    const cert = await prisma.certificate.findUnique({
      where: { feeReference: reference },
      include: { student: { select: { userId: true } } }
    });
    if (!cert) return { processed: false };
    if (cert.feeStatus === "PAID") return { processed: true, alreadyProcessed: true };
    if (
      payload.data.amount !== Math.round(Number(cert.feeAmount || 0) * 100) ||
      payload.data.currency !== "NGN"
    ) {
      throw new Error("Webhook payment amount or currency mismatch.");
    }
    await prisma.certificate.update({ where: { id: cert.id }, data: { feeStatus: "PAID", feePaidAt: new Date() } });
    await prisma.notification.create({
      data: {
        userId: cert.student.userId,
        type: "PAYMENT",
        title: "Certificate fee received",
        message: "Your certificate fee was received. You can now download your certificate."
      }
    });
    return { processed: true };
  }

  /* Admission fee paid from the student dashboard */
  if (String(reference).startsWith("ADM-")) {
    const fee = await prisma.admissionFee.findUnique({
      where: { reference },
      include: { student: { select: { userId: true } } }
    });
    if (!fee) return { processed: false };
    if (fee.status === "PAID") return { processed: true, alreadyProcessed: true };
    if (
      payload.data.amount !== Math.round(Number(fee.amount) * 100) ||
      payload.data.currency !== fee.currency
    ) {
      throw new Error("Webhook payment amount or currency mismatch.");
    }
    await prisma.admissionFee.update({
      where: { id: fee.id },
      data: { status: "PAID", paidAt: new Date() }
    });
    await prisma.notification.create({
      data: {
        userId: fee.student.userId,
        type: "PAYMENT",
        title: "Admission fee received",
        message: "Your admission fee was received. The academy will now review and approve your admission."
      }
    });
    return { processed: true };
  }

  const payment = await prisma.payment.findUnique({
    where: { reference },
    include: { course: true, student: true }
  });

  if (!payment) {
    throw new Error("Payment record not found.");
  }

  if (payment.status === "PAID") {
    return { processed: true, alreadyProcessed: true };
  }

  const expectedAmount = Math.round(Number((payment as any).amount) * 100);

  if (payload.data.amount !== expectedAmount || payload.data.currency !== payment.currency) {
    throw new Error("Webhook payment amount or currency mismatch.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: "PAID" } as any
    });

    await tx.courseEnrollment.upsert({
      where: { studentId_courseId: { studentId: payment.studentId, courseId: payment.courseId } },
      create: { studentId: payment.studentId, courseId: payment.courseId },
      update: {}
    });

    if (payment.student.status === "APPROVED") {
      await tx.studentProfile.update({
        where: { id: payment.studentId },
        data: { status: "ENROLLED" }
      });
    }

    await tx.notification.create({
      data: {
        userId: payment.student.userId,
        type: "SYSTEM",
        title: "Payment Successful",
        message: `Your payment for "${payment.course.title}" was successful. You are now enrolled in the course.`
      } as any
    });
  });

  return { processed: true };
}

/* ---------------- Admission fee (Paystack) ---------------- */

export const ADMISSION_FEE_AMOUNT = Number(process.env.ADMISSION_FEE || 10000);

export async function initializeAdmissionPayment(userId: string, callbackUrl?: string) {
  const student = await prisma.studentProfile.findUnique({
    where: { userId },
    include: { user: true, admissionFee: true }
  });
  if (!student) throw new Error("Student profile not found.");
  if (student.admissionFee?.status === "PAID") {
    throw new Error("Your admission fee has already been paid.");
  }

  const email = payerEmail(student as any);
  const reference = `ADM-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  await prisma.admissionFee.upsert({
    where: { studentId: student.id },
    create: { studentId: student.id, amount: ADMISSION_FEE_AMOUNT, status: "PENDING", provider: "PAYSTACK", reference },
    update: { status: "PENDING", provider: "PAYSTACK", reference, amount: ADMISSION_FEE_AMOUNT }
  });

  const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      amount: Math.round(ADMISSION_FEE_AMOUNT * 100),
      currency: "NGN",
      reference,
      callback_url: callbackUrl || `${env.APP_URL}/admission.html`,
      metadata: { type: "ADMISSION", studentId: student.id }
    })
  });
  if (!result.status || !result.data) {
    throw new Error(result.message || "Unable to start the payment.");
  }
  return { authorizationUrl: result.data.authorization_url, reference };
}

export async function verifyAdmissionPayment(userId: string, reference: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, include: { admissionFee: true } });
  const fee = student?.admissionFee;
  if (!student || !fee || fee.reference !== reference) throw new Error("Payment record not found.");
  if (fee.status === "PAID") return fee;

  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );
  const tx = result.data;
  if (!result.status || !tx) throw new Error(result.message || "Unable to verify payment.");
  if (tx.reference !== fee.reference || tx.currency !== fee.currency || tx.amount !== Math.round(Number(fee.amount) * 100)) {
    throw new Error("Payment details do not match.");
  }
  if (tx.status !== "success") throw new Error("Payment was not successful.");

  const updated = await prisma.admissionFee.update({
    where: { id: fee.id },
    data: { status: "PAID", paidAt: new Date() }
  });
  await prisma.notification.create({
    data: {
      userId,
      type: "PAYMENT",
      title: "Admission fee received",
      message: "Your admission fee was received. The academy will now review and approve your admission."
    }
  });
  return updated;
}


/* ---------------- Admission fee paid BEFORE registration ---------------- */

export async function initializeRegistrationPayment(email: string, callbackUrl?: string) {
  const clean = email.trim().toLowerCase();
  const reference = `REG-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  await prisma.registrationPayment.create({
    data: { email: clean, amount: ADMISSION_FEE_AMOUNT, reference }
  });
  const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email: clean,
      amount: Math.round(ADMISSION_FEE_AMOUNT * 100),
      currency: "NGN",
      reference,
      callback_url: callbackUrl || `${env.APP_URL}/register.html`,
      metadata: { type: "REGISTRATION" }
    })
  });
  if (!result.status || !result.data) {
    throw new Error(result.message || "Unable to start the payment.");
  }
  return { authorizationUrl: result.data.authorization_url, reference };
}

export async function verifyRegistrationPayment(reference: string) {
  const rp = await prisma.registrationPayment.findUnique({ where: { reference } });
  if (!rp) throw new Error("Payment record not found.");
  if (rp.status === "PAID") return rp;
  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );
  const tx = result.data;
  if (!result.status || !tx) throw new Error(result.message || "Unable to verify payment.");
  if (tx.reference !== rp.reference || tx.currency !== "NGN" || tx.amount !== Math.round(Number(rp.amount) * 100)) {
    throw new Error("Payment details do not match.");
  }
  if (tx.status !== "success") throw new Error("Payment was not successful.");
  return prisma.registrationPayment.update({ where: { id: rp.id }, data: { status: "PAID" } });
}


/* ---------------- Exam registration fee (Paystack) ---------------- */

export async function initializeExamPayment(userId: string, sessionId: string, callbackUrl?: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, include: { user: true } });
  if (!student) throw new Error("Student profile not found.");
  const session = await prisma.examSession.findUnique({ where: { id: sessionId } });
  if (!session || !session.active) throw new Error("This exam registration is not open.");
  const now = new Date();
  if ((session.opensAt && now < session.opensAt) || (session.closesAt && now > session.closesAt)) {
    throw new Error("Exam registration is closed for this session.");
  }
  const existing = await prisma.examRegistration.findUnique({
    where: { examSessionId_studentId: { examSessionId: session.id, studentId: student.id } }
  });
  if (existing?.status === "PAID") throw new Error("You have already paid for this exam registration.");

  const amount = Number(session.fee);
  if (amount <= 0) throw new Error("This exam has no fee. Open the registration page to continue.");

  const email = payerEmail(student as any);
  const reference = `EXM-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  await prisma.examRegistration.upsert({
    where: { examSessionId_studentId: { examSessionId: session.id, studentId: student.id } },
    create: { examSessionId: session.id, studentId: student.id, amount, status: "PENDING", provider: "PAYSTACK", reference },
    update: { amount, status: "PENDING", provider: "PAYSTACK", reference }
  });

  const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      amount: Math.round(amount * 100),
      currency: "NGN",
      reference,
      callback_url: callbackUrl || `${env.APP_URL}/exam-register.html`,
      metadata: { type: "EXAM_REGISTRATION", studentId: student.id, sessionId: session.id }
    })
  });
  if (!result.status || !result.data) throw new Error(result.message || "Unable to start the payment.");
  return { authorizationUrl: result.data.authorization_url, reference };
}

export async function verifyExamPayment(userId: string, reference: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, select: { id: true } });
  const reg = student ? await prisma.examRegistration.findUnique({ where: { reference } }) : null;
  if (!student || !reg || reg.studentId !== student.id) throw new Error("Payment record not found.");
  if (reg.status === "PAID") return reg;

  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );
  const tx = result.data;
  if (!result.status || !tx) throw new Error(result.message || "Unable to verify payment.");
  if (tx.reference !== reg.reference || tx.currency !== "NGN" || tx.amount !== Math.round(Number(reg.amount) * 100)) {
    throw new Error("Payment details do not match.");
  }
  if (tx.status !== "success") throw new Error("Payment was not successful.");
  const updated = await prisma.examRegistration.update({ where: { id: reg.id }, data: { status: "PAID", paidAt: new Date() } });
  await prisma.notification.create({
    data: {
      userId,
      type: "PAYMENT",
      title: "Exam registration fee received",
      message: "Your exam registration fee was received. You can now choose your exam subjects."
    }
  });
  return updated;
}


/* ---------------- Certificate fee (Paystack) ---------------- */

export const CERTIFICATE_FEE = Number(process.env.CERTIFICATE_FEE || 5000);

export async function initializeCertificatePayment(userId: string, certificateId: string, callbackUrl?: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, include: { user: true } });
  if (!student) throw new Error("Student profile not found.");
  const cert = await prisma.certificate.findUnique({ where: { id: certificateId } });
  if (!cert || cert.studentId !== student.id) throw new Error("Certificate not found.");
  if (cert.feeStatus === "PAID") throw new Error("The fee for this certificate is already paid.");
  const amount = Number(cert.feeAmount || CERTIFICATE_FEE);
  const email = payerEmail(student as any);
  const reference = `CRT-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  await prisma.certificate.update({
    where: { id: cert.id },
    data: { feeAmount: amount, feeStatus: "PENDING", feeProvider: "PAYSTACK", feeReference: reference }
  });
  const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      amount: Math.round(amount * 100),
      currency: "NGN",
      reference,
      callback_url: callbackUrl || `${env.APP_URL}/certificates.html`,
      metadata: { type: "CERTIFICATE_FEE", studentId: student.id, certificateId: cert.id }
    })
  });
  if (!result.status || !result.data) throw new Error(result.message || "Unable to start the payment.");
  return { authorizationUrl: result.data.authorization_url, reference };
}

export async function verifyCertificatePayment(userId: string, reference: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, select: { id: true } });
  const cert = student ? await prisma.certificate.findUnique({ where: { feeReference: reference } }) : null;
  if (!student || !cert || cert.studentId !== student.id) throw new Error("Payment record not found.");
  if (cert.feeStatus === "PAID") return cert;
  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );
  const tx = result.data;
  if (!result.status || !tx) throw new Error(result.message || "Unable to verify payment.");
  if (tx.reference !== cert.feeReference || tx.currency !== "NGN" || tx.amount !== Math.round(Number(cert.feeAmount || 0) * 100)) {
    throw new Error("Payment details do not match.");
  }
  if (tx.status !== "success") throw new Error("Payment was not successful.");
  const updated = await prisma.certificate.update({ where: { id: cert.id }, data: { feeStatus: "PAID", feePaidAt: new Date() } });
  await prisma.notification.create({
    data: { userId, type: "PAYMENT", title: "Certificate fee received", message: "Your certificate fee was received. You can now download your certificate." }
  });
  return updated;
}


/* ---------------- Quarterly tuition fee (Paystack) ---------------- */

export async function initializeTermPayment(userId: string, callbackUrl?: string, payerOverride?: string) {
  const student = await prisma.studentProfile.findUnique({
    where: { userId },
    include: { user: true, level: true }
  });
  if (!student) throw new Error("Student profile not found.");
  const amount = feeForLevel(student.level?.name);
  if (amount === null) throw new Error("No quarterly fee is set for your level.");
  const { period } = currentPeriod();
  const existing = await prisma.termFee.findUnique({
    where: { studentId_period: { studentId: student.id, period } }
  });
  if (existing?.status === "PAID") throw new Error("Your fee for this quarter is already paid.");

  const email = payerOverride || payerEmail(student as any);
  const reference = `TRM-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  await prisma.termFee.upsert({
    where: { studentId_period: { studentId: student.id, period } },
    create: { studentId: student.id, period, amount, status: "PENDING", provider: "PAYSTACK", reference },
    update: { amount, status: "PENDING", provider: "PAYSTACK", reference }
  });

  const result = await paystackRequest<PaystackInitializeResponse>("/transaction/initialize", {
    method: "POST",
    body: JSON.stringify({
      email,
      amount: Math.round(amount * 100),
      currency: "NGN",
      reference,
      callback_url: callbackUrl || `${env.APP_URL}/fees.html`,
      metadata: { type: "TERM_FEE", studentId: student.id, period }
    })
  });
  if (!result.status || !result.data) throw new Error(result.message || "Unable to start the payment.");
  return { authorizationUrl: result.data.authorization_url, reference };
}

export async function verifyTermPayment(userId: string, reference: string) {
  const student = await prisma.studentProfile.findUnique({ where: { userId }, select: { id: true } });
  const fee = student ? await prisma.termFee.findUnique({ where: { reference } }) : null;
  if (!student || !fee || fee.studentId !== student.id) throw new Error("Payment record not found.");
  if (fee.status === "PAID") return fee;

  const result = await paystackRequest<PaystackVerifyResponse>(
    `/transaction/verify/${encodeURIComponent(reference)}`,
    { method: "GET" }
  );
  const tx = result.data;
  if (!result.status || !tx) throw new Error(result.message || "Unable to verify payment.");
  if (tx.reference !== fee.reference || tx.currency !== "NGN" || tx.amount !== Math.round(Number(fee.amount) * 100)) {
    throw new Error("Payment details do not match.");
  }
  if (tx.status !== "success") throw new Error("Payment was not successful.");
  const updated = await prisma.termFee.update({ where: { id: fee.id }, data: { status: "PAID", paidAt: new Date() } });
  await prisma.notification.create({
    data: {
      userId,
      type: "PAYMENT",
      title: "Quarterly fee received",
      message: `Your quarterly fee for ${periodInfo(fee.period).label} was received. You now have full access.`
    }
  });
  return updated;
}
