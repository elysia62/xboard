-- Fresh-install baseline. This unreleased project does not upgrade earlier development databases.
-- Apply this file to an empty D1 database through Wrangler migrations.
-- Business audit/idempotency records remain immutable; excluded features have no tables.

-- Identity and administrator-assigned entitlements

CREATE TABLE v2_server_group (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK(length(name) BETWEEN 2 AND 50 AND instr(name,char(0))=0 AND name NOT GLOB '*[^a-zA-Z0-9一-龥_-]*'),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE v2_plan (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES v2_server_group(id),
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags) AND json_type(tags)='array' AND json_array_length(tags)<=20),
  transfer_enable INTEGER NOT NULL CHECK(transfer_enable BETWEEN 1 AND 9007199254740991),
  speed_limit INTEGER NOT NULL DEFAULT 0 CHECK(speed_limit>=0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit>=0),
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
  remarks TEXT NOT NULL DEFAULT '' CHECK(length(remarks)<=2000),
  telegram_id INTEGER UNIQUE CHECK(telegram_id IS NULL OR telegram_id BETWEEN 1 AND 4503599627370495),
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
  speed_limit INTEGER NOT NULL DEFAULT 0 CHECK(speed_limit>=0),
  device_limit INTEGER NOT NULL DEFAULT 0 CHECK(device_limit>=0),
  banned INTEGER NOT NULL DEFAULT 0 CHECK(banned IN (0,1)),
  is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0,1)),
  config_version INTEGER NOT NULL DEFAULT 1,
  traffic_epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  service_started_at INTEGER,
  service_generation INTEGER NOT NULL DEFAULT 0,
  reset_policy TEXT NOT NULL DEFAULT 'monthly' CHECK(reset_policy IN('monthly','never','first_day_month','first_day_year','yearly')),
  reset_month INTEGER CHECK(reset_month BETWEEN 1 AND 12),
  reset_retry_at INTEGER NOT NULL DEFAULT 0,
  reset_error_code TEXT CHECK(reset_error_code IS NULL OR reset_error_code='invalid_reset_schedule'),
  archived_at INTEGER
) STRICT;

-- One bounded, shared authorization snapshot per permission group; no KV copy.
-- Time-based expiry is filtered at delivery, while SQL changes invalidate here.
CREATE TABLE node_user_snapshot (
  group_id INTEGER PRIMARY KEY REFERENCES v2_server_group(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  users_json TEXT CHECK(users_json IS NULL OR (json_valid(users_json) AND json_type(users_json)='array' AND json_array_length(users_json)<=5000 AND length(CAST(users_json AS BLOB))<=1048576)),
  built_at INTEGER,
  CHECK(users_json IS NULL OR built_at IS NOT NULL)
) STRICT;

-- Telegram Bot credentials are read only by the Bot integration.
CREATE TABLE telegram_config (
  id INTEGER PRIMARY KEY CHECK(id=1),
  bot_enable INTEGER NOT NULL CHECK(bot_enable IN (0,1)),
  bot_token TEXT NOT NULL DEFAULT '',
  webhook_url TEXT NOT NULL DEFAULT '',
  discuss_link TEXT NOT NULL DEFAULT '',
  bot_username TEXT NOT NULL DEFAULT '',
  webhook_secret TEXT NOT NULL DEFAULT '',
  webhook_registered INTEGER NOT NULL DEFAULT 0 CHECK(webhook_registered IN (0,1)),
  site_origin TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1
) STRICT;

-- A Telegram message ID increases within its chat. Only binding commands need a cursor.
CREATE TABLE telegram_binding_cursor (
  bot_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  reply TEXT NOT NULL,
  pending INTEGER NOT NULL CHECK(pending IN (0,1)),
  PRIMARY KEY(bot_id,chat_id)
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
  code TEXT CHECK(code IS NULL OR (length(code) BETWEEN 1 AND 255 AND instr(code, char(0))=0)),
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

CREATE UNIQUE INDEX idx_server_code_type ON v2_server(code,type) WHERE code IS NOT NULL AND deleted_at IS NULL;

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
  status_updated_at INTEGER,
  metrics_json TEXT CHECK(metrics_json IS NULL OR json_valid(metrics_json)),
  metrics_updated_at INTEGER,
  online_updated_at INTEGER
) STRICT;

CREATE TABLE node_report_batch (
  node_id INTEGER NOT NULL REFERENCES v2_server(id),
  report_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  ingest_owner TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(node_id,report_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE node_online_connection (
  node_id INTEGER NOT NULL REFERENCES v2_server(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES v2_user(id) ON DELETE CASCADE,
  connections INTEGER NOT NULL CHECK(connections BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY(node_id,user_id)
) STRICT, WITHOUT ROWID;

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
) STRICT, WITHOUT ROWID;

CREATE TABLE traffic_event (
  id INTEGER PRIMARY KEY,
  node_id INTEGER NOT NULL,
  batch_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES v2_user(id),
  raw_u INTEGER NOT NULL CHECK(raw_u>=0),
  raw_d INTEGER NOT NULL CHECK(raw_d>=0),
  billed_u INTEGER NOT NULL CHECK(billed_u>=0),
  billed_d INTEGER NOT NULL CHECK(billed_d>=0),
  rate_bps INTEGER NOT NULL DEFAULT 10000 CHECK(rate_bps BETWEEN 0 AND 1000000),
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
  rate_bps INTEGER NOT NULL DEFAULT 10000 CHECK(rate_bps BETWEEN 0 AND 1000000),
  PRIMARY KEY(user_id,day DESC,rate_bps,node_id)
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
  format TEXT NOT NULL CHECK(format IN ('sing_box','clash','clashmeta','stash','surge','surfboard')),
  content TEXT NOT NULL CHECK(json_valid(content) AND json_type(content)='object' AND length(CAST(content AS BLOB))<=65536),
  source TEXT CHECK(source IS NULL OR length(CAST(source AS BLOB))<=65536),
  syntax TEXT CHECK((source IS NULL AND syntax IS NULL) OR (source IS NOT NULL AND syntax IS NOT NULL AND syntax IN ('json','yaml','ini'))),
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
  sort_tie INTEGER,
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
  sort_tie INTEGER,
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

-- Scheduled jobs
CREATE TABLE job_state (
  job TEXT PRIMARY KEY CHECK(job IN('traffic_reset','cleanup')),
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
 COALESCE((SELECT value FROM v2_settings WHERE key='email_whitelist_suffix'),'[]') AS email_whitelist_suffix;

-- Lookup and bounded-maintenance indexes.

CREATE INDEX user_group ON v2_user(group_id,banned,expired_at);

CREATE INDEX user_reset ON v2_user(next_reset_at) WHERE next_reset_at IS NOT NULL;

CREATE INDEX session_expiry ON sessions(expires_at);

CREATE INDEX session_user ON sessions(user_id);

CREATE INDEX attempts_expiry ON login_attempts(expires_at);

CREATE INDEX group_nodes ON server_group_members(group_id,server_id);

CREATE INDEX traffic_event_expiry ON traffic_event(created_at,id);

CREATE INDEX online_user ON online_device(user_id,seen_at);

CREATE INDEX online_expiry ON online_device(seen_at);

CREATE INDEX reset_event_user ON traffic_reset_event(user_id,id DESC);

CREATE INDEX job_runs_recent ON job_runs(job,started_at DESC,id DESC);

CREATE INDEX job_runs_active ON job_runs(job,status);

CREATE INDEX operational_reset_errors ON v2_user(reset_error_code) WHERE reset_error_code IS NOT NULL;

CREATE INDEX plan_active_capacity ON v2_user(plan_id,expired_at);

CREATE INDEX service_change_user ON user_service_change(user_id,id DESC);

CREATE INDEX machine_history_time ON v2_server_machine_load_history(machine_id,recorded_at DESC);

CREATE INDEX renewal_codes_batch ON renewal_code(batch_id,id);

CREATE INDEX renewal_history ON renewal_redemption(user_id,id DESC);

CREATE INDEX renewal_usage_limit ON renewal_redemption(code_id,user_id);

CREATE INDEX server_visibility ON v2_server(enabled,show,sort);

CREATE INDEX servers_machine ON v2_server(machine_id,enabled,sort,id);

CREATE INDEX operational_traffic_due ON v2_user(next_reset_at) WHERE reset_policy<>'never' AND plan_id IS NOT NULL AND banned=0;

CREATE INDEX knowledge_admin_order ON v2_knowledge(sort,COALESCE(sort_tie,id) DESC,id DESC);

CREATE INDEX idx_knowledge_language_visible_sort ON v2_knowledge(language,show,sort,COALESCE(sort_tie,id) DESC,id DESC);

CREATE UNIQUE INDEX idx_subscribe_templates_enabled ON v2_subscribe_templates(format) WHERE enabled=1;

CREATE INDEX server_parent_active ON v2_server(parent_id,deleted_at);

CREATE INDEX server_routes_reference ON server_route_binding(route_id,server_id);

CREATE INDEX user_archive_idx ON v2_user(archived_at,id);

CREATE INDEX traffic_daily_day_user ON user_traffic_daily(day,user_id);

CREATE INDEX traffic_daily_day_node ON user_traffic_daily(day,node_id);

CREATE INDEX notices_admin_order ON v2_notice(sort,COALESCE(sort_tie,id) DESC,id DESC) WHERE deleted_at IS NULL;

CREATE INDEX notices_public_order ON v2_notice(sort,COALESCE(sort_tie,id) DESC,id DESC) WHERE deleted_at IS NULL AND show=1;

CREATE INDEX notices_popup_order ON v2_notice(sort,COALESCE(sort_tie,id) DESC,id DESC) WHERE deleted_at IS NULL AND show=1 AND popup=1;

-- Initial policy metadata is seeded before revision triggers are installed.
INSERT INTO revisions(key,value) VALUES ('nodes',1),('settings',1),('subscription_templates',1);
INSERT INTO v2_settings(key,value) VALUES
  ('site','{"subscribe_path":"s"}'),
  ('site_name','"Xboard Edge"'),
  ('registration_open','true'),
  ('reset_traffic_method','"first_day_month"'),
  ('email_whitelist_enable','false'),
  ('email_whitelist_suffix','[]');

-- Transactional invariants for the active business model.
-- Do not remove immutability guards: they protect idempotency, audit and accounting.

CREATE TRIGGER node_user_snapshot_group_insert AFTER INSERT ON v2_server_group BEGIN
  INSERT INTO node_user_snapshot(group_id) VALUES(NEW.id);
END;

CREATE TRIGGER node_user_snapshot_insert AFTER INSERT ON v2_user WHEN NEW.group_id IS NOT NULL BEGIN
  UPDATE node_user_snapshot SET revision=revision+1,users_json=NULL,built_at=NULL WHERE group_id=NEW.group_id;
END;

CREATE TRIGGER node_user_snapshot_delete AFTER DELETE ON v2_user WHEN OLD.group_id IS NOT NULL BEGIN
  UPDATE node_user_snapshot SET revision=revision+1,users_json=NULL,built_at=NULL WHERE group_id=OLD.group_id;
END;

-- Ordinary traffic below the quota boundary changes no authorization data and
-- must not add a snapshot write to every user's traffic-accounting update.
CREATE TRIGGER node_user_snapshot_update AFTER UPDATE OF uuid,group_id,banned,plan_id,expired_at,speed_limit,device_limit,transfer_enable,u,d ON v2_user
WHEN OLD.uuid IS NOT NEW.uuid OR OLD.group_id IS NOT NEW.group_id OR OLD.banned IS NOT NEW.banned
  OR OLD.plan_id IS NOT NEW.plan_id OR OLD.expired_at IS NOT NEW.expired_at
  OR OLD.speed_limit IS NOT NEW.speed_limit OR OLD.device_limit IS NOT NEW.device_limit
  OR (OLD.u<OLD.transfer_enable-OLD.d) IS NOT (NEW.u<NEW.transfer_enable-NEW.d)
BEGIN
  UPDATE node_user_snapshot SET revision=revision+1,users_json=NULL,built_at=NULL WHERE group_id IN(OLD.group_id,NEW.group_id);
END;

CREATE TRIGGER traffic_apply AFTER INSERT ON traffic_event BEGIN
  UPDATE v2_user SET u=u+NEW.billed_u,d=d+NEW.billed_d WHERE id=NEW.user_id;
  INSERT INTO user_traffic_daily(user_id,node_id,day,u,d,raw_u,raw_d,rate_bps)
    VALUES(NEW.user_id,NEW.node_id,NEW.created_at/86400*86400,NEW.billed_u,NEW.billed_d,NEW.raw_u,NEW.raw_d,NEW.rate_bps)
    ON CONFLICT(user_id,day,rate_bps,node_id) DO UPDATE SET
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
 reset_policy=NEW.reset_policy,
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
 UPDATE v2_user SET banned=1,archived_at=unixepoch(),telegram_id=NULL,plan_id=NULL,group_id=NULL,transfer_enable=0,expired_at=0,
  next_reset_at=NULL,reset_day=NULL,reset_month=NULL,reset_policy='never',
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
