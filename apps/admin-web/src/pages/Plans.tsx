import "./ResponsiveTable.css";
import { TableAction } from "./TableAction";
import { useState, type FormEvent } from "react";
import {
  api,
  ADMIN,
  type AdminPlan,
  type Group,
  type PlanResetPolicy,
} from "@xboard/api-client";
import { planInput } from "@xboard/contracts";
import { ProtectedDelete } from "./ProtectedDelete";
import {
  useQuery,
  Pager,
  PageHeader,
  Panel,
  Button,
  Icon,
  Badge,
  QueryState,
  Empty,
  Modal,
  Alert,
  Input,
  Field,
  bytes,
  messageOf,
  planResetPolicyNames,
  resetPolicyDescriptions,
} from "@xboard/ui";

function PlanEditor({
  plan,
  groups,
  onClose,
  onSaved,
}: {
  plan: AdminPlan | null;
  groups: Group[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [resetPolicy, setResetPolicy] = useState<PlanResetPolicy>(
      plan?.reset_traffic_method ?? "inherit",
    );
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      const value = planInput.parse({
        ...(plan ? { id: plan.id } : {}),
        name: String(form.get("name")),
        content: String(form.get("content")),
        group_id: Number(form.get("group_id")),
        transfer_enable: Math.round(Number(form.get("traffic")) * 1024 ** 3),
        speed_limit: Number(form.get("speed_limit")),
        device_limit: Number(form.get("device_limit")),
        reset_traffic_method: String(form.get("reset")),
        renew: form.get("renew") === "on",
        sort: Number(form.get("sort")),
        capacity_limit:
          String(form.get("capacity_limit") ?? "").trim() === ""
            ? null
            : Number(form.get("capacity_limit")),
      });
      await api.post(ADMIN + "/plan/save", value);
      onSaved();
      onClose();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={plan ? "编辑套餐" : "创建套餐"}
      wide
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form
        className="stack"
        onSubmit={(e) => {
          void submit(e);
        }}
      >
        {error && <Alert>{error}</Alert>}
        {plan && (
          <Alert kind="info">
            当前有效权益 {plan.active_count}，剩余{" "}
            {plan.remaining_capacity === null
              ? "不限"
              : plan.remaining_capacity}
            。降低上限不会撤销已有权益；有效用户续费不会重复占位。
          </Alert>
        )}
        <div className="form-grid">
          <Field label="套餐名称">
            <Input
              name="name"
              required
              maxLength={100}
              defaultValue={plan?.name ?? ""}
              placeholder="例如：标准套餐"
            />
          </Field>
          <Field label="权限分组">
            <select
              name="group_id"
              required
              defaultValue={plan?.group_id ?? groups[0]?.id}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="套餐流量（GiB）">
            <Input
              name="traffic"
              type="number"
              min="0.001"
              step="0.001"
              required
              defaultValue={plan ? plan.transfer_enable / 1024 ** 3 : 100}
            />
          </Field>
          <Field label="速率上限（Mbps）" hint="0 表示不限速率。">
            <Input
              name="speed_limit"
              type="number"
              min="0"
              max="100000"
              step="1"
              required
              defaultValue={plan?.speed_limit ?? 0}
            />
          </Field>
          <Field
            label="在线设备额度"
            hint="0 表示不限，按节点支持的在线 IP 策略执行。"
          >
            <Input
              name="device_limit"
              type="number"
              min="0"
              max="10000"
              step="1"
              required
              defaultValue={plan?.device_limit ?? 0}
            />
          </Field>
          <Field label="流量重置" hint={resetPolicyDescriptions[resetPolicy]}>
            <select
              name="reset"
              value={resetPolicy}
              onChange={(event) =>
                setResetPolicy(event.target.value as PlanResetPolicy)
              }
            >
              {Object.entries(planResetPolicyNames).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="套餐名额上限"
            hint="留空表示不限；0 表示不再分配新的有效权益。现有有效用户续费不重复占位，过期用户续费需重新占用名额。"
          >
            <Input
              name="capacity_limit"
              type="number"
              min="0"
              max="2147483647"
              step="1"
              defaultValue={plan?.capacity_limit ?? ""}
              placeholder="不限名额"
              disabled={busy}
            />
          </Field>
          <Field label="排序权重">
            <Input
              name="sort"
              type="number"
              min="0"
              step="1"
              required
              defaultValue={plan?.sort ?? 0}
            />
          </Field>

          <label className="checkbox">
            <input
              type="checkbox"
              name="renew"
              defaultChecked={plan ? !!plan.renew : true}
            />
            允许使用续费码延长权益
          </label>

          <div className="span-2">
            <Field label="套餐说明">
              <textarea
                name="content"
                maxLength={4000}
                defaultValue={plan?.content ?? ""}
                placeholder="向用户说明套餐内容与适用场景。"
              />
            </Field>
          </div>
        </div>
        <p className="tiny muted">
          自动重置统一采用 UTC
          日历；不限时套餐不自动重置。同策略续费保留原重置日，策略变更在新权益生效时应用。
        </p>
        <div className="modal-actions">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" loading={busy}>
            保存套餐
          </Button>
        </div>
      </form>
    </Modal>
  );
}
export function PlansPage() {
  const [page, setPage] = useState(1),
    query = useQuery<AdminPlan[]>(ADMIN + "/plan/fetch?page=" + page),
    groups = useQuery<Group[]>(ADMIN + "/server/group/fetch?all=1"),
    [drop, setDrop] = useState<AdminPlan | null>(null),
    [edit, setEdit] = useState<AdminPlan | null | undefined>(undefined);
  return (
    <>
      <PageHeader
        title="套餐管理"
        description="建立套餐权益模板，配置流量、权限分组、速率、设备和分配名额。"
        action={
          <div className="row-wrap">
            <Button variant="secondary" onClick={query.reload}>
              刷新库存
            </Button>
            <Button
              onClick={() => setEdit(null)}
              disabled={!groups.data?.length}
            >
              <Icon name="plus" size={16} />
              创建套餐
            </Button>
          </div>
        }
      />
      {!groups.loading && !groups.data?.length && (
        <Alert kind="info">请先在「权限分组」创建一个分组，再创建套餐。</Alert>
      )}
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error || groups.error}
          retry={() => {
            query.reload();
            groups.reload();
          }}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      套餐
                    </th>
                    <th role="columnheader" scope="col">
                      权限组
                    </th>
                    <th role="columnheader" scope="col">
                      流量 / 设备
                    </th>
                    <th role="columnheader" scope="col">
                      名额
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="admin-actions-column"
                    >
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.map((p) => (
                    <tr role="row" key={p.id}>
                      <td
                        role="cell"
                        data-label="套餐"
                        className="admin-card-primary"
                      >
                        <strong className="table-main">{p.name}</strong>
                        <div className="table-secondary">
                          #{p.id} ·{" "}
                          {planResetPolicyNames[p.reset_traffic_method]}
                        </div>
                      </td>
                      <td role="cell" data-label="权限组">
                        {groups.data?.find((g) => g.id === p.group_id)?.name ??
                          "#" + p.group_id}
                      </td>
                      <td role="cell" data-label="流量 / 设备">
                        {bytes(p.transfer_enable)}
                        <div className="table-secondary">
                          {p.device_limit
                            ? `${p.device_limit} 个在线 IP`
                            : "不限设备"}
                        </div>
                      </td>
                      <td role="cell" data-label="名额">
                        <Badge tone={p.is_full ? "amber" : "green"}>
                          {p.capacity_limit === null
                            ? "不限名额"
                            : p.is_full
                              ? "名额已满"
                              : `剩余 ${p.remaining_capacity}`}
                        </Badge>
                        <div className="table-secondary">
                          有效 {p.active_count}
                        </div>
                        {p.capacity_limit !== null && (
                          <div className="table-secondary">
                            名额上限 {p.capacity_limit}
                          </div>
                        )}
                      </td>

                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <div className="admin-table-actions">
                          <TableAction
                            icon="edit"
                            label="编辑"
                            onClick={() => setEdit(p)}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            onClick={() => setDrop(p)}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="还没有套餐"
              description="创建套餐模板后，在用户管理中分配权益。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {drop && (
        <ProtectedDelete
          item={drop}
          kind="plan"
          close={() => setDrop(null)}
          saved={query.reload}
        />
      )}
      {edit !== undefined && (
        <PlanEditor
          plan={edit}
          groups={groups.data ?? []}
          onClose={() => setEdit(undefined)}
          onSaved={query.reload}
        />
      )}
    </>
  );
}
export function GroupsPage() {
  const [page, setPage] = useState(1),
    query = useQuery<Group[]>(ADMIN + "/server/group/fetch?page=" + page),
    [drop, setDrop] = useState<Group | null>(null),
    [edit, setEdit] = useState<Group | null | undefined>(undefined),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const save = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api.post(ADMIN + "/server/group/save", {
        ...(edit ? { id: edit.id } : {}),
        name: String(form.get("name")),
      });
      setEdit(undefined);
      query.reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        title="权限分组"
        description="套餐决定用户所属的权限组，节点可以属于多个权限组。"
        action={
          <Button
            onClick={() => {
              setEdit(null);
              setError("");
            }}
          >
            <Icon name="plus" size={16} />
            创建分组
          </Button>
        }
      />
      <Panel>
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      编号
                    </th>
                    <th role="columnheader" scope="col">
                      分组名称
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="admin-actions-column"
                    >
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.map((g) => (
                    <tr role="row" key={g.id}>
                      <td role="cell" data-label="编号">
                        #{g.id}
                      </td>
                      <td
                        role="cell"
                        data-label="分组名称"
                        className="table-main admin-card-primary"
                      >
                        {g.name}
                      </td>
                      <td
                        role="cell"
                        data-label="操作"
                        className="admin-card-actions"
                      >
                        <div className="admin-table-actions">
                          <TableAction
                            icon="edit"
                            label="编辑"
                            onClick={() => {
                              setEdit(g);
                              setError("");
                            }}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            onClick={() => setDrop(g)}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty
              title="还没有权限分组"
              description="例如：标准线路、高级线路。先创建分组，再关联套餐和节点。"
            />
          )}
          <Pager
            page={page}
            count={query.data?.length ?? 0}
            onChange={setPage}
          />
        </QueryState>
      </Panel>
      {drop && (
        <ProtectedDelete
          item={drop}
          kind="group"
          close={() => setDrop(null)}
          saved={query.reload}
        />
      )}
      {edit !== undefined && (
        <Modal
          title={edit ? "编辑权限分组" : "创建权限分组"}
          onClose={() => {
            if (!busy) setEdit(undefined);
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              void save(e);
            }}
          >
            {error && <Alert>{error}</Alert>}
            <Field label="分组名称">
              <Input
                name="name"
                defaultValue={edit?.name ?? ""}
                maxLength={100}
                required
                placeholder="例如：标准线路"
              />
            </Field>
            <Button type="submit" loading={busy}>
              保存分组
            </Button>
          </form>
        </Modal>
      )}
    </>
  );
}
