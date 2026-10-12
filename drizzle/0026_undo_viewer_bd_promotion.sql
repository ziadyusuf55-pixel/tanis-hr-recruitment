-- 0026: forward fix for 0017 step 11, which promoted REMOVED users (role 'viewer') back to 'bd' when they
-- still had an active bd_users link. 0017 itself is corrected for fresh databases; this repairs databases
-- where the old 0017 already ran.
--
-- Evidence-based and conservative: a user is demoted back to 'viewer' only when their MOST RECENT
-- role-affecting audit event is a removal (remove_user, or set_user_role to viewer) AND they are 'bd' now.
-- Anyone an owner deliberately set to bd after a removal keeps bd (their latest event is set_user_role → bd).
-- Removals that predate the audit log cannot be detected here — run scripts/report-removed-bd-users.mjs.
-- Re-runnable: a second run finds nothing to change.
UPDATE `users` u
  JOIN (
    SELECT a.`targetId` AS `openId`
      FROM `audit_log` a
      JOIN (
        SELECT `targetId`, MAX(`id`) AS `maxId`
          FROM `audit_log`
         WHERE `targetType` = 'user' AND `action` IN ('remove_user', 'set_user_role')
         GROUP BY `targetId`
      ) m ON m.`maxId` = a.`id`
     WHERE a.`action` = 'remove_user'
        OR (a.`action` = 'set_user_role' AND REPLACE(a.`detail`, ' ', '') LIKE '%"to":"viewer"%')
  ) r ON r.`openId` = u.`openId`
   SET u.`role` = 'viewer'
 WHERE u.`role` = 'bd';
-- A removed user's BD profile is switched off too (same rule removeUser applies since Batch 5).
UPDATE `bd_users` b
  JOIN `users` u ON u.`openId` = b.`openId`
   SET b.`active` = 0
 WHERE u.`role` = 'viewer' AND b.`active` = 1;
