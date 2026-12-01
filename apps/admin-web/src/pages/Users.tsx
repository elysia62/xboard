import "./ResponsiveTable.css";
import { RowActions } from "./RowActions";
import { useEffect, useState } from "react";
import { UserOperations, type OperationalUser } from "./UserOperations";
import { UserTraffic } from "./UserTraffic";
import { UserService } from "./UserService";
import { api, ADMIN, type AdminUser } from "@xboard/api-client";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Icon,
  Badge,
  QueryState,
  Empty,
  Pager,
  Modal,
  Alert,
  Input,
  bytes,
  date,
  messageOf,
} from "@xboard/ui";

export function UsersPage({ currentUserId }: { currentUserId: number }) {
  const [search, setSearch] = useState(""),
    [keyword, setKeyword] = useState(""),
    [page, setPage] = useState(1),
    [ban, setBan] = useState<AdminUser | null>(null),
    [traffic, setTraffic] = useState<AdminUser | null>(null),
    [service, setService] = useState<AdminUser | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const query = useQuery<OperationalUser[]>(
    ADMIN +
      "/user/fetch?page=" +
      page +
      "&search=" +
      encodeURIComponent(keyword),
  );
  useEffect(() => setSelectedIds([]), [query.data]);
  const selectableUsers = (query.data ?? []).filter(
    (user) => !user.is_admin && user.archived_at === null,
  );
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
        description="为用户分配套餐、调整有效期和使用额度，变更均记录原因与历史。"
      />
      <Panel>
        <form
          className="filter-bar"
          onSubmit={(e) => {
            e.preventDefault();
            setKeyword(search);
            setPage(1);
          }}
        >
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="按邮箱搜索用户"
            maxLength={100}
            aria-label="用户邮箱"
          />
          <Button type="submit" variant="secondary">
            <Icon name="search" size={15} />
            搜索
          </Button>
          <Button variant="ghost" type="button" onClick={query.reload}>
            <Icon name="refresh" size={15} />
            刷新
          </Button>
        </form>
        <UserOperations
          selected={(query.data ?? []).filter((user) =>
            selectedIds.includes(user.id),
          )}
          search={keyword}
          onSaved={query.reload}
        />
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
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
                      <th role="columnheader" scope="col">
                        用户
                      </th>
                      <th role="columnheader" scope="col">
                        套餐 / 有效期
                      </th>
                      <th role="columnheader" scope="col">
                        用量
                      </th>
                      <th role="columnheader" scope="col">
                        状态
                      </th>
                      <th role="columnheader" scope="col">
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {query.data.map((u) => (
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
                        <td
                          role="cell"
                          data-label="用户"
                          className="admin-card-primary"
                        >
                          <div className="table-main">{u.email}</div>
                          <div className="table-secondary">
                            #{u.id} {u.is_admin ? "· 管理员" : ""}
                          </div>
                        </td>
                        <td role="cell" data-label="套餐 / 有效期">
                          <div>
                            {u.plan_id ? `套餐 #${u.plan_id}` : "未订阅"}
                          </div>
                          <div className="table-secondary">
                            {u.plan_id ? date(u.expired_at) : "—"}
                          </div>
                        </td>
                        <td role="cell" data-label="用量">
                          {bytes(u.u + u.d)}
                          <div className="table-secondary">
                            总量 {bytes(u.transfer_enable)}
                          </div>
                        </td>
                        <td role="cell" data-label="状态">
                          <Badge tone={u.banned ? "red" : "green"}>
                            {u.archived_at !== null
                              ? "已归档"
                              : u.banned
                                ? "已封禁"
                                : "正常"}
                          </Badge>
                        </td>
                        <td
                          role="cell"
                          data-label="操作"
                          className="admin-card-actions"
                        >
                          <RowActions label={`操作 ${u.email}`}>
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
                              onClick={() => setTraffic(u)}
                            >
                              流量管理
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
            <Empty
              title={keyword ? "没有匹配的用户" : "暂无用户"}
              description={
                keyword ? "试试其他邮箱关键词。" : "新用户注册后会显示在这里。"
              }
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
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
    </>
  );
}
