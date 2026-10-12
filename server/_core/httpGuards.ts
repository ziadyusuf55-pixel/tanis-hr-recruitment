/**
 * HTTP-level guards, kept out of index.ts so they can be mounted on a test server.
 *  - installBodyParsers: ONE size rule (bodyLimitFor) for the early Content-Length check AND the JSON parser.
 *  - createDocUploadHandler: /api/upload-doc — exactly one file, bounded total request bytes.
 */
import express, { type Express, type Request, type Response } from "express";
import { randomBytes } from "crypto";
import {
  bodyLimitFor, SMALL_BODY_BYTES, UPLOAD_BODY_BYTES,
  DOC_UPLOAD_MAX_FILE_BYTES, DOC_UPLOAD_MAX_REQUEST_BYTES,
} from "./policy";

export function installBodyParsers(app: Express) {
  // Early reject: Content-Length over the route's limit → 413 before anything is read.
  app.use((req, res, next) => {
    const limit = bodyLimitFor(req.path);
    const claimed = parseInt(req.headers["content-length"] ?? "0", 10);
    if (Number.isFinite(claimed) && claimed > limit) {
      res.status(413).json({ error: "Request body too large." });
      return;
    }
    next();
  });
  // The parser enforces the real limit (a chunked request has no Content-Length). Same classifier.
  const keepRaw = (req: unknown, _res: unknown, buf: Buffer) => { (req as { rawBody?: Buffer }).rawBody = buf; };
  const bigJson = express.json({ limit: UPLOAD_BODY_BYTES, verify: keepRaw });
  const smallJson = express.json({ limit: SMALL_BODY_BYTES, verify: keepRaw });
  app.use((req, res, next) => (bodyLimitFor(req.path) === UPLOAD_BODY_BYTES ? bigJson : smallJson)(req, res, next));
  // A parser 413 must come back as JSON, not an HTML stack page.
  app.use((err: { type?: string; status?: number }, _req: Request, res: Response, next: (e?: unknown) => void) => {
    if (err?.type === "entity.too.large") { res.status(413).json({ error: "Request body too large." }); return; }
    next(err);
  });
}

type UploadDeps = {
  resolveAgent: (req: Request) => Promise<{ traineeCode: string; mustChangePassword?: boolean } | null>;
  authenticateStaff: (req: Request) => Promise<{ openId?: string | null } | null>;
  storagePut: (key: string, buf: Buffer, mime: string) => Promise<{ url: string }>;
};

const ALLOWED_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp", "application/pdf", "image/gif"]);
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf" };

export function createDocUploadHandler(deps: UploadDeps) {
  return async (req: Request, res: Response) => {
    const fail = (status: number, error: string) => { if (!res.headersSent) res.status(status).json({ error }); };
    try {
      // Auth: a live agent session OR a staff login. Anonymous uploads are refused.
      const agent = await deps.resolveAgent(req);
      let staff: { openId?: string | null } | null = null;
      if (!agent) { try { staff = await deps.authenticateStaff(req); } catch { staff = null; } }
      if (!agent && !staff) return fail(401, "Login required");
      if (agent?.mustChangePassword) return fail(403, "You must change your password before using the portal.");
      const ownerKey = agent ? agent.traineeCode : `staff-${staff?.openId ?? "unknown"}`;

      const claimed = parseInt(req.headers["content-length"] ?? "0", 10);
      if (Number.isFinite(claimed) && claimed > DOC_UPLOAD_MAX_REQUEST_BYTES) { req.resume(); return fail(413, "Request too large."); }

      const busboy = (await import("busboy")).default;
      let bb: ReturnType<typeof busboy>;
      try {
        bb = busboy({ headers: req.headers, limits: { fileSize: DOC_UPLOAD_MAX_FILE_BYTES, files: 1, fields: 10, fieldSize: 4096, parts: 11 } });
      } catch { req.resume(); return fail(400, "Expected a multipart/form-data upload."); }

      const chunks: Buffer[] = [];
      let mimeType = "application/octet-stream";
      let fileCount = 0, received = 0;
      let fileTooLarge = false, typeRejected = false, tooManyParts = false, totalTooLarge = false;

      // Enforce TOTAL request bytes even when Content-Length is absent or lies (chunked).
      req.on("data", (c: Buffer) => {
        received += c.length;
        if (received > DOC_UPLOAD_MAX_REQUEST_BYTES && !totalTooLarge) {
          totalTooLarge = true;
          chunks.length = 0;
          req.unpipe(bb);
          req.resume();
          fail(413, "Request too large.");
        }
      });
      bb.on("filesLimit", () => { tooManyParts = true; });
      bb.on("partsLimit", () => { tooManyParts = true; });
      bb.on("fieldsLimit", () => { tooManyParts = true; });
      bb.on("file", (_field: string, file: NodeJS.ReadableStream, info: { filename: string; mimeType: string }) => {
        fileCount++;
        if (fileCount > 1) { tooManyParts = true; file.resume(); return; }
        mimeType = info.mimeType;
        if (!ALLOWED_TYPES.has(mimeType.toLowerCase())) { typeRejected = true; file.resume(); return; }
        file.on("data", (chunk: Buffer) => { if (!totalTooLarge) chunks.push(chunk); });
        file.on("limit", () => { fileTooLarge = true; chunks.length = 0; });
      });
      bb.on("error", () => fail(400, "Malformed upload."));
      bb.on("finish", async () => {
        try {
          if (totalTooLarge || res.headersSent) return;
          if (tooManyParts) return fail(400, "Upload exactly one file per request.");
          if (fileCount === 0) return fail(400, "No file received.");
          if (typeRejected) return fail(415, "File type not allowed. Use JPEG, PNG, WebP, GIF, or PDF.");
          if (fileTooLarge) return fail(413, "File too large. Maximum size is 5MB.");
          const buf = Buffer.concat(chunks);
          // Never trust the client's MIME: sniff the magic bytes.
          const sniffed = buf.subarray(0, 4).toString("hex");
          const magicOk =
            (mimeType.startsWith("image/jpeg") || mimeType === "image/jpg") ? sniffed.startsWith("ffd8ff") :
            mimeType === "image/png"  ? sniffed === "89504e47" :
            mimeType === "image/gif"  ? sniffed.startsWith("474946") :
            mimeType === "image/webp" ? buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP" :
            mimeType === "application/pdf" ? buf.subarray(0, 5).toString("ascii") === "%PDF-" : false;
          if (!magicOk) return fail(415, "File content does not match its type.");
          const ext = EXT[mimeType.toLowerCase()] ?? "bin";
          const safeOwner = ownerKey.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
          const key = `agent-docs/${safeOwner}/${Date.now()}-${randomBytes(6).toString("hex")}.${ext}`;
          const { url } = await deps.storagePut(key, buf, mimeType);
          res.json({ url, key });
        } catch {
          fail(500, "Upload failed.");
        }
      });
      req.pipe(bb);
    } catch {
      fail(500, "Upload failed.");
    }
  };
}
