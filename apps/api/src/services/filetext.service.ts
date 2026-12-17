/* Text from an uploaded file: PDF (with a text layer), Word (.docx) and plain text. Scanned PDFs (pictures) cannot be read. */
import { fileToText } from "./examgen.service";

export async function pdfToText(buf: Buffer): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pdfParse = require("pdf-parse/lib/pdf-parse.js");
  // The bundled readers differ in which files they accept, so try a few.
  let lastErr: any = null;
  for (const version of ["v1.10.88", "v1.9.426", "v1.10.100"]) {
    try {
      const r = await pdfParse(buf, { version });
      const t = String(r?.text || "");
      if (t.trim()) return t;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  return "";
}

export async function fileToTextAsync(name: string, mime: string | null | undefined, data: Buffer): Promise<string | null> {
  const n = (name || "").toLowerCase();
  try {
    if (n.endsWith(".pdf") || (mime || "") === "application/pdf" || data.subarray(0, 5).toString("latin1") === "%PDF-") {
      return await pdfToText(data);
    }
  } catch (e) {
    console.error("pdf text extraction failed:", e);
    return null;
  }
  return fileToText(name, mime, data);
}
