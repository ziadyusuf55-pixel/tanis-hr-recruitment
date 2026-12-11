/**
 * Batch 67 (owner request 11 Dec 2026) — a button its role cannot use is switched off and says who can, instead
 * of being pressed and answered with an error. The map is generated from the server's own guards
 * (shared/procedureRoles.generated.ts) and kept honest by server/accessMatrix.test.ts.
 * The server still decides: this only stops the screen offering what would be refused.
 */
import { PROCEDURE_ROLES } from "@shared/procedureRoles.generated";
import { ROLE_LABELS } from "./roleTabs";

let currentRole: string | undefined;
/** Set once by the frame as soon as the signed-in person is known. */
export function setAccessRole(role: string | null | undefined) { currentRole = role ?? undefined; }

/** May the signed-in role use this endpoint? Unknown role or unlisted endpoint = yes (never hide on a guess). */
export function canDo(procedure: string): boolean {
  if (!currentRole || currentRole === "owner") return true;
  const roles = PROCEDURE_ROLES[procedure];
  return !roles || roles.includes(currentRole);
}

/** Why the button is off — for its tooltip. undefined when the role may use it. */
export function whoCan(procedure: string): string | undefined {
  if (canDo(procedure)) return undefined;
  const names = (PROCEDURE_ROLES[procedure] ?? []).filter(r => r !== "admin").map(r => ROLE_LABELS[r] ?? r);
  const list = names.length === 0 ? "the owner" : `${names.join(", ")} or the owner`;
  return `Only ${list} can do this — you are signed in as ${ROLE_LABELS[currentRole!] ?? currentRole}.`;
}
