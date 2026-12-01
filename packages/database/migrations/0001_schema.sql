-- Fresh-install baseline. This unreleased project does not upgrade earlier development databases.
-- Run all baseline files in order through Wrangler D1 migrations.
-- Business audit/idempotency records remain immutable; excluded features have no tables.

-- Identity and administrator-assigned entitlements

CREATE TABLE v2_server_group (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE v2_plan (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES v2_server_group(id),
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  transfer_enable INTEGER NOT NULL CHECK(transfer_enable BETWEEN 1 AND 9007199254740991),
  speed_limit INTEGER NOT NULL DEFAULT 0 CHECK(speed_limit>=0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit>=0),
  reset_traffic_method TEXT NOT NULL DEFAULT 'monthly' CHECK(reset_traffic_method IN ('monthly','never')),
  renew INTEGER NOT NULL DEFAULT 1 CHECK(renew IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  reset_policy TEXT NOT NULL DEFAULT 'monthly' CHECK(reset_policy IN('monthly','never','first_day_month','first_day_year','yearly','inherit')),
  capacity_limit INTEGER CHECK(capacity_limit IS NULL OR capacity_limit BETWEEN 0 AND 2147483647)
) STRICT;

CREATE TABLE v2_user (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password TEXT NOT NULL,
  uuid TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  plan_id INTEGER REFERENCES v2_plan(id),
  group_id INTEGER REFERENCES v2_server_group(id),
  transfer_enable INTEGER NOT NULL DEFAULT 0 CHECK(transfer_enable BETWEEN 0 AND 9007199254740991),
  u INTEGER NOT NULL DEFAULT 0 CHECK(u BETWEEN 0 AND 9007199254740991),
  d INTEGER NOT NULL DEFAULT 0 CHECK(d BETWEEN 0 AND 9007199254740991),
  expired_at INTEGER,
  next_reset_at INTEGER,
  reset_day INTEGER CHECK(reset_day BETWEEN 1 AND 31),
  reset_traffic_method TEXT NOT NULL DEFAULT 'monthly' CHECK(reset_traffic_method IN ('monthly','never')),
  speed_limit INTEGER NOT NULL DEFAULT 0 CHECK(speed_limit>=0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit>=0),
  banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN (0,1)),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0,1)),
  config_version INTEGER NOT NULL DEFAULT 1,
  traffic_epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  email_verified_at INTEGER,
  service_started_at INTEGER,
  service_generation INTEGER NOT NULL DEFAULT 0,
  reset_policy TEXT NOT NULL DEFAULT 'monthly' CHECK(reset_policy IN('monthly','never','first_day_month','first_day_year','yearly')),
  reset_month INTEGER CHECK(reset_month BETWEEN 1 AND 12),
  reset_retry_at INTEGER NOT NULL DEFAULT 0,
  reset_error_code TEXT CHECK(reset_error_code IS NULL OR reset_error_code='invalid_reset_schedule'),
  archived_at INTEGER
) STRICT;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES v2_user(id) ON DELETE CASCADE,
  user_agent TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE login_attempts (
  bucket TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE TABLE account_registration (
  user_id INTEGER PRIMARY KEY REFERENCES v2_user(id),
  expected_revision INTEGER NOT NULL,
  verification_required INTEGER NOT NULL CHECK(verification_required IN(0,1)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE user_service_change (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  actor_id INTEGER NOT NULL REFERENCES v2_user(id),
  request_id TEXT NOT NULL UNIQUE,
  request_json TEXT NOT NULL CHECK(json_valid(request_json)),
  expected_version INTEGER NOT NULL CHECK(expected_version>=1),
  note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 5 AND 500),
  plan_id INTEGER REFERENCES v2_plan(id),
  group_id INTEGER REFERENCES v2_server_group(id),
  transfer_enable INTEGER NOT NULL CHECK(transfer_enable BETWEEN 0 AND 9007199254740991),
  expired_at INTEGER CHECK(expired_at IS NULL OR expired_at BETWEEN 0 AND 253402300799),
  speed_limit INTEGER NOT NULL CHECK(speed_limit BETWEEN 0 AND 100000),
  device_limit INTEGER NOT NULL CHECK(device_limit BETWEEN 0 AND 10000),
  reset_policy TEXT NOT NULL CHECK(reset_policy IN('monthly','never','first_day_month','first_day_year','yearly')),
  reset_usage INTEGER NOT NULL CHECK(reset_usage IN(0,1)),
  before_json TEXT NOT NULL CHECK(json_valid(before_json)),
  after_json TEXT NOT NULL CHECK(json_valid(after_json)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  CHECK((plan_id IS NOT NULL AND group_id IS NOT NULL) OR (plan_id IS NULL AND group_id IS NULL AND transfer_enable=0 AND speed_limit=0 AND device_limit=0 AND expired_at=0 AND reset_policy='never' AND reset_usage=1)),
  CHECK(expired_at IS NOT NULL OR reset_policy='never')
) STRICT;

CREATE TABLE admin_user_operation (
  id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES v2_user(id),
  kind TEXT NOT NULL CHECK(kind IN ('create','ban','unban','archive','reset_subscription')),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  owner TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE admin_user_operation_item (
  operation_id TEXT NOT NULL REFERENCES admin_user_operation(id),
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  expected_version INTEGER NOT NULL,
  PRIMARY KEY(operation_id,user_id)
) STRICT;

-- Nodes, routes and machine telemetry

CREATE TABLE v2_server_machine (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 255),
  notes TEXT,
  token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  last_seen_at INTEGER,
  load_status TEXT CHECK(load_status IS NULL OR json_valid(load_status)),
  last_load_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE v2_server_machine_load_history (
  machine_id INTEGER NOT NULL REFERENCES v2_server_machine(id) ON DELETE CASCADE,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 1439),
  cpu REAL NOT NULL CHECK(cpu BETWEEN 0 AND 100),
  mem_total INTEGER NOT NULL CHECK(mem_total>=0),
  mem_used INTEGER NOT NULL CHECK(mem_used>=0),
  disk_total INTEGER NOT NULL CHECK(disk_total>=0),
  disk_used INTEGER NOT NULL CHECK(disk_used>=0),
  net_in_speed REAL CHECK(net_in_speed>=0),
  net_out_speed REAL CHECK(net_out_speed>=0),
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY(machine_id,slot),
  CHECK(slot=(recorded_at/60)%1440)
) STRICT;

CREATE TABLE v2_server (
  id INTEGER PRIMARY KEY,
  subscription_id TEXT NOT NULL UNIQUE DEFAULT (
    lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)),2) || '-' || substr('89ab',(random() & 3)+1,1) || substr(hex(randomblob(2)),2) || '-' || hex(randomblob(6)))
  ) CHECK(length(subscription_id)=36 AND subscription_id=lower(subscription_id)
    AND substr(subscription_id,9,1)='-' AND substr(subscription_id,14,2)='-4'
    AND substr(subscription_id,19,1)='-' AND substr(subscription_id,20,1) IN ('8','9','a','b')
    AND substr(subscription_id,24,1)='-' AND length(replace(subscription_id,'-',''))=32
    AND replace(subscription_id,'-','') NOT GLOB '*[^0-9a-f]*'),
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('vmess','vless','trojan','shadowsocks','hysteria2','tuic','anytls','naive','socks','http')),
  host TEXT NOT NULL,
  port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
  server_port INTEGER NOT NULL CHECK(server_port BETWEEN 1 AND 65535),
  group_ids TEXT NOT NULL CHECK(json_valid(group_ids) AND json_type(group_ids)='array'),
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags)),
  protocol_settings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(protocol_settings)),
  rate_bps INTEGER NOT NULL DEFAULT 10000 CHECK(rate_bps BETWEEN 0 AND 1000000),
  transfer_enable INTEGER NOT NULL DEFAULT 0 CHECK(transfer_enable BETWEEN 0 AND 9007199254740991),
  show INTEGER NOT NULL DEFAULT 1 CHECK(show IN (0,1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  token_hash TEXT,
  machine_id INTEGER REFERENCES v2_server_machine(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  deleted_at INTEGER,
  parent_id INTEGER REFERENCES v2_server(id),
  route_ids TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(route_ids) AND json_type(route_ids)='array'),
  rate_time_enable INTEGER NOT NULL DEFAULT 0 CHECK(rate_time_enable IN(0,1)),
  rate_time_ranges TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(rate_time_ranges) AND json_type(rate_time_ranges)='array')
) STRICT;

CREATE TABLE server_group_members (
  server_id INTEGER NOT NULL REFERENCES v2_server(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES v2_server_group(id),
  PRIMARY KEY(server_id,group_id)
) STRICT;

CREATE TABLE v2_server_route (
  id INTEGER PRIMARY KEY,
  remarks TEXT NOT NULL,
  match TEXT NOT NULL CHECK(json_valid(match) AND json_type(match)='array'),
  action TEXT NOT NULL CHECK(action IN('block','direct','dns','proxy')),
  action_value TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  deleted_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE server_route_binding (
  server_id INTEGER NOT NULL REFERENCES v2_server(id),
  route_id INTEGER NOT NULL REFERENCES v2_server_route(id),
  position INTEGER NOT NULL,
  PRIMARY KEY(server_id,route_id)
) STRICT;

CREATE TABLE node_status (
  node_id INTEGER PRIMARY KEY REFERENCES v2_server(id) ON DELETE CASCADE,
  last_seen_at INTEGER NOT NULL,
  status_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(status_json)),
  status_updated_at INTEGER
) STRICT;

CREATE TABLE node_report_batch (
  node_id INTEGER NOT NULL REFERENCES v2_server(id),
  report_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  ingest_owner TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(node_id,report_id)
) STRICT;

CREATE TABLE node_online_connection (
  node_id INTEGER NOT NULL REFERENCES v2_server(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES v2_user(id) ON DELETE CASCADE,
  connections INTEGER NOT NULL CHECK(connections BETWEEN 0 AND 9007199254740991),
  seen_at INTEGER NOT NULL,
  PRIMARY KEY(node_id,user_id)
) STRICT;

CREATE TABLE node_metrics (
  node_id INTEGER PRIMARY KEY REFERENCES v2_server(id) ON DELETE CASCADE,
  metrics_json TEXT NOT NULL CHECK(json_valid(metrics_json)),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE online_device (
  node_id INTEGER NOT NULL REFERENCES v2_server(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES v2_user(id) ON DELETE CASCADE,
  ip TEXT NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY(node_id,user_id,ip)
) STRICT;

CREATE TABLE node_admin_operation (
  request_id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES v2_user(id),
  action TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  owner TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 1 CHECK(verified=1),
  result_json TEXT NOT NULL DEFAULT 'true' CHECK(json_valid(result_json)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

-- Traffic accounting and audited resets

-- Node counters are reset independently from user usage and daily history.
CREATE TABLE node_traffic (
  node_id INTEGER PRIMARY KEY REFERENCES v2_server(id),
  u INTEGER NOT NULL DEFAULT 0 CHECK(u BETWEEN 0 AND 9007199254740991),
  d INTEGER NOT NULL DEFAULT 0 CHECK(d BETWEEN 0 AND 9007199254740991),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  reset_at INTEGER
) STRICT;

CREATE TABLE traffic_batch (
  node_id INTEGER NOT NULL REFERENCES v2_server(id),
  batch_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ingest_owner TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(node_id,batch_id)
) STRICT;

CREATE TABLE traffic_event (
  id INTEGER PRIMARY KEY,
  node_id INTEGER NOT NULL,
  batch_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  raw_u INTEGER NOT NULL CHECK(raw_u>=0),
  raw_d INTEGER NOT NULL CHECK(raw_d>=0),
  billed_u INTEGER NOT NULL CHECK(billed_u>=0),
  billed_d INTEGER NOT NULL CHECK(billed_d>=0),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(node_id,batch_id) REFERENCES traffic_batch(node_id,batch_id),
  UNIQUE(node_id,batch_id,user_id)
) STRICT;

CREATE TABLE user_traffic_daily (
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  node_id INTEGER NOT NULL REFERENCES v2_server(id),
  day INTEGER NOT NULL,
  u INTEGER NOT NULL DEFAULT 0,
  d INTEGER NOT NULL DEFAULT 0,
  raw_u INTEGER NOT NULL DEFAULT 0,
  raw_d INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,node_id,day)
) STRICT;

CREATE TABLE traffic_reset_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  reset_key TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  next_reset_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE(user_id,reset_key)
) STRICT;

CREATE TABLE traffic_reset_event (
  id INTEGER PRIMARY KEY,
  request_key TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  source TEXT NOT NULL CHECK(source IN('cron','admin')),
  used_upload INTEGER NOT NULL CHECK(used_upload>=0),
  used_download INTEGER NOT NULL CHECK(used_download>=0),
  reset_policy TEXT NOT NULL CHECK(reset_policy IN('monthly','never','first_day_month','first_day_year','yearly')),
  actor_id INTEGER REFERENCES v2_user(id),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

-- Renewal codes and redemption history

CREATE TABLE renewal_batch (
  id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES v2_user(id),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  ingest_owner TEXT NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100),
  created_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE renewal_code (
  id INTEGER PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES renewal_batch(id),
  code_hash TEXT NOT NULL UNIQUE CHECK(length(code_hash)=64),
  code_hint TEXT NOT NULL,
  plan_id INTEGER NOT NULL REFERENCES v2_plan(id),
  days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3650),
  reset_traffic INTEGER NOT NULL DEFAULT 0 CHECK(reset_traffic IN(0,1)),
  max_uses INTEGER NOT NULL CHECK(max_uses BETWEEN 1 AND 10000),
  per_user_limit INTEGER NOT NULL CHECK(per_user_limit BETWEEN 1 AND max_uses),
  bound_user_id INTEGER REFERENCES v2_user(id),
  starts_at INTEGER,
  ends_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count BETWEEN 0 AND max_uses),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  CHECK(starts_at IS NULL OR ends_at IS NULL OR starts_at<ends_at)
) STRICT;

CREATE TABLE renewal_redemption (
  id INTEGER PRIMARY KEY,
  code_id INTEGER NOT NULL REFERENCES renewal_code(id),
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  request_id TEXT NOT NULL,
  expected_version INTEGER NOT NULL,
  code_revision INTEGER NOT NULL,
  plan_id INTEGER NOT NULL REFERENCES v2_plan(id),
  plan_name TEXT NOT NULL,
  days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 3650),
  reset_traffic INTEGER NOT NULL CHECK(reset_traffic IN(0,1)),
  old_expired_at INTEGER NOT NULL,
  new_expired_at INTEGER NOT NULL CHECK(new_expired_at>old_expired_at AND new_expired_at<=253402300799),
  before_json TEXT NOT NULL CHECK(json_valid(before_json)),
  after_json TEXT NOT NULL CHECK(json_valid(after_json)),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  UNIQUE(user_id,request_id)
) STRICT;

-- Settings, subscription templates and content

CREATE TABLE v2_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL CHECK(json_valid(value)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE revisions (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
) STRICT;

CREATE TABLE v2_subscribe_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  format TEXT NOT NULL CHECK(format IN ('clash','sing_box','surge','stash')),
  content TEXT NOT NULL CHECK(json_valid(content) AND json_type(content)='object' AND length(CAST(content AS BLOB))<=65536),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision BETWEEN 1 AND 9007199254740990),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
  UNIQUE(format,name)
);

CREATE TABLE v2_notice (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  show INTEGER NOT NULL DEFAULT 1 CHECK(show IN (0,1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  sort INTEGER NOT NULL DEFAULT 0 CHECK(sort BETWEEN 0 AND 100000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
  deleted_at INTEGER,
  img_url TEXT NOT NULL DEFAULT '' CHECK(length(img_url)<=2048),
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags) AND json_type(tags)='array'),
  popup INTEGER NOT NULL DEFAULT 0 CHECK(popup IN (0,1))
) STRICT;

CREATE TABLE v2_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  show INTEGER NOT NULL DEFAULT 1 CHECK(show IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
  language TEXT NOT NULL DEFAULT 'zh-CN' CHECK(length(language) BETWEEN 2 AND 35),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0)
) STRICT;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES v2_user(id),
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- Identity mail, opt-in notifications and scheduled jobs

CREATE TABLE email_challenge (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','reset_password','verify_email')),
  user_id INTEGER REFERENCES v2_user(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL CHECK(length(code_hash)=64),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>created_at),
  consumed_at INTEGER,
  consumed_by TEXT
) STRICT;

CREATE TABLE email_send_cooldown (
  bucket TEXT PRIMARY KEY,
  next_at INTEGER NOT NULL
) STRICT;

CREATE TABLE mail_outbox (
  id TEXT PRIMARY KEY,
  challenge_id TEXT UNIQUE REFERENCES email_challenge(id) ON DELETE SET NULL,
  from_email TEXT,
  to_email TEXT,
  subject TEXT,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','retry','sent','failed','expired')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  available_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  lease_owner TEXT,
  lease_until INTEGER,
  provider_id TEXT,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  notification_id TEXT REFERENCES notification_event(id)
) STRICT;

CREATE TABLE notification_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES v2_user(id),
  revision INTEGER NOT NULL DEFAULT 1,
  remind_expire INTEGER NOT NULL DEFAULT 1 CHECK(remind_expire IN(0,1)),
  remind_traffic INTEGER NOT NULL DEFAULT 1 CHECK(remind_traffic IN(0,1)),
  announcements INTEGER NOT NULL DEFAULT 0 CHECK(announcements IN(0,1)),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch())
) STRICT;

CREATE TABLE mail_campaign (
  id TEXT PRIMARY KEY,
  actor_id INTEGER NOT NULL REFERENCES v2_user(id),
  request_hash TEXT NOT NULL,
  subject TEXT NOT NULL,
  content TEXT,
  audience TEXT NOT NULL CHECK(audience IN('all','active','selected')),
  user_ids TEXT NOT NULL CHECK(json_valid(user_ids)),
  max_user_id INTEGER NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN('queued','completed','cancelled')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  completed_at INTEGER
) STRICT;

CREATE TABLE notification_event (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  kind TEXT NOT NULL CHECK(kind IN('expiry','traffic','campaign')),
  campaign_id TEXT REFERENCES mail_campaign(id),
  mail_id TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN('queued','sent','failed','expired')),
  created_at INTEGER NOT NULL DEFAULT(unixepoch()),
  finished_at INTEGER
) STRICT;

CREATE TABLE notification_scan (
  id INTEGER PRIMARY KEY CHECK(id=1),
  cursor INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE job_state (
  job TEXT PRIMARY KEY CHECK(job IN('traffic_reset','cleanup','mail')),
  lease_owner TEXT,
  lease_until INTEGER,
  next_allowed_at INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_status TEXT NOT NULL DEFAULT 'never' CHECK(last_status IN('never','running','succeeded','partial','failed','abandoned')),
  last_started_at INTEGER,
  last_finished_at INTEGER,
  duration_ms INTEGER,
  last_error_code TEXT,
  last_error_class TEXT,
  counts TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(counts)),
  total_runs INTEGER NOT NULL DEFAULT 0,
  total_failures INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  CHECK((lease_owner IS NULL)=(lease_until IS NULL))
) STRICT;

CREATE TABLE job_runs (
  id TEXT PRIMARY KEY,
  job TEXT NOT NULL REFERENCES job_state(job),
  trigger_source TEXT NOT NULL CHECK(trigger_source IN('cron','manual','test')),
  status TEXT NOT NULL CHECK(status IN('running','succeeded','partial','failed','abandoned')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_ms INTEGER,
  error_code TEXT,
  error_class TEXT,
  counts TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(counts))
) STRICT;

-- Derived policy and capacity views.

CREATE VIEW plan_capacity_usage AS SELECT p.id AS plan_id,p.capacity_limit,
 (SELECT COUNT(*) FROM v2_user u WHERE u.plan_id=p.id AND (u.expired_at IS NULL OR u.expired_at>unixepoch())) AS active_count
 FROM v2_plan p;

CREATE VIEW registration_policy_live AS SELECT
 (SELECT value FROM revisions WHERE key='settings') AS revision,
 COALESCE(json_extract((SELECT value FROM v2_settings WHERE key='registration_open'),'$'),1) AS registration_open,
 COALESCE(json_extract((SELECT value FROM v2_settings WHERE key='email_whitelist_enable'),'$'),0) AS email_whitelist_enable,
 COALESCE((SELECT value FROM v2_settings WHERE key='email_whitelist_suffix'),'[]') AS email_whitelist_suffix,
 json_extract((SELECT value FROM v2_settings WHERE key='email_verify_required'),'$') AS email_verify_required;

-- Lookup and bounded-maintenance indexes.

CREATE INDEX user_group ON v2_user(group_id,banned,expired_at);

CREATE INDEX user_reset ON v2_user(next_reset_at) WHERE next_reset_at IS NOT NULL;

CREATE INDEX session_expiry ON sessions(expires_at);

CREATE INDEX session_user ON sessions(user_id);

CREATE INDEX attempts_expiry ON login_attempts(expires_at);

CREATE INDEX group_nodes ON server_group_members(group_id,server_id);

CREATE INDEX traffic_day ON user_traffic_daily(day,node_id);

CREATE INDEX traffic_batch_expiry ON traffic_batch(created_at);

CREATE INDEX traffic_event_expiry ON traffic_event(created_at,id);

CREATE INDEX online_user ON online_device(user_id,seen_at);

CREATE INDEX online_expiry ON online_device(seen_at);

CREATE UNIQUE INDEX email_challenge_active ON email_challenge(email,purpose) WHERE consumed_at IS NULL;

CREATE INDEX email_challenge_expiry ON email_challenge(expires_at);

CREATE INDEX email_cooldown_expiry ON email_send_cooldown(next_at);

CREATE INDEX mail_outbox_ready ON mail_outbox(status,available_at);

CREATE INDEX mail_outbox_expiry ON mail_outbox(expires_at);

CREATE INDEX reset_event_user ON traffic_reset_event(user_id,id DESC);

CREATE INDEX job_runs_recent ON job_runs(job,started_at DESC,id DESC);

CREATE INDEX job_runs_active ON job_runs(job,status);

CREATE INDEX operational_mail_status ON mail_outbox(status,created_at);

CREATE INDEX operational_reset_errors ON v2_user(reset_error_code) WHERE reset_error_code IS NOT NULL;

CREATE INDEX active_node_status ON node_status(last_seen_at);

CREATE INDEX plan_active_capacity ON v2_user(plan_id,expired_at);

CREATE INDEX service_change_user ON user_service_change(user_id,id DESC);

CREATE INDEX machine_history_time ON v2_server_machine_load_history(machine_id,recorded_at DESC);

CREATE INDEX renewal_codes_batch ON renewal_code(batch_id,id);

CREATE INDEX renewal_history ON renewal_redemption(user_id,id DESC);

CREATE INDEX renewal_usage_limit ON renewal_redemption(code_id,user_id);

CREATE INDEX server_visibility ON v2_server(enabled,show,sort);

CREATE INDEX servers_machine ON v2_server(machine_id,enabled,sort,id);

CREATE INDEX operational_traffic_due ON v2_user(next_reset_at) WHERE reset_policy<>'never' AND plan_id IS NOT NULL AND banned=0;

CREATE INDEX idx_knowledge_language_visible_sort ON v2_knowledge(language,show,sort,id);

CREATE UNIQUE INDEX idx_subscribe_templates_enabled ON v2_subscribe_templates(format) WHERE enabled=1;

CREATE INDEX node_connection_recent ON node_online_connection(node_id,seen_at DESC,user_id);

CREATE INDEX server_parent_active ON v2_server(parent_id,deleted_at);

CREATE INDEX server_routes_reference ON server_route_binding(route_id,server_id);

CREATE INDEX user_archive_idx ON v2_user(archived_at,id);

CREATE INDEX traffic_daily_day_user ON user_traffic_daily(day,user_id);

CREATE INDEX traffic_daily_day_node ON user_traffic_daily(day,node_id);

CREATE INDEX mail_campaign_pending ON mail_campaign(state,created_at,id);

CREATE INDEX notification_user_kind ON notification_event(user_id,kind,created_at);

CREATE INDEX notification_campaign ON notification_event(campaign_id,status);

CREATE INDEX notification_cleanup ON notification_event(finished_at,id);

CREATE UNIQUE INDEX mail_notification_unique ON mail_outbox(notification_id) WHERE notification_id IS NOT NULL;

CREATE INDEX notification_pending_payload ON notification_event(created_at,id) WHERE status='queued' AND mail_id IS NULL;

CREATE INDEX notices_admin_order ON v2_notice(sort,id DESC) WHERE deleted_at IS NULL;

CREATE INDEX notices_public_order ON v2_notice(sort,id DESC) WHERE deleted_at IS NULL AND show=1;

CREATE INDEX notices_popup_order ON v2_notice(sort,id DESC) WHERE deleted_at IS NULL AND show=1 AND popup=1;

-- Initial policy metadata is seeded before revision triggers are installed.
INSERT INTO revisions(key,value) VALUES ('nodes',1),('settings',1),('subscription_templates',1);
INSERT INTO v2_settings(key,value) VALUES
  ('site','{"app_url":"","api_url":"","allowed_origins":[],"subscribe_path":"s"}'),
  ('site_name','"Xboard Edge"'),
  ('registration_open','true'),
  ('reset_traffic_method','"monthly"'),
  ('email_whitelist_enable','false'),
  ('email_whitelist_suffix','[]');
