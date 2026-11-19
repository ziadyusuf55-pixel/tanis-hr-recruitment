import { TRPCError } from "@trpc/server";
import { sql } from "drizzle-orm";
import type { MySql2Database } from "drizzle-orm/mysql2";
import { users } from "../drizzle/schema";

export type WorkforceEmailIdentity = {
  employeeType: string | null | undefined;
  promotedAt: number | null | undefined;
};
export type WorkforceEmailExecutor = Pick<MySql2Database, "select">;

/** Normalize only for comparison; callers persist the original email unchanged. */
export function workforceEmailToCheck(identity: WorkforceEmailIdentity, email: string | null | undefined): string | null {
  if (identity.employeeType !== "agent" || identity.promotedAt != null) return null;
  return email?.trim().toLowerCase() || null;
}

/** Match the existing staff policy without importing auth/context (which imports db). */
export function isWorkforceStaffLoginRole(role: string | null | undefined): boolean {
  return !!role && role !== "user" && role !== "viewer";
}

/** Use the caller's transaction; failed lookups propagate and prevent the write. */
export async function assertWorkforceEmailNotStaffLogin(
  executor: WorkforceEmailExecutor,
  identity: WorkforceEmailIdentity,
  email: string | null | undefined,
): Promise<void> {
  const normalized = workforceEmailToCheck(identity, email);
  if (!normalized) return;
  const hits = await executor.select({ role: users.role }).from(users)
    .where(sql`LOWER(TRIM(${users.email})) = ${normalized}`).for("update");
  if (hits.some(user => isWorkforceStaffLoginRole(user.role))) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "That email belongs to a Hub staff login. Use the employee's own email.",
    });
  }
}
