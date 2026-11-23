/**
 * Batch 33 (audit A02) — which staff pages use which API procedure.
 *
 * Per-user page permissions used to hide menu items only. The server now refuses a procedure unless the caller may
 * open at least one page that uses it. That map is DERIVED from the client source (routes in App.tsx → page file →
 * everything it imports → every `trpc.<router>.<procedure>` it touches), so it cannot drift from what pages really do:
 *  - `pnpm gen:procedures` rewrites shared/procedurePages.generated.ts
 *  - server/batch33ModulePermissions.test.ts fails when the committed file is stale.
 *
 * Deliberately over-inclusive (any mention of a procedure counts as use): a miss can only make the server MORE
 * permissive for that procedure — it then falls back to the role check alone — never break a page.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type ProcedurePages = { pages: Record<string, string[]>; shared: string[] };

const EXTENSIONS = ["", ".tsx", ".ts", "/index.tsx", "/index.ts"];
function resolveImport(fromFile: string, spec: string, clientSrc: string): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) base = join(clientSrc, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  if (!base) return null; // packages and @shared never call the API
  for (const ext of EXTENSIONS) {
    const p = base + ext;
    if (existsSync(p) && /\.(tsx?|jsx?)$/.test(p)) return p;
  }
  return null;
}

function importsOf(file: string, clientSrc: string): string[] {
  const src = readFileSync(file, "utf8");
  const out: string[] = [];
  const re = /(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const p = resolveImport(file, (m[1] ?? m[2])!, clientSrc);
    if (p) out.push(p);
  }
  return out;
}

function closure(entry: string, clientSrc: string, stopAt: Set<string> = new Set()): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f) || stopAt.has(f)) continue;
    seen.add(f);
    for (const i of importsOf(f, clientSrc)) queue.push(i);
  }
  return seen;
}

function proceduresIn(files: Iterable<string>, known: Set<string>): Set<string> {
  const list = Array.from(files);
  const found = new Set<string>();
  // Any `<something>.<router>.<procedure>` chain whose pair is a real procedure: trpc.x.y.useQuery, utils.x.y.invalidate,
  // trpcClient.x.y.useMutation, utils.client.x.y.query, t.x.y(...) inside useQueries, …
  const re = /\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/g;
  for (const f of list) {
    const src = readFileSync(f, "utf8");
    for (let m = re.exec(src); m; m = re.exec(src)) {
      const key = `${m[1]}.${m[2]}`;
      if (known.has(key)) found.add(key);
      re.lastIndex = m.index + 1 + m[1]!.length; // overlap: a.b.c.d must also test b.c
    }
  }
  return found;
}

/** `/candidates/:id` → `/candidates/_` so the client's own prefix rule (canAccessPath) applies unchanged. */
const routeToPath = (route: string) => route.replace(/:[A-Za-z0-9_]+/g, "_");

export function buildProcedurePages(repoRoot: string, knownProcedures: Iterable<string>): ProcedurePages {
  const clientSrc = join(repoRoot, "client/src");
  const appFile = join(clientSrc, "App.tsx");
  const app = readFileSync(appFile, "utf8");
  const known = new Set(knownProcedures);

  const componentFile = new Map<string, string>();
  for (const m of Array.from(app.matchAll(/const\s+([A-Za-z0-9_]+)\s*=\s*lazyPage\(\s*\(\)\s*=>\s*import\(\s*["']([^"']+)["']\s*\)\s*\)/g))) {
    const p = resolveImport(appFile, m[2]!, clientSrc);
    if (p) componentFile.set(m[1]!, p);
  }
  for (const m of Array.from(app.matchAll(/import\s+([A-Za-z0-9_]+)\s+from\s*["'](\.\/pages\/[^"']+)["']/g))) {
    const p = resolveImport(appFile, m[2]!, clientSrc);
    if (p) componentFile.set(m[1]!, p);
  }

  // The shell every signed-in staff member loads: App.tsx and what it imports directly (layout, auth hook, …),
  // but NOT the lazily loaded pages.
  const pageFiles = new Set(componentFile.values());
  const shellFiles = closure(appFile, clientSrc, pageFiles);
  const shared = proceduresIn(shellFiles, known);

  // Staff pages are the routes wrapped in <ProtectedRoute>. Agent-portal routes are not staff pages.
  const pages = new Map<string, Set<string>>();
  for (const m of Array.from(app.matchAll(/<Route\s+path="([^"]+)"\s+component=\{\(\)\s*=>\s*<ProtectedRoute\s+component=\{([A-Za-z0-9_]+)\}/g))) {
    const file = componentFile.get(m[2]!);
    if (!file) continue;
    const path = routeToPath(m[1]!);
    for (const proc of Array.from(proceduresIn(closure(file, clientSrc), known))) {
      if (shared.has(proc)) continue;
      if (!pages.has(proc)) pages.set(proc, new Set());
      pages.get(proc)!.add(path);
    }
  }
  const sortedPages: Record<string, string[]> = {};
  for (const key of Array.from(pages.keys()).sort()) sortedPages[key] = Array.from(pages.get(key)!).sort();
  return { pages: sortedPages, shared: Array.from(shared).sort() };
}

export function renderGeneratedFile(map: ProcedurePages): string {
  const lines = [
    "// GENERATED by `pnpm gen:procedures` (server/tools/procedurePages.ts) — do not edit by hand.",
    "// Which staff pages use which API procedure. The server refuses a procedure unless the caller may open one of",
    "// its pages (server/_core/modulePermissions.ts). A procedure that is not listed is governed by its role check alone.",
    "",
    "/** Procedures the signed-in shell (layout, auth, notifications) uses — never page-restricted. */",
    `export const SHARED_PROCEDURES: readonly string[] = ${JSON.stringify(map.shared, null, 2)};`,
    "",
    "/** procedure → the page paths that use it (\":param\" segments are written as \"_\"). */",
    "export const PROCEDURE_PAGES: Readonly<Record<string, readonly string[]>> = {",
    ...Object.entries(map.pages).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`),
    "};",
    "",
  ];
  return lines.join("\n");
}
