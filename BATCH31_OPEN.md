# Batch 31 — explicitly deferred findings

On 19 November 2026, the owner approved the supplied Batch 30 release with only three additional corrections: fixed agent-session deadlines/legacy-token rejection, effective-email collision validation, and zero-aware display-only commission alarms.

The following preflight gaps are intentionally **not corrected further in Batch 30** and remain open for Batch 31:

1. **Management salary access:** complete HR/owner-only authorization across audit history, candidate/profile/client reads, adjustments, payroll import/manual entry, month-wide deletion, legacy CRDTS-only identities and alternate agent-session access. The partial guards already supplied in the Batch 30 archive remain; do not describe them as complete protection.
2. **Payroll re-upload and the part-paid floor:** imports can reduce a pending part-paid row below the amount already paid. Review import/payment serialization and the edit guard's pre-storage decimal quantization together. Batch 30 does not change the upload helper or add the additional precision correction.
3. **Permanent-delete history guard:** cover ownerless legacy monetary adjustments keyed only by a blank-CRDTS management employee's staff code. The supplied candidate-0 fanout fix remains; the further historical-identity guard change is deferred.

No existing agent/payroll data, stored email or role is to be changed to address these findings without a separate instruction. The broader audit's other deferred findings and known dependency advisories are not silently included in this release.

Batch 30 remains unpublished until the owner chooses to publish. At publication, legacy agent tokens will be rejected; agents must sign in again. New sessions expire at the original 24-hour deadline even after a password change.
