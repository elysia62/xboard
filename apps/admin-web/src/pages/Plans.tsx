import { EditorDialog } from "./EditorDialog";
import { TagsField, parseNodeTags } from "./ServerCollectionFields";
import { GroupEditor } from "./GroupEditor";
import { DataTablePager } from "./DataTablePager";
import { SortHeading } from "./TableColumns";
import "./ResponsiveTable.css";
import "./PlanEditor.css";
import { TableAction } from "./TableAction";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ComponentProps,
} from "react";
import {
  api,
  ADMIN,
  type AdminPlan,
  type Group,
  type GroupDetail,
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
  Alert,
  Input,
  Field,
  bytes,
  messageOf,
  planResetPolicyNames,
  MarkdownContent,
} from "@xboard/ui";

const planDescriptionTemplate = `## 套餐详情

- 流量：{{transfer}} GB
- 速度限制：{{speed}} Mbps
- 同时在线设备：{{devices}} 台

## 服务说明

1. 流量{{reset_method}}重置
2. 支持多平台使用
3. 7×24小时技术支持`;

function PlanNumberField({
  label,
  unit,
  hint,
  ...input
}: ComponentProps<typeof Input> & {
  label: string;
  unit: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="plan-unit-input">
        <Input
          {...input}
          id={id}
          type="number"
          aria-describedby={hint ? id + "-help" : undefined}
        />
        <span>{unit}</span>
      </div>
      {hint && <small id={id + "-help"}>{hint}</small>}
    </div>
  );
}

function PlanEditor({
  plan,
  groups,
  reloadGroups,
  onClose,
  onSaved,
}: {
  plan: AdminPlan | null;
  groups: Group[];
  reloadGroups: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const groupSelect = useId();
  const addGroupButton = useRef<HTMLButtonElement>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupId, setGroupId] = useState(plan?.group_id ?? "");
  const [createdName, setCreatedName] = useState("");
  useEffect(() => {
    if (!createdName) return;
    const group = groups.find((item) => item.name === createdName);
    if (group) {
      setGroupId(group.id);
      setCreatedName("");
    }
  }, [createdName, groups]);
  const [content, setContent] = useState(plan?.content ?? "");
  const [tags, setTags] = useState<string[]>(plan?.tags ?? []);
  const [preview, setPreview] = useState(false);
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
        tags: parseNodeTags([...tags, String(form.get("tags") ?? "")]),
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
    <>
      <EditorDialog
        title={plan ? "编辑套餐" : "添加套餐"}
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
          <div className="form-grid">
            <Field label="套餐名称">
              <Input
                name="name"
                required
                maxLength={100}
                defaultValue={plan?.name ?? ""}
                placeholder="请输入套餐名称"
              />
            </Field>
            <TagsField
              label="标签"
              placeholder="输入标签后按回车确认"
              value={tags}
              onChange={setTags}
              disabled={busy}
            />
            <div className="field">
              <div className="plan-group-label">
                <label htmlFor={groupSelect}>服务器分组</label>
                <button
                  type="button"
                  ref={addGroupButton}
                  className="button button-ghost"
                  onClick={() => setCreatingGroup(true)}
                >
                  添加分组
                </button>
              </div>
              <select
                id={groupSelect}
                name="group_id"
                required
                value={groupId}
                onChange={(event) => setGroupId(Number(event.target.value))}
              >
                <option value="" disabled>
                  请选择服务器分组
                </option>
                {groups.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </select>
            </div>
            <PlanNumberField
              label="流量"
              unit="GB"
              name="traffic"
              placeholder="请输入流量限制"
              min="0.001"
              step="0.001"
              required
              defaultValue={plan ? plan.transfer_enable / 1024 ** 3 : 100}
            />
            <PlanNumberField
              label="速度限制"
              unit="Mbps"
              name="speed_limit"
              placeholder="请输入速度限制"
              min="0"
              max="100000"
              step="1"
              required
              defaultValue={plan?.speed_limit ?? 0}
            />
            <PlanNumberField
              label="设备限制"
              unit="台"
              name="device_limit"
              placeholder="请输入设备限制"
              min="0"
              max="10000"
              step="1"
              required
              defaultValue={plan?.device_limit ?? 0}
            />
            <PlanNumberField
              label="容量限制"
              unit="人"
              name="capacity_limit"
              placeholder="请输入容量限制"
              hint="留空表示不限。0 表示已满。"
              min="0"
              max="2147483647"
              step="1"
              defaultValue={plan?.capacity_limit ?? ""}
            />
            <Field label="流量重置方式">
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

            <div className="field span-2">
              <div className="plan-group-label">
                <label htmlFor={groupSelect + "-content"}>套餐说明</label>
                <div className="row-wrap">
                  <Button
                    variant="secondary"
                    title="使用默认模板"
                    onClick={() => setContent(planDescriptionTemplate)}
                  >
                    使用模板
                  </Button>
                  <Button
                    aria-expanded={preview}
                    variant="secondary"
                    onClick={() => setPreview(!preview)}
                  >
                    {preview ? "隐藏预览" : "显示预览"}
                  </Button>
                </div>
              </div>
              <div
                className={"plan-description" + (preview ? " has-preview" : "")}
              >
                <textarea
                  name="content"
                  id={groupSelect + "-content"}
                  maxLength={4000}
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  placeholder="请输入套餐说明"
                />
                {preview && (
                  <div className="plan-preview" aria-label="预览">
                    <MarkdownContent>{content}</MarkdownContent>
                  </div>
                )}
              </div>
              <small className="muted">支持 Markdown 格式</small>
            </div>
          </div>
          <div className="modal-actions">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" loading={busy}>
              提交
            </Button>
          </div>
        </form>
      </EditorDialog>
      {creatingGroup && (
        <GroupEditor
          reloadGroups={reloadGroups}
          onSaved={setCreatedName}
          onClose={() => {
            setCreatingGroup(false);
            requestAnimationFrame(() => addGroupButton.current?.focus());
          }}
        />
      )}
    </>
  );
}
export function PlansPage() {
  const [page, setPage] = useState(1),
    [search, setSearch] = useState(""),
    query = useQuery<AdminPlan[]>(
      ADMIN +
        "/plan/fetch?" +
        new URLSearchParams({ page: String(page), search }),
    ),
    groups = useQuery<Group[]>(ADMIN + "/server/group/fetch?all=1"),
    [drop, setDrop] = useState<AdminPlan | null>(null),
    [edit, setEdit] = useState<AdminPlan | null | undefined>(undefined);
  return (
    <>
      <PageHeader
        title="订阅套餐"
        description="在这里可以配置订阅计划，包括添加、删除、编辑等操作。"
      />
      <div className="admin-list-toolbar">
        <div className="row-wrap">
          <Button
            variant="secondary"
            onClick={() => setEdit(null)}
            disabled={!groups.data}
          >
            <Icon name="plus" size={16} />
            添加套餐
          </Button>
          <Input
            className="catalog-list-search"
            aria-label="搜索套餐"
            type="search"
            maxLength={100}
            placeholder="搜索套餐..."
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          {search && (
            <Button
              variant="ghost"
              onClick={() => {
                setSearch("");
                setPage(1);
              }}
            >
              重置
            </Button>
          )}
        </div>
      </div>
      <Panel className="admin-list-panel">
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
                      ID
                    </th>
                    <th role="columnheader" scope="col">
                      名称
                    </th>
                    <th role="columnheader" scope="col">
                      统计
                    </th>
                    <th role="columnheader" scope="col">
                      权限组
                    </th>
                    <th role="columnheader" scope="col">
                      流量 / 设备
                    </th>
                    <th role="columnheader" scope="col">
                      容量限制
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
                        data-label="ID"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">{p.id}</div>
                      </td>
                      <td
                        role="cell"
                        data-label="名称"
                        className="admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <strong className="table-main">{p.name}</strong>
                          <div className="table-secondary">
                            {planResetPolicyNames[p.reset_traffic_method]}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="统计"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          <span title="所有使用该套餐的用户（包括已过期）">
                            总用户数 {p.users_count}
                          </span>
                          <div
                            className="table-secondary"
                            title="当前仍在有效期内的活跃用户"
                          >
                            有效期内用户 {p.active_count}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="权限组"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          {groups.data?.find((g) => g.id === p.group_id)
                            ?.name ?? "#" + p.group_id}
                        </div>
                      </td>
                      <td role="cell" data-label="流量 / 设备">
                        <div className="admin-card-value">
                          {bytes(p.transfer_enable)}
                          <div className="table-secondary">
                            {p.device_limit
                              ? `${p.device_limit} 个在线 IP`
                              : "不限设备"}
                          </div>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="容量限制"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value">
                          <Badge tone={p.is_full ? "amber" : "green"}>
                            {p.capacity_limit === null
                              ? "不限名额"
                              : p.is_full
                                ? "名额已满"
                                : `剩余 ${p.remaining_capacity}`}
                          </Badge>
                          {p.capacity_limit !== null && (
                            <div className="table-secondary">
                              名额上限 {p.capacity_limit}
                            </div>
                          )}
                        </div>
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
            <Empty title="暂无数据" />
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
          reloadGroups={groups.reload}
          onClose={() => setEdit(undefined)}
          onSaved={query.reload}
        />
      )}
    </>
  );
}
const groupColumns = [
  { key: "id", label: "组ID" },
  { key: "name", label: "组名称" },
  { key: "users_count", label: "用户数量" },
  { key: "server_count", label: "节点数量" },
] as const;
const groupPageSizes = [10, 20, 30, 40, 50, 100, 500];

export function GroupsPage() {
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(10),
    [search, setSearch] = useState(""),
    [sort, setSort] = useState("id"),
    [direction, setDirection] = useState<"asc" | "desc">("desc"),
    [drop, setDrop] = useState<Group | null>(null),
    [edit, setEdit] = useState<Group | null | undefined>(undefined);
  const query = useQuery<{ items: GroupDetail[]; total: number }>(
    ADMIN +
      "/server/group/fetch?" +
      new URLSearchParams({
        details: "1",
        page: String(page),
        page_size: String(pageSize),
        search,
        sort,
        direction,
      }),
  );
  useEffect(() => {
    if (query.data) {
      const lastPage = Math.max(1, Math.ceil(query.data.total / pageSize));
      if (page > lastPage) setPage(lastPage);
    }
  }, [page, pageSize, query.data]);
  const filter = (text: string) => {
    setSearch(text);
    setPage(1);
  };
  return (
    <>
      <PageHeader
        title="权限组管理"
        description="管理所有权限组，包括添加、删除、编辑等操作。"
      />
      <div className="admin-list-toolbar">
        <Button
          variant="secondary"
          onClick={() => {
            setNotice("");
            setEdit(null);
          }}
        >
          <Icon name="plus" size={16} />
          添加权限组
        </Button>
        <Input
          aria-label="搜索权限组"
          placeholder="搜索权限组..."
          value={search}
          maxLength={100}
          onChange={(event) => filter(event.target.value)}
        />
        {search && (
          <Button variant="ghost" onClick={() => filter("")}>
            重置 <Icon name="close" size={16} />
          </Button>
        )}
      </div>
      {notice && <Alert kind="success">{notice}</Alert>}
      <Panel className="admin-list-panel">
        <QueryState
          loading={query.loading}
          error={query.error}
          retry={query.reload}
        >
          {query.data?.items.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    {groupColumns.map(({ key, label }) => (
                      <th
                        key={key}
                        role="columnheader"
                        scope="col"
                        aria-sort={
                          sort === key
                            ? direction === "asc"
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                      >
                        <SortHeading
                          label={label}
                          column={key}
                          sort={sort}
                          direction={direction}
                          onChange={(column, order) => {
                            setSort(column);
                            setDirection(order);
                            setPage(1);
                          }}
                        />
                      </th>
                    ))}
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
                  {query.data.items.map((g) => (
                    <tr role="row" key={g.id}>
                      <td role="cell" data-label="组ID">
                        <div className="admin-card-value">
                          <span className="admin-id">{g.id}</span>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="组名称"
                        className="table-main admin-card-primary"
                      >
                        <div className="admin-card-value">
                          <span className="group-name" title={g.name}>
                            {g.name}
                          </span>
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="用户数量"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value group-count">
                          <Icon name="users" size={16} />
                          {g.users_count}
                        </div>
                      </td>
                      <td
                        role="cell"
                        data-label="节点数量"
                        className="admin-card-grid"
                      >
                        <div className="admin-card-value group-count">
                          <Icon name="layers" size={16} />
                          {g.server_count}
                        </div>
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
                              setNotice("");
                              setEdit(g);
                            }}
                          />
                          <TableAction
                            icon="delete"
                            label="删除"
                            onClick={() => {
                              setNotice("");
                              setDrop(g);
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="group-empty">暂无数据</p>
          )}
          <DataTablePager
            page={page}
            pageSize={pageSize}
            pageSizes={groupPageSizes}
            total={query.data?.total ?? 0}
            selected={0}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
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
        <GroupEditor
          group={edit}
          onClose={() => setEdit(undefined)}
          reloadGroups={query.reload}
          onSaved={() => setNotice(edit ? "更新成功" : "创建成功")}
        />
      )}
    </>
  );
}
