// Rewrites shared/procedurePages.generated.ts from the client source. Run: pnpm gen:procedures
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildProcedurePages, renderGeneratedFile } from "./procedurePages";

async function main() {
  process.env.JWT_SECRET ??= "generator-only-secret-not-used-for-anything-0123456789";
  const root = process.cwd();
  const { appRouter } = await import("../routers");
  const known = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures);
  const map = buildProcedurePages(root, known);
  writeFileSync(join(root, "shared/procedurePages.generated.ts"), renderGeneratedFile(map), "utf8");
  console.log(`procedurePages: ${Object.keys(map.pages).length} page-bound, ${map.shared.length} shared, ${known.length} total procedures`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
