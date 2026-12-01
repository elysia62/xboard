-- Transactional invariants for the active business model.
-- Do not remove immutability guards: they protect idempotency, audit and accounting.

CREATE TRIGGER traffic_apply AFTER INSERT ON traffic_event BEGIN
  UPDATE v2_user SET u=u+NEW.billed_u,d=d+NEW.billed_d WHERE id=NEW.user_id;
  INSERT INTO user_traffic_daily(user_id,node_id,day,u,d,raw_u,raw_d)
    VALUES(NEW.user_id,NEW.node_id,NEW.created_at/86400*86400,NEW.billed_u,NEW.billed_d,NEW.raw_u,NEW.raw_d)
    ON CONFLICT(user_id,node_id,day) DO UPDATE SET
      u=u+excluded.u,d=d+excluded.d,raw_u=raw_u+excluded.raw_u,raw_d=raw_d+excluded.raw_d;
END;

CREATE TRIGGER traffic_immutable_update BEFORE UPDATE ON traffic_event BEGIN SELECT RAISE(ABORT,'immutable_traffic'); END;

CREATE TRIGGER traffic_batch_immutable BEFORE UPDATE ON traffic_batch
BEGIN SELECT RAISE(ABORT,'immutable_traffic_batch'); END;

-- Detail retention must never release a previously accepted report identity.
CREATE TRIGGER traffic_batch_no_delete BEFORE DELETE ON traffic_batch
BEGIN SELECT RAISE(ABORT,'immutable_traffic_batch'); END;

CREATE TRIGGER node_report_no_delete BEFORE DELETE ON node_report_batch
BEGIN SELECT RAISE(ABORT,'immutable_node_report'); END;

CREATE TRIGGER settings_revision_insert AFTER INSERT ON v2_settings BEGIN UPDATE revisions SET value=value+1 WHERE key='settings'; END;

CREATE TRIGGER settings_revision_update AFTER UPDATE ON v2_settings BEGIN UPDATE revisions SET value=value+1 WHERE key='settings'; END;

CREATE TRIGGER settings_revision_delete AFTER DELETE ON v2_settings BEGIN UPDATE revisions SET value=value+1 WHERE key='settings'; END;

CREATE TRIGGER reset_event_immutable_update BEFORE UPDATE ON traffic_reset_event BEGIN SELECT RAISE(ABORT,'immutable_reset_event'); END;

CREATE TRIGGER reset_event_immutable_delete BEFORE DELETE ON traffic_reset_event BEGIN SELECT RAISE(ABORT,'immutable_reset_event'); END;

CREATE TRIGGER manual_reset_apply AFTER INSERT ON traffic_reset_event WHEN NEW.source='admin' BEGIN
 UPDATE v2_user SET u=0,d=0,traffic_epoch=traffic_epoch+1,config_version=config_version+1,updated_at=NEW.created_at WHERE id=NEW.user_id;
 INSERT INTO audit_log(actor_id,action,target,detail) VALUES(NEW.actor_id,'user.reset_traffic',CAST(NEW.user_id AS TEXT),json_object('request_key',NEW.request_key,'reason',NEW.note));
END;

CREATE TRIGGER service_change_immutable_update BEFORE UPDATE ON user_service_change
BEGIN SELECT RAISE(ABORT,'immutable_service_change'); END;

CREATE TRIGGER service_change_immutable_delete BEFORE DELETE ON user_service_change
BEGIN SELECT RAISE(ABORT,'immutable_service_change'); END;

CREATE TRIGGER node_report_identity BEFORE INSERT ON node_report_batch
WHEN EXISTS(SELECT 1 FROM node_report_batch WHERE node_id=NEW.node_id AND report_id=NEW.report_id AND payload_hash<>NEW.payload_hash)
BEGIN SELECT RAISE(ABORT,'node_report_conflict'); END;

CREATE TRIGGER node_report_immutable BEFORE UPDATE ON node_report_batch
BEGIN SELECT RAISE(ABORT,'immutable_node_report'); END;

CREATE TRIGGER traffic_report_identity BEFORE INSERT ON traffic_batch
WHEN EXISTS(SELECT 1 FROM traffic_batch WHERE node_id=NEW.node_id AND batch_id=NEW.batch_id AND payload_hash<>NEW.payload_hash)
BEGIN SELECT RAISE(ABORT,'traffic_report_conflict'); END;

CREATE TRIGGER registration_mail_policy_guard BEFORE INSERT ON email_challenge WHEN NEW.purpose='register' BEGIN
 SELECT CASE WHEN (SELECT registration_open FROM registration_policy_live)<>1
 THEN RAISE(ABORT,'registration_closed') END;
 SELECT CASE WHEN (SELECT email_whitelist_enable FROM registration_policy_live)=1 AND NOT EXISTS(
 SELECT 1 FROM json_each((SELECT email_whitelist_suffix FROM registration_policy_live)) domains
 WHERE lower(domains.value)=lower(substr(NEW.email,instr(NEW.email,'@')+1)))
 THEN RAISE(ABORT,'registration_email_domain') END;
END;

CREATE TRIGGER renewal_batch_immutable_update BEFORE UPDATE ON renewal_batch
BEGIN SELECT RAISE(ABORT,'immutable_renewal_batch'); END;

CREATE TRIGGER renewal_batch_immutable_delete BEFORE DELETE ON renewal_batch
BEGIN SELECT RAISE(ABORT,'immutable_renewal_batch'); END;

CREATE TRIGGER renewal_code_immutable BEFORE UPDATE OF batch_id,code_hash,code_hint,plan_id,days,reset_traffic,max_uses,per_user_limit,bound_user_id,starts_at,ends_at ON renewal_code
BEGIN SELECT RAISE(ABORT,'immutable_renewal_code'); END;

CREATE TRIGGER renewal_code_no_delete BEFORE DELETE ON renewal_code
BEGIN SELECT RAISE(ABORT,'immutable_renewal_code'); END;

CREATE TRIGGER renewal_record_immutable_update BEFORE UPDATE ON renewal_redemption
BEGIN SELECT RAISE(ABORT,'immutable_renewal_record'); END;

CREATE TRIGGER renewal_record_immutable_delete BEFORE DELETE ON renewal_redemption
BEGIN SELECT RAISE(ABORT,'immutable_renewal_record'); END;

CREATE TRIGGER node_groups_insert AFTER INSERT ON v2_server BEGIN
  INSERT INTO server_group_members SELECT NEW.id,CAST(value AS INTEGER) FROM json_each(NEW.group_ids);
  UPDATE revisions SET value=value+1 WHERE key='nodes';
END;

CREATE TRIGGER node_groups_update AFTER UPDATE ON v2_server BEGIN
  DELETE FROM server_group_members WHERE server_id=NEW.id;
  INSERT INTO server_group_members SELECT NEW.id,CAST(value AS INTEGER) FROM json_each(NEW.group_ids);
  UPDATE revisions SET value=value+1 WHERE key='nodes';
END;

CREATE TRIGGER node_subscription_id_immutable BEFORE UPDATE OF subscription_id ON v2_server
WHEN NEW.subscription_id<>OLD.subscription_id BEGIN SELECT RAISE(ABORT,'immutable_node_subscription_id'); END;
CREATE TRIGGER node_revision_delete AFTER DELETE ON v2_server BEGIN UPDATE revisions SET value=value+1 WHERE key='nodes'; END;

CREATE TRIGGER account_registration_validate BEFORE INSERT ON account_registration BEGIN
 SELECT CASE WHEN NEW.expected_revision<>(SELECT revision FROM registration_policy_live)
 THEN RAISE(ABORT,'registration_policy_changed') END;
 SELECT CASE WHEN (SELECT registration_open FROM registration_policy_live)<>1
 THEN RAISE(ABORT,'registration_closed') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND plan_id IS NULL
 AND group_id IS NULL AND transfer_enable=0 AND u=0 AND d=0 AND service_generation=0
 AND config_version=1 AND is_admin=0 AND banned=0)
 THEN RAISE(ABORT,'registration_account_changed') END;
 SELECT CASE WHEN (SELECT email_whitelist_enable FROM registration_policy_live)=1 AND NOT EXISTS(
 SELECT 1 FROM json_each((SELECT email_whitelist_suffix FROM registration_policy_live)) domains
 WHERE lower(domains.value)=lower((SELECT substr(email,instr(email,'@')+1) FROM v2_user WHERE id=NEW.user_id)))
 THEN RAISE(ABORT,'registration_email_domain') END;
 SELECT CASE WHEN NEW.verification_required<>COALESCE((SELECT email_verify_required FROM registration_policy_live),NEW.verification_required)
 THEN RAISE(ABORT,'registration_policy_changed') END;
 SELECT CASE WHEN NEW.verification_required=1 AND NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND email_verified_at IS NOT NULL)
 THEN RAISE(ABORT,'registration_email_unverified') END;
END;

CREATE TRIGGER account_registration_apply AFTER INSERT ON account_registration BEGIN
 INSERT INTO audit_log(actor_id,action,target,detail) VALUES(NEW.user_id,'registration.create',CAST(NEW.user_id AS TEXT),json_object('policy_revision',NEW.expected_revision));
END;

CREATE TRIGGER account_registration_immutable_update BEFORE UPDATE ON account_registration
 BEGIN SELECT RAISE(ABORT,'immutable_registration'); END;

CREATE TRIGGER account_registration_immutable_delete BEFORE DELETE ON account_registration
 BEGIN SELECT RAISE(ABORT,'immutable_registration'); END;

CREATE TRIGGER service_change_validate BEFORE INSERT ON user_service_change
WHEN NOT EXISTS(SELECT 1 FROM user_service_change WHERE request_id=NEW.request_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.actor_id AND is_admin=1 AND banned=0)
 THEN RAISE(ABORT,'invalid_service_actor') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND config_version=NEW.expected_version)
 THEN RAISE(ABORT,'service_version_changed') END;
 -- A current member occupies one place even when banned, paused or out of data.
 -- Renewing that membership consumes no new place; granting an expired/new one does.
 SELECT CASE WHEN NEW.plan_id IS NOT NULL AND (NEW.expired_at IS NULL OR NEW.expired_at>unixepoch())
 AND NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND plan_id=NEW.plan_id AND (expired_at IS NULL OR expired_at>unixepoch()))
 AND EXISTS(SELECT 1 FROM plan_capacity_usage WHERE plan_id=NEW.plan_id AND capacity_limit IS NOT NULL AND active_count>=capacity_limit)
 THEN RAISE(ABORT,'plan_capacity_exhausted') END;
END;

CREATE TRIGGER service_change_apply AFTER INSERT ON user_service_change BEGIN
 UPDATE v2_user SET plan_id=NEW.plan_id,group_id=NEW.group_id,transfer_enable=NEW.transfer_enable,
 expired_at=NEW.expired_at,speed_limit=NEW.speed_limit,device_limit=NEW.device_limit,
 reset_policy=NEW.reset_policy,reset_traffic_method=CASE WHEN NEW.reset_policy='never' THEN 'never' ELSE 'monthly' END,
 u=CASE WHEN NEW.reset_usage=1 THEN 0 ELSE u END,d=CASE WHEN NEW.reset_usage=1 THEN 0 ELSE d END,
 traffic_epoch=traffic_epoch+NEW.reset_usage,
 reset_day=json_extract(NEW.after_json,'$.reset_day'),reset_month=json_extract(NEW.after_json,'$.reset_month'),
 next_reset_at=json_extract(NEW.after_json,'$.next_reset_at'),reset_retry_at=0,reset_error_code=NULL,
 service_started_at=NEW.created_at,service_generation=service_generation+1,
 config_version=config_version+1,updated_at=NEW.created_at WHERE id=NEW.user_id;
 INSERT INTO audit_log(actor_id,action,target,detail) VALUES(NEW.actor_id,'user.service',CAST(NEW.user_id AS TEXT),
 json_object('change_id',NEW.id,'request_id',NEW.request_id,'note',NEW.note));
END;

CREATE TRIGGER renewal_validate BEFORE INSERT ON renewal_redemption
WHEN NOT EXISTS(SELECT 1 FROM renewal_redemption WHERE user_id=NEW.user_id AND request_id=NEW.request_id) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND banned=0 AND config_version=NEW.expected_version)
 THEN RAISE(ABORT,'renewal_account_changed') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM renewal_code WHERE id=NEW.code_id AND revision=NEW.code_revision AND enabled=1
 AND (starts_at IS NULL OR starts_at<=unixepoch()) AND (ends_at IS NULL OR ends_at>unixepoch()) AND used_count<max_uses)
 THEN RAISE(ABORT,'renewal_code_unavailable') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM renewal_code c WHERE c.id=NEW.code_id AND
 ((c.bound_user_id IS NOT NULL AND c.bound_user_id<>NEW.user_id) OR
 (SELECT COUNT(*) FROM renewal_redemption r WHERE r.code_id=c.id AND r.user_id=NEW.user_id)>=c.per_user_limit))
 THEN RAISE(ABORT,'renewal_code_ineligible') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user u JOIN renewal_code c ON c.plan_id=u.plan_id JOIN v2_plan p ON p.id=u.plan_id
 WHERE u.id=NEW.user_id AND c.id=NEW.code_id AND p.renew=1 AND u.group_id IS NOT NULL
 AND u.expired_at IS NOT NULL AND u.plan_id=NEW.plan_id AND c.days=NEW.days)
 THEN RAISE(ABORT,'renewal_plan_mismatch') END;
 SELECT CASE WHEN NEW.new_expired_at<>max(NEW.created_at,NEW.old_expired_at)+NEW.days*86400
 OR NEW.new_expired_at>NEW.created_at+3155760000
 OR NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND expired_at=NEW.old_expired_at)
 THEN RAISE(ABORT,'renewal_account_changed') END;
 SELECT CASE WHEN NEW.old_expired_at<=unixepoch() AND EXISTS(SELECT 1 FROM plan_capacity_usage
 WHERE plan_id=NEW.plan_id AND capacity_limit IS NOT NULL AND active_count>=capacity_limit)
 THEN RAISE(ABORT,'plan_capacity_exhausted') END;
END;

CREATE TRIGGER renewal_apply AFTER INSERT ON renewal_redemption BEGIN
 UPDATE renewal_code SET used_count=used_count+1 WHERE id=NEW.code_id;
 UPDATE v2_user SET expired_at=NEW.new_expired_at,
 u=CASE WHEN NEW.reset_traffic=1 THEN 0 ELSE u END,d=CASE WHEN NEW.reset_traffic=1 THEN 0 ELSE d END,
 traffic_epoch=traffic_epoch+NEW.reset_traffic,
 reset_day=json_extract(NEW.after_json,'$.reset_day'),reset_month=json_extract(NEW.after_json,'$.reset_month'),
 next_reset_at=json_extract(NEW.after_json,'$.next_reset_at'),reset_retry_at=0,reset_error_code=NULL,
 service_started_at=NEW.created_at,service_generation=service_generation+1,
 config_version=config_version+1,updated_at=NEW.created_at WHERE id=NEW.user_id;
 INSERT INTO audit_log(actor_id,action,target,detail) VALUES(NEW.user_id,'renewal.redeem',CAST(NEW.id AS TEXT),
 json_object('code_id',NEW.code_id,'plan_id',NEW.plan_id,'days',NEW.days,'reset_traffic',NEW.reset_traffic));
END;

CREATE TRIGGER manual_reset_validate BEFORE INSERT ON traffic_reset_event WHEN NEW.source='admin' AND NOT EXISTS(SELECT 1 FROM traffic_reset_event WHERE request_key=NEW.request_key) BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user u WHERE u.id=NEW.user_id AND u.plan_id IS NOT NULL AND u.banned=0
 AND (u.expired_at IS NULL OR u.expired_at>unixepoch()))
 THEN RAISE(ABORT,'manual_reset_ineligible') END;
 SELECT CASE WHEN NEW.actor_id IS NULL OR NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.actor_id AND is_admin=1 AND banned=0) OR length(trim(NEW.note))<5 THEN RAISE(ABORT,'invalid_reset_actor') END;
END;

CREATE TRIGGER traffic_reset_apply AFTER INSERT ON traffic_reset_log BEGIN
 INSERT INTO traffic_reset_event(request_key,user_id,source,used_upload,used_download,reset_policy,created_at)
 SELECT 'cron:'||id||':'||NEW.scheduled_at,id,'cron',u,d,reset_policy,NEW.created_at FROM v2_user
 WHERE id=NEW.user_id AND next_reset_at=NEW.scheduled_at AND next_reset_at<=NEW.created_at AND plan_id IS NOT NULL
 AND reset_policy<>'never' AND banned=0 AND expired_at>NEW.created_at;
 UPDATE v2_user SET u=0,d=0,traffic_epoch=traffic_epoch+1,next_reset_at=NEW.next_reset_at,reset_retry_at=0,reset_error_code=NULL,config_version=config_version+1,updated_at=NEW.created_at
 WHERE id=NEW.user_id AND next_reset_at=NEW.scheduled_at AND next_reset_at<=NEW.created_at AND plan_id IS NOT NULL
 AND reset_policy<>'never' AND banned=0 AND expired_at>NEW.created_at;
END;

CREATE TRIGGER subscribe_templates_bound BEFORE INSERT ON v2_subscribe_templates
WHEN (SELECT COUNT(*) FROM v2_subscribe_templates)>=100
BEGIN SELECT RAISE(ABORT,'subscription_template_limit'); END;

CREATE TRIGGER subscribe_templates_format_immutable BEFORE UPDATE OF format ON v2_subscribe_templates
WHEN NEW.format<>OLD.format
BEGIN SELECT RAISE(ABORT,'subscription_template_format_immutable'); END;

CREATE TRIGGER subscribe_templates_revision_insert AFTER INSERT ON v2_subscribe_templates
BEGIN UPDATE revisions SET value=value+1 WHERE key='subscription_templates'; END;

CREATE TRIGGER subscribe_templates_revision_update AFTER UPDATE ON v2_subscribe_templates
BEGIN UPDATE revisions SET value=value+1 WHERE key='subscription_templates'; END;

CREATE TRIGGER subscribe_templates_revision_delete AFTER DELETE ON v2_subscribe_templates
BEGIN UPDATE revisions SET value=value+1 WHERE key='subscription_templates'; END;

CREATE TRIGGER node_status_snapshot_insert AFTER INSERT ON node_status
WHEN json_type(NEW.status_json)='object' AND NEW.status_json<>'{}'
BEGIN
 UPDATE node_status SET status_updated_at=NEW.last_seen_at WHERE node_id=NEW.node_id;
END;

CREATE TRIGGER node_status_snapshot_update AFTER UPDATE OF status_json ON node_status
BEGIN
 UPDATE node_status SET status_updated_at=CASE
   WHEN json_type(NEW.status_json)='object' AND NEW.status_json<>'{}' THEN NEW.last_seen_at
   ELSE NULL END WHERE node_id=NEW.node_id;
END;

CREATE TRIGGER node_operation_collision BEFORE INSERT ON node_admin_operation
WHEN EXISTS(SELECT 1 FROM node_admin_operation WHERE request_id=NEW.request_id AND (actor_id<>NEW.actor_id OR action<>NEW.action OR payload_hash<>NEW.payload_hash))
BEGIN SELECT RAISE(ABORT,'node_operation_id_conflict'); END;

CREATE TRIGGER node_parent_insert BEFORE INSERT ON v2_server WHEN NEW.parent_id IS NOT NULL
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_server p WHERE p.id=NEW.parent_id AND p.parent_id IS NULL AND p.deleted_at IS NULL)
   OR NEW.parent_id=NEW.id OR NEW.machine_id IS NOT NULL THEN RAISE(ABORT,'invalid_node_parent') END;
 SELECT CASE WHEN (SELECT COUNT(*) FROM v2_server WHERE parent_id=NEW.parent_id AND deleted_at IS NULL)>=100 THEN RAISE(ABORT,'node_child_limit') END;
END;

CREATE TRIGGER node_parent_update BEFORE UPDATE OF parent_id,machine_id ON v2_server WHEN NEW.parent_id IS NOT NULL
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_server p WHERE p.id=NEW.parent_id AND p.parent_id IS NULL AND p.deleted_at IS NULL)
   OR NEW.parent_id=NEW.id OR NEW.machine_id IS NOT NULL
   OR EXISTS(SELECT 1 FROM v2_server WHERE parent_id=NEW.id AND deleted_at IS NULL)
   THEN RAISE(ABORT,'invalid_node_parent') END;
 SELECT CASE WHEN OLD.parent_id IS NOT NEW.parent_id AND (SELECT COUNT(*) FROM v2_server WHERE parent_id=NEW.parent_id AND deleted_at IS NULL)>=100 THEN RAISE(ABORT,'node_child_limit') END;
END;

CREATE TRIGGER node_alias_config_insert BEFORE INSERT ON v2_server WHEN NEW.parent_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_server p WHERE p.id=NEW.parent_id AND p.type=NEW.type AND p.server_port=NEW.server_port AND p.group_ids=NEW.group_ids AND p.protocol_settings=NEW.protocol_settings AND p.route_ids=NEW.route_ids AND p.rate_bps=NEW.rate_bps AND p.transfer_enable=NEW.transfer_enable AND p.rate_time_enable=NEW.rate_time_enable AND p.rate_time_ranges=NEW.rate_time_ranges) THEN RAISE(ABORT,'invalid_alias_config') END;
END;

CREATE TRIGGER node_alias_config_update BEFORE UPDATE ON v2_server WHEN NEW.parent_id IS NOT NULL AND NEW.deleted_at IS NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_server p WHERE p.id=NEW.parent_id AND p.type=NEW.type AND p.server_port=NEW.server_port AND p.group_ids=NEW.group_ids AND p.protocol_settings=NEW.protocol_settings AND p.route_ids=NEW.route_ids AND p.rate_bps=NEW.rate_bps AND p.transfer_enable=NEW.transfer_enable AND p.rate_time_enable=NEW.rate_time_enable AND p.rate_time_ranges=NEW.rate_time_ranges) THEN RAISE(ABORT,'invalid_alias_config') END;
END;

CREATE TRIGGER node_delete_protect BEFORE UPDATE OF deleted_at ON v2_server WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM v2_server WHERE parent_id=NEW.id AND deleted_at IS NULL) THEN RAISE(ABORT,'node_has_children') END;
END;

CREATE TRIGGER node_routes_insert AFTER INSERT ON v2_server BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.route_ids) j LEFT JOIN v2_server_route r ON r.id=j.value AND r.deleted_at IS NULL WHERE r.id IS NULL) THEN RAISE(ABORT,'invalid_node_route') END;
 INSERT INTO server_route_binding SELECT NEW.id,CAST(value AS INTEGER),CAST(key AS INTEGER) FROM json_each(NEW.route_ids);
END;

CREATE TRIGGER node_routes_update AFTER UPDATE OF route_ids ON v2_server BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.route_ids) j LEFT JOIN v2_server_route r ON r.id=j.value AND r.deleted_at IS NULL WHERE r.id IS NULL) THEN RAISE(ABORT,'invalid_node_route') END;
 DELETE FROM server_route_binding WHERE server_id=NEW.id;
 INSERT INTO server_route_binding SELECT NEW.id,CAST(value AS INTEGER),CAST(key AS INTEGER) FROM json_each(NEW.route_ids);
END;

CREATE TRIGGER node_children_sync AFTER UPDATE OF type,server_port,group_ids,protocol_settings,rate_bps,transfer_enable,rate_time_enable,rate_time_ranges,route_ids ON v2_server
WHEN NEW.parent_id IS NULL
BEGIN
 UPDATE v2_server SET type=NEW.type,server_port=NEW.server_port,group_ids=NEW.group_ids,
 protocol_settings=NEW.protocol_settings,rate_bps=NEW.rate_bps,transfer_enable=NEW.transfer_enable,rate_time_enable=NEW.rate_time_enable,
 rate_time_ranges=NEW.rate_time_ranges,route_ids=NEW.route_ids,revision=revision+1,updated_at=unixepoch()
 WHERE parent_id=NEW.id AND deleted_at IS NULL;
END;

CREATE TRIGGER node_no_physical_delete BEFORE DELETE ON v2_server
BEGIN SELECT RAISE(ABORT,'node_archive_required'); END;

CREATE TRIGGER node_route_delete_protect BEFORE UPDATE OF deleted_at ON v2_server_route WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM server_route_binding b JOIN v2_server s ON s.id=b.server_id WHERE b.route_id=NEW.id AND s.deleted_at IS NULL) THEN RAISE(ABORT,'node_route_in_use') END;
END;

CREATE TRIGGER user_operation_validate BEFORE INSERT ON admin_user_operation BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM admin_user_operation WHERE id=NEW.id AND (actor_id<>NEW.actor_id OR kind<>NEW.kind OR request_hash<>NEW.request_hash))
 THEN RAISE(ABORT,'user_operation_conflict') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.actor_id AND is_admin=1 AND banned=0 AND archived_at IS NULL)
 THEN RAISE(ABORT,'user_operation_actor') END;
END;

CREATE TRIGGER user_operation_item_validate BEFORE INSERT ON admin_user_operation_item BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND config_version=NEW.expected_version AND archived_at IS NULL AND is_admin=0)
 THEN RAISE(ABORT,'user_operation_changed') END;
END;

CREATE TRIGGER user_operation_apply AFTER INSERT ON admin_user_operation_item BEGIN
 UPDATE v2_user SET banned=CASE (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id) WHEN 'unban' THEN 0 ELSE 1 END,
  config_version=config_version+1,updated_at=unixepoch()
 WHERE id=NEW.user_id AND (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id) IN ('ban','unban');
 UPDATE v2_user SET banned=1,archived_at=unixepoch(),plan_id=NULL,group_id=NULL,transfer_enable=0,expired_at=0,
  next_reset_at=NULL,reset_day=NULL,reset_month=NULL,reset_policy='never',reset_traffic_method='never',
  reset_retry_at=0,reset_error_code=NULL,speed_limit=0,device_limit=0,
  service_generation=service_generation+1,config_version=config_version+1,updated_at=unixepoch()
 WHERE id=NEW.user_id AND (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id)='archive';
 UPDATE v2_user SET config_version=config_version+1,updated_at=unixepoch()
 WHERE id=NEW.user_id AND (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id)='reset_subscription';
 DELETE FROM sessions WHERE user_id=NEW.user_id AND (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id) IN ('ban','archive');
 DELETE FROM online_device WHERE user_id=NEW.user_id AND (SELECT kind FROM admin_user_operation WHERE id=NEW.operation_id) IN ('ban','archive','reset_subscription');
 INSERT INTO audit_log(actor_id,action,target,detail)
 SELECT actor_id,'user.'||kind,CAST(NEW.user_id AS TEXT),json_object('request_id',id,'note',note) FROM admin_user_operation WHERE id=NEW.operation_id;
END;

CREATE TRIGGER user_operation_immutable_update BEFORE UPDATE ON admin_user_operation BEGIN SELECT RAISE(ABORT,'immutable_user_operation'); END;

CREATE TRIGGER user_operation_immutable_delete BEFORE DELETE ON admin_user_operation BEGIN SELECT RAISE(ABORT,'immutable_user_operation'); END;

CREATE TRIGGER user_operation_item_immutable_update BEFORE UPDATE ON admin_user_operation_item BEGIN SELECT RAISE(ABORT,'immutable_user_operation'); END;

CREATE TRIGGER user_operation_item_immutable_delete BEFORE DELETE ON admin_user_operation_item BEGIN SELECT RAISE(ABORT,'immutable_user_operation'); END;

CREATE TRIGGER archived_user_protection BEFORE UPDATE ON v2_user
 WHEN OLD.archived_at IS NOT NULL AND (NEW.archived_at IS NOT OLD.archived_at OR NEW.banned<>1 OR NEW.is_admin<>0 OR NEW.plan_id IS NOT NULL OR NEW.group_id IS NOT NULL OR NEW.transfer_enable<>0 OR NEW.expired_at IS NOT 0)
 BEGIN SELECT RAISE(ABORT,'user_archived'); END;

CREATE TRIGGER archived_service_protection BEFORE INSERT ON user_service_change
 WHEN EXISTS(SELECT 1 FROM v2_user WHERE id=NEW.user_id AND archived_at IS NOT NULL)
 BEGIN SELECT RAISE(ABORT,'user_archived'); END;

CREATE TRIGGER user_history_protection BEFORE DELETE ON v2_user BEGIN SELECT RAISE(ABORT,'user_history_protected'); END;

CREATE TRIGGER notification_mail_status AFTER UPDATE OF status ON mail_outbox
 WHEN NEW.notification_id IS NOT NULL AND NEW.status IN('sent','failed','expired') BEGIN
 UPDATE notification_event SET status=NEW.status,finished_at=unixepoch() WHERE id=NEW.notification_id;
END;

CREATE TRIGGER campaign_validate BEFORE INSERT ON mail_campaign BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM mail_campaign WHERE id=NEW.id AND (actor_id<>NEW.actor_id OR request_hash<>NEW.request_hash)) THEN RAISE(ABORT,'campaign_conflict') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM mail_campaign WHERE id=NEW.id) AND (SELECT COUNT(*) FROM mail_campaign WHERE state='queued')>=10 THEN RAISE(ABORT,'campaign_limit') END;
END;

CREATE TRIGGER campaign_audit AFTER INSERT ON mail_campaign BEGIN
 INSERT INTO audit_log(actor_id,action,target,detail) VALUES(NEW.actor_id,'mail.campaign',NEW.id,json_object('audience',NEW.audience));
END;

-- Invalidate both node projections and rendered subscriptions only when a quota
-- boundary changes. Normal reports and unlimited-node resets keep caches warm.
CREATE TRIGGER node_quota_insert AFTER INSERT ON node_traffic
WHEN EXISTS(SELECT 1 FROM v2_server s WHERE s.id=NEW.node_id AND s.parent_id IS NULL AND s.transfer_enable>0 AND NEW.u>=s.transfer_enable-NEW.d)
BEGIN UPDATE revisions SET value=value+1 WHERE key='nodes'; END;

CREATE TRIGGER node_quota_update AFTER UPDATE OF u,d ON node_traffic
WHEN EXISTS(SELECT 1 FROM v2_server s WHERE s.id=NEW.node_id AND s.parent_id IS NULL AND s.transfer_enable>0 AND (OLD.u>=s.transfer_enable-OLD.d)<>(NEW.u>=s.transfer_enable-NEW.d))
BEGIN UPDATE revisions SET value=value+1 WHERE key='nodes'; END;

CREATE TRIGGER node_quota_delete AFTER DELETE ON node_traffic
WHEN EXISTS(SELECT 1 FROM v2_server s WHERE s.id=OLD.node_id AND s.parent_id IS NULL AND s.transfer_enable>0 AND OLD.u>=s.transfer_enable-OLD.d)
BEGIN UPDATE revisions SET value=value+1 WHERE key='nodes'; END;
