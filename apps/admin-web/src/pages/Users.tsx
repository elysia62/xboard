import { UserRecords } from "./UserRecords";
import { adminBytes, adminDate } from "./format";
import "./ResponsiveTable.css";
import { TableColumnOptions, SortHeading } from "./TableColumns";
import { DataTablePager } from "./DataTablePager";
import { RowActions } from "./RowActions";
import { useEffect, useState } from "react";
import { UserOperations, type OperationalUser } from "./UserOperations";
import { UserTraffic } from "./UserTraffic";
import { UserService } from "./UserService";
import { UserFilters } from "./UserFilters";
import type { UserFilter } from "@xboard/contracts";
import { UserPassword } from "./UserPassword";
import { api, ADMIN, type AdminUser } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Field,
  Panel,
  Button,
  Icon,
  Badge,
  QueryState,
  Empty,
  Modal,
  Alert,
  Input,
  messageOf,
} from "@xboard/ui";

export function UsersPage({ currentUserId }: { currentUserId: number }) {
  const [search, setSearch] = useState(""),
    [keyword, setKeyword] = useState(""),
    [page, setPage] = useState(1),
    [perPage, setPerPage] = useState(20),
    [filtersOpen, setFiltersOpen] = useState(false),
    [ban, setBan] = useState<AdminUser | null>(null),
    [traffic, setTraffic] = useState<AdminUser | null>(null),
    [service, setService] = useState<AdminUser | null>(null),
    [editing, setEditing] = useState<AdminUser | null>(null),
    [records, setRecords] = useState<AdminUser | null>(null),
    [credentialAction, setCredentialAction] = useState<{
      user: AdminUser;
      requestId: string;
    } | null>(null),
    [manualCopy, setManualCopy] = useState(""),
    [copied, setCopied] = useState(false),
    [password, setPassword] = useState<AdminUser | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [sort, setSort] = useState("id"),
    [direction, setDirection] = useState<"asc" | "desc">("desc"),
    [filters, setFilters] = useState<UserFilter[]>([]),
    [hidden, setHidden] = useState<string[]>([]);
  const columns = [
    { key: "online_count", label: "在线设备" },
    { key: "banned", label: "状态" },
    { key: "plan_id", label: "订阅" },
    { key: "group_id", label: "权限组" },
    { key: "total_used", label: "已用流量" },
    { key: "transfer_enable", label: "总流量" },
    { key: "expired_at", label: "到期时间" },
    { key: "created_at", label: "注册时间" },
  ];
  const changeSort = (column: string, order: "asc" | "desc") => {
    setSort(column);
    setDirection(order);
    setPage(1);
  };
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setKeyword(search);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [search]);
  const query = useQuery<{
    items: OperationalUser[];
    total: number;
    page: number;
    per_page: number;
  }>(
    ADMIN +
      "/user/fetch?page=" +
      page +
      "&search=" +
      encodeURIComponent(keyword) +
      `&per_page=${perPage}&sort=${sort}&direction=${direction}&filters=${encodeURIComponent(JSON.stringify(filters))}`,
  );
  useEffect(() => setSelectedIds([]), [query.data]);
  const selectableUsers = (query.data?.items ?? []).filter(
    (user) => !user.is_admin && user.archived_at === null,
  );
  const copySubscription = async (user: AdminUser) => {
    setCopied(false);
    setError("");
    try {
      const value = await api.get<string>(
        ADMIN + "/user/subscriptionUrl?id=" + user.id,
      );
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      } catch {
        setManualCopy(value);
      }
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const toggle = async () => {
    if (!ban) return;
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/user/update", {
        id: ban.id,
        banned: !ban.banned,
      });
      query.reload();
      setBan(null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="用户管理"
        description="在这里可以管理用户，包括增加、删除、编辑、查询等操作。"
      />
      {error && !editing && !ban && !credentialAction && <Alert>{error}</Alert>}
      {copied && <Alert kind="success">复制成功</Alert>}
      <Panel className="admin-list-panel">
        <UserOperations
          selected={(query.data?.items ?? []).filter((user) =>
            selectedIds.includes(user.id),
          )}
          search={keyword}
          filters={filters}
          onSaved={query.reload}
          searchControl={
            <form
              className="admin-user-search"
              onSubmit={(event) => {
                event.preventDefault();
                setKeyword(search);
                setPage(1);
              }}
            >
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="搜索用户邮箱..."
                maxLength={100}
                aria-label="用户邮箱"
              />
            </form>
          }
          filterControl={
            <>
              <Button variant="secondary" onClick={() => setFiltersOpen(true)}>
                <Icon name="settings" size={16} />
                高级筛选
                {filters.length > 0 && (
                  <span className="admin-user-filter-count">
                    {filters.length}
                  </span>
                )}
              </Button>
              {(keyword || filters.length > 0) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSearch("");
                    setKeyword("");
                    setFilters([]);
                    setPage(1);
                  }}
                >
                  重置
                </Button>
              )}
            </>
          }
          columnOptions={
            <TableColumnOptions
              columns={columns}
              hidden={hidden}
              onChange={setHidden}
            />
          }
        />
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.items.length ? (
            <>
              <div className="table-scroll">
                <table
                  role="table"
                  className="data-table admin-responsive-table"
                >
                  <thead role="rowgroup">
                    <tr role="row">
                      <th role="columnheader" scope="col">
                        <input
                          type="checkbox"
                          aria-label="选择当前页全部可操作用户"
                          ref={(input) => {
                            if (input)
                              input.indeterminate =
                                selectableUsers.some((user) =>
                                  selectedIds.includes(user.id),
                                ) &&
                                !selectableUsers.every((user) =>
                                  selectedIds.includes(user.id),
                                );
                          }}
                          disabled={selectableUsers.length === 0}
                          checked={
                            selectableUsers.length > 0 &&
                            selectableUsers.every((user) =>
                              selectedIds.includes(user.id),
                            )
                          }
                          onChange={(event) =>
                            setSelectedIds(
                              event.target.checked
                                ? selectableUsers.map((user) => user.id)
                                : [],
                            )
                          }
                        />
                        <span className="admin-card-select-all">选择本页</span>
                      </th>
                      <th
                        role="columnheader"
                        scope="col"
                        aria-sort={
                          sort === "id"
                            ? direction === "asc"
                              ? "ascending"
                              : "descending"
                            : "none"
                        }
                      >
                        <SortHeading
                          label="ID"
                          column="id"
                          sort={sort}
                          direction={direction}
                          onChange={changeSort}
                        />
                      </th>
                      <th role="columnheader" scope="col">
                        邮箱
                      </th>
                      {columns.map((column) => (
                        <th
                          role="columnheader"
                          scope="col"
                          key={column.key}
                          hidden={hidden.includes(column.key)}
                          aria-sort={
                            sort === column.key
                              ? direction === "asc"
                                ? "ascending"
                                : "descending"
                              : "none"
                          }
                        >
                          {["plan_id", "group_id"].includes(column.key) ? (
                            column.label
                          ) : (
                            <SortHeading
                              label={column.label}
                              column={column.key}
                              sort={sort}
                              direction={direction}
                              onChange={changeSort}
                            />
                          )}
                        </th>
                      ))}
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {query.data.items.map((u) => (
                      <tr
                        role="row"
                        key={u.id}
                        data-selected={selectedIds.includes(u.id)}
                      >
                        <td
                          role="cell"
                          data-label="选择"
                          className="admin-card-select"
                        >
                          <input
                            type="checkbox"
                            aria-label={"选择 " + u.email}
                            disabled={!!u.is_admin || u.archived_at !== null}
                            checked={selectedIds.includes(u.id)}
                            onChange={(event) =>
                              setSelectedIds((ids) =>
                                event.target.checked
                                  ? [...ids, u.id]
                                  : ids.filter((id) => id !== u.id),
                              )
                            }
                          />
                        </td>
                        <td role="cell" data-label="ID">
                          <div className="admin-card-value">
                            <span className="admin-id">{u.id}</span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="邮箱"
                          className="admin-card-primary"
                        >
                          <div className="admin-card-value">
                            <div className="table-main">{u.email}</div>
                            {!!u.is_admin && <Badge>管理员</Badge>}
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="在线设备"
                          className="admin-card-grid"
                          hidden={hidden.includes("online_count")}
                        >
                          <div className="admin-card-value">
                            <span
                              className="admin-user-device-count"
                              title={
                                u.device_limit > 0
                                  ? `最多可同时在线 ${u.device_limit} 台设备`
                                  : "无设备数限制"
                              }
                              data-limit={
                                u.device_limit > 0 &&
                                u.online_count >= u.device_limit
                              }
                            >
                              {u.online_count} / {u.device_limit || "∞"}
                            </span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="状态"
                          hidden={hidden.includes("banned")}
                        >
                          <div className="admin-card-value">
                            <span
                              className="admin-user-state"
                              data-banned={!!u.banned}
                              data-archived={u.archived_at !== null}
                            >
                              {u.archived_at !== null
                                ? "已归档"
                                : u.banned
                                  ? "封禁"
                                  : "正常"}
                            </span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="订阅"
                          hidden={hidden.includes("plan_id")}
                        >
                          <div className="admin-card-value">
                            {u.plan_name ?? "—"}
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="权限组"
                          hidden={hidden.includes("group_id")}
                        >
                          <div className="admin-card-value">
                            <span className="admin-user-group">
                              {u.group_name ?? "—"}
                            </span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="已用流量"
                          hidden={hidden.includes("total_used")}
                        >
                          <div className="admin-card-value">
                            <div className="admin-user-usage">
                              <span>{adminBytes(u.u + u.d)}</span>
                              <small>
                                {(u.transfer_enable
                                  ? ((u.u + u.d) / u.transfer_enable) * 100
                                  : 0
                                ).toFixed(1)}
                                %
                              </small>
                            </div>
                            <div
                              className="admin-table-progress"
                              data-exhausted={
                                u.transfer_enable > 0 &&
                                u.u >= u.transfer_enable - u.d
                              }
                            >
                              <span
                                style={{
                                  width: `${u.transfer_enable ? Math.min(100, ((u.u + u.d) / u.transfer_enable) * 100) : 0}%`,
                                }}
                              />
                            </div>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="总流量"
                          className="admin-card-grid"
                          hidden={hidden.includes("transfer_enable")}
                        >
                          <div className="admin-card-value">
                            {adminBytes(u.transfer_enable)}
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="到期时间"
                          className="admin-card-grid"
                          hidden={hidden.includes("expired_at")}
                        >
                          <div className="admin-card-value">
                            <span
                              className="admin-user-expiry"
                              data-expired={
                                u.expired_at !== null &&
                                u.expired_at < Date.now() / 1000
                              }
                            >
                              {u.plan_id
                                ? u.expired_at === null
                                  ? "长期有效"
                                  : adminDate(u.expired_at)
                                : "—"}
                            </span>
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="注册时间"
                          hidden={hidden.includes("created_at")}
                        >
                          <div className="admin-card-value">
                            {adminDate(u.created_at, true)}
                          </div>
                        </td>
                        <td
                          role="cell"
                          data-label="操作"
                          className="admin-card-actions"
                        >
                          <RowActions label={`操作 ${u.email}`}>
                            <Button
                              variant="secondary"
                              disabled={!!u.is_admin || u.archived_at !== null}
                              onClick={() => {
                                setError("");
                                setEditing(u);
                              }}
                            >
                              编辑
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={u.archived_at !== null}
                              onClick={() => setService(u)}
                            >
                              分配套餐 / 权益
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={u.archived_at !== null}
                              onClick={() => void copySubscription(u)}
                            >
                              复制订阅URL
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={!!u.is_admin || u.archived_at !== null}
                              onClick={() => {
                                setError("");
                                setCopied(false);
                                setCredentialAction({
                                  user: u,
                                  requestId: crypto.randomUUID(),
                                });
                              }}
                            >
                              重置UUID及订阅URL
                            </Button>
                            <Button
                              variant="secondary"
                              onClick={() => setRecords(u)}
                            >
                              TA的流量记录
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={u.archived_at !== null}
                              onClick={() => setTraffic(u)}
                            >
                              重置流量
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={!!u.is_admin || u.archived_at !== null}
                              onClick={() => setPassword(u)}
                            >
                              重置密码
                            </Button>

                            <Button
                              variant="ghost"
                              disabled={
                                u.id === currentUserId ||
                                !!u.is_admin ||
                                u.archived_at !== null
                              }
                              onClick={() => {
                                setBan(u);
                                setError("");
                              }}
                            >
                              {u.banned ? "解封" : "封禁"}
                            </Button>
                          </RowActions>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <Empty />
          )}
          <DataTablePager
            page={page}
            pageSize={perPage}
            total={query.data?.total ?? 0}
            onPageChange={setPage}
            onPageSizeChange={(value) => {
              setPerPage(value);
              setPage(1);
            }}
            selected={selectedIds.length}
          />
        </QueryState>
      </Panel>
      {filtersOpen && (
        <UserFilters
          value={filters}
          onClose={() => setFiltersOpen(false)}
          onApply={(value) => {
            setFilters(value);
            setPage(1);
          }}
        />
      )}
      {service && (
        <UserService
          user={service}
          onClose={() => setService(null)}
          onSaved={query.reload}
        />
      )}
      {traffic && (
        <UserTraffic
          user={traffic}
          onClose={() => setTraffic(null)}
          onSaved={query.reload}
        />
      )}
      {editing && (
        <Modal
          title="用户管理"
          className="admin-user-account-editor"
          onClose={() => {
            if (!busy) {
              setEditing(null);
              setError("");
            }
          }}
        >
          <form
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              setError("");
              setBusy(true);
              try {
                await api.post(ADMIN + "/user/update", {
                  id: editing.id,
                  config_version: editing.config_version,
                  email: data.get("email"),
                  remarks: data.get("remarks"),
                });
                setEditing(null);
                query.reload();
              } catch (cause) {
                setError(messageOf(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            <Field label="邮箱">
              <Input
                type="email"
                name="email"
                required
                autoFocus
                defaultValue={editing.email}
                maxLength={254}
                disabled={busy}
              />
            </Field>
            <Field label="备注">
              <textarea
                name="remarks"
                placeholder="请在这里记录"
                defaultValue={editing.remarks}
                maxLength={2000}
                rows={3}
                disabled={busy}
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setEditing(null);
                  setError("");
                }}
              >
                取消
              </Button>
              <Button type="submit" loading={busy}>
                提交
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {records && (
        <UserRecords user={records} onClose={() => setRecords(null)} />
      )}
      {manualCopy && (
        <Modal title="复制订阅URL" onClose={() => setManualCopy("")}>
          <Field label="订阅URL">
            <Input
              readOnly
              autoFocus
              value={manualCopy}
              onFocus={(event) => event.target.select()}
            />
          </Field>
        </Modal>
      )}
      {credentialAction && (
        <Modal
          title="重置UUID及订阅URL"
          onClose={() => {
            if (!busy) {
              setCredentialAction(null);
              setError("");
            }
          }}
        >
          <form
            className="stack"
            onSubmit={async (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              setBusy(true);
              setError("");
              try {
                await api.post(ADMIN + "/user/resetSubscription", {
                  id: credentialAction.user.id,
                  config_version: credentialAction.user.config_version,
                  request_id: credentialAction.requestId,
                  note: String(data.get("note")).trim(),
                });
                setCredentialAction(null);
                query.reload();
              } catch (cause) {
                setError(messageOf(cause));
              } finally {
                setBusy(false);
              }
            }}
          >
            <p>{credentialAction.user.email}</p>
            <p>
              重置后，旧订阅地址和节点凭据会立即失效，用户需要重新导入订阅。
            </p>
            <Field label="操作原因（至少 5 字）">
              <Input
                name="note"
                minLength={5}
                maxLength={500}
                required
                disabled={busy}
              />
            </Field>
            {error && <Alert>{error}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setCredentialAction(null);
                  setError("");
                }}
              >
                取消
              </Button>
              <Button type="submit" loading={busy}>
                确认重置
              </Button>
            </div>
          </form>
        </Modal>
      )}
      {ban && (
        <Modal
          title={ban.banned ? "解除用户封禁" : "封禁用户"}
          onClose={() => {
            if (!busy) setBan(null);
          }}
        >
          <div className="stack">
            <p className="text-small">
              {ban.banned
                ? `允许 ${ban.email} 重新登录并使用有效订阅。`
                : `封禁 ${ban.email} 后，现有登录会话将被撤销，订阅将停止提供。`}
            </p>
            {error && <Alert>{error}</Alert>}
            <div className="modal-actions">
              <Button
                variant="secondary"
                onClick={() => setBan(null)}
                disabled={busy}
              >
                取消
              </Button>
              <Button
                variant={ban.banned ? "primary" : "danger"}
                loading={busy}
                onClick={() => {
                  void toggle();
                }}
              >
                确认{ban.banned ? "解封" : "封禁"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {password && (
        <UserPassword
          user={password}
          onClose={() => setPassword(null)}
          onSaved={query.reload}
        />
      )}
    </>
  );
}
