-- Campaigns send automatically by default (PECR and suppression checks still apply).
alter table campaigns alter column auto_approve set default true;
