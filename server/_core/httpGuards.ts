/**
 * HTTP-level guards, kept out of index.ts so they can be mounted on a test server.
 *  - installBodyParsers: ONE size rule (bodyLimitFor) for the early Content-Length check AND the JSON parser.
 *  - createDocUploadHandler: /api/upload-doc — exactly one file, bounded total request bytes.
 *  - createPortalHostGuard: Batch 8 — agent link vs staff link enforcement.
 */
import express, { type Express, type Request, type Response } from "express";
import { randomBytes } from "crypto";
import { parse as parseCookieHeader } from "cookie";
import { portalKindForHost, PORTAL_ORIGINS, type PortalKind } from "@shared/portalHost";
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
  resolveAgent: (req: Request) => Promise<{ traineeCode: string; mustChangePassword?: boolean; viewOnlyBy?: string } | null>;
  authenticateStaff: (req: Request) => Promise<{ openId?: string | null; role?: string | null; permissions?: unknown } | null>;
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
      let staff: { openId?: string | null; role?: string | null; permissions?: unknown } | null = null;
      if (!agent) { try { staff = await deps.authenticateStaff(req); } catch { staff = null; } }
      if (!agent && !staff) return fail(401, "Login required");
      // Batch 33 (audit A12): a signed-in Hub identity is not enough. "user" (never assigned) and "viewer" (removed)
      // have no access anywhere, and permissions = null means the owner revoked this login — same bar as the staff API.
      if (!agent && staff) {
        const assigned = !!staff.role && staff.role !== "user" && staff.role !== "viewer";
        const revoked = staff.role !== "owner" && staff.permissions === null;
        if (!assigned || revoked) { req.resume(); return fail(403, "Your account does not have access to upload files."); }
      }
      if (agent?.mustChangePassword) return fail(403, "You must change your password before using the portal.");
      // Batch 50: the owner's view-only session uploads nothing in the employee's name.
      if (agent?.viewOnlyBy) { req.resume(); return fail(403, "View only — nothing can be uploaded while viewing an employee's hub."); }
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

// ─── Batch 8: separate agent / staff links ──────────────────────────────────

/** The host the browser actually used. Behind the hosting proxy Host is the upstream, so prefer
 *  X-Forwarded-Host — but only when we trust the proxy (otherwise a client could spoof it). */
export function requestHost(req: Request, trustProxy: boolean): string {
  const fwd = trustProxy ? (req.headers["x-forwarded-host"] as string | undefined) : undefined;
  return (fwd?.split(",")[0]?.trim() || (req.headers["host"] as string | undefined) || "");
}

export function stripCookies(req: { headers: { cookie?: string } }, names: string[]) {
  if (!req.headers.cookie) return;
  const parsed = parseCookieHeader(req.headers.cookie);
  let changed = false;
  for (const n of names) if (n in parsed) { delete parsed[n]; changed = true; }
  if (!changed) return;
  req.headers.cookie = Object.entries(parsed).map(([k, v]) => `${k}=${encodeURIComponent(v ?? "")}`).join("; ");
}

/** tRPC procedure names in a (possibly batched) /api/trpc/a.b,c.d path. */
function trpcProcs(path: string): string[] {
  if (!path.startsWith("/api/trpc/")) return [];
  return path.slice("/api/trpc/".length).split(",").map(p => p.trim()).filter(Boolean);
}

export type PortalGuardOptions = {
  trustProxy: boolean;
  staffCookies: string[];  // e.g. ["app_session_id", "tanis_admin_session"]
  agentCookies: string[];  // e.g. ["tanis_agent_session"]
};

/**
 * Agent link: the staff session is dropped before anything reads it (so every staff-only endpoint
 * answers "not signed in"), and staff sign-in endpoints are refused.
 * Staff link: the agent session is dropped and the agent sign-in is refused.
 * Any other host ("both") is left exactly as before.
 */
export function createPortalHostGuard(opts: PortalGuardOptions) {
  return (req: Request, res: Response, next: () => void) => {
    const kind: PortalKind = portalKindForHost(requestHost(req, opts.trustProxy));
    (req as { portalKind?: PortalKind }).portalKind = kind;
    if (kind === "both") return next();
    const procs = trpcProcs(req.path);
    if (kind === "agent") {
      stripCookies(req, opts.staffCookies);
      if (req.path.startsWith("/api/oauth") || procs.some(p => p.startsWith("adminAuth."))) {
        res.status(403).json({ error: "Staff sign-in is not available on the agent portal." });
        return;
      }
    } else {
      stripCookies(req, opts.agentCookies);
      if (procs.includes("agent.login")) {
        res.status(403).json({ error: "Agents sign in at hub.tanis-eg.com." });
        return;
      }
    }
    next();
  };
}

/** Our own public origins: whatever ALLOWED_ORIGIN lists, plus BOTH portal links (always ours). */
export function allowedOrigins(envValue: string | undefined = process.env.ALLOWED_ORIGIN): string[] {
  const fromEnv = (envValue ?? "").split(",").map(o => o.trim().replace(/\/$/, "")).filter(Boolean);
  return Array.from(new Set([...fromEnv, ...PORTAL_ORIGINS]));
}
