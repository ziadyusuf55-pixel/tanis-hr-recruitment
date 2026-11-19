import { BUSINESS } from "./constants";

/** Uploaded commission is a reference only; a zero-valued record still exists. */
export function shouldShowCommissionAlarm(
  commissionOnFile: boolean | undefined,
  commissionOnFileEgp: number,
  enteredCommissionEgp: number,
): boolean {
  return commissionOnFile === true
    && Math.abs(commissionOnFileEgp - enteredCommissionEgp) > BUSINESS.COMMISSION_EPSILON_EGP;
}
