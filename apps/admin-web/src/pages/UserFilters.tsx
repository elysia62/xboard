import { useState } from "react";
import { ADMIN, type AdminPlan } from "@xboard/api-client";
import { userFiltersInput, type UserFilter } from "@xboard/contracts";
import {
  Alert,
  Button,
  Icon,
  Input,
  Modal,
  useQuery,
  messageOf,
} from "@xboard/ui";

const fields = [
  {
    value: "email",
    label: "邮箱",
    type: "text",
    operators: ["contains", "eq"],
  },
  {
    value: "id",
    label: "用户 ID",
    type: "number",
    operators: ["eq", "gt", "lt"],
  },
  { value: "plan_id", label: "订阅套餐", type: "plan", operators: ["eq"] },
  {
    value: "transfer_enable",
    label: "总流量",
    type: "traffic",
    operators: ["gt", "lt", "eq"],
  },
  {
    value: "total_used",
    label: "已用流量",
    type: "traffic",
    operators: ["gt", "lt", "eq"],
  },
  {
    value: "online_count",
    label: "在线设备",
    type: "number",
    operators: ["eq", "gt", "lt"],
  },
  {
    value: "expired_at",
    label: "到期时间",
    type: "date",
    operators: ["lt", "gt", "eq"],
  },
  {
    value: "remarks",
    label: "备注",
    type: "text",
    operators: ["contains", "eq"],
  },
  { value: "uuid", label: "UUID", type: "text", operators: ["eq"] },
  { value: "token", label: "订阅 Token", type: "text", operators: ["eq"] },
  { value: "banned", label: "用户状态", type: "status", operators: ["eq"] },
  {
    value: "is_admin",
    label: "是否管理员",
    type: "boolean",
    operators: ["eq"],
  },
] as const;
const operatorLabels = { eq: "等于", gt: "大于", lt: "小于", contains: "包含" };
type Draft = { key: string; field: string; operator: string; value: string };
function localDate(seconds: number) {
  const date = new Date(seconds * 1000);
  return `${date.getFullYear().toString().padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
const toDraft = (filter: UserFilter): Draft => {
  const field = fields.find((item) => item.value === filter.field);
  return {
    key: crypto.randomUUID(),
    field: filter.field,
    operator: filter.operator,
    value:
      field?.type === "traffic"
        ? String(Number(filter.value) / 1024 ** 3)
        : field?.type === "date"
          ? localDate(Number(filter.value))
          : String(filter.value),
  };
};

export function UserFilters({
  value,
  onApply,
  onClose,
}: {
  value: UserFilter[];
  onApply: (filters: UserFilter[]) => void;
  onClose: () => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => value.map(toDraft));
  const [error, setError] = useState("");
  const plans = useQuery<AdminPlan[]>(ADMIN + "/plan/fetch?all=1");
  const update = (key: string, patch: Partial<Draft>) => {
    setError("");
    setDrafts((values) =>
      values.map((draft) =>
        draft.key === key ? { ...draft, ...patch } : draft,
      ),
    );
  };
  return (
    <Modal title="高级筛选" onClose={onClose}>
      <form
        className="admin-user-filters"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const filters = userFiltersInput.parse(
              drafts.map((draft) => {
                const field = fields.find((item) => item.value === draft.field);
                let result: number | string = draft.value;
                if (field?.type === "traffic")
                  result = Math.round(Number(draft.value) * 1024 ** 3);
                else if (field?.type === "date")
                  result = Math.floor(
                    new Date(draft.value + "T00:00:00").getTime() / 1000,
                  );
                else if (field?.type !== "text") result = Number(draft.value);
                return {
                  field: draft.field,
                  operator: draft.operator,
                  value: result,
                };
              }),
            );
            onApply(filters);
            onClose();
          } catch (cause) {
            setError(messageOf(cause));
          }
        }}
      >
        <p className="muted">添加一个或多个筛选条件来精确查找用户</p>
        <div className="admin-user-filter-heading">
          <h3>筛选条件</h3>
          <Button
            variant="secondary"
            disabled={drafts.length >= 10}
            onClick={() =>
              setDrafts((values) => [
                ...values,
                {
                  key: crypto.randomUUID(),
                  field: "",
                  operator: "",
                  value: "",
                },
              ])
            }
          >
            添加条件
          </Button>
        </div>
        <div className="admin-user-filter-fields">
          {drafts.map((draft, index) => {
            const field = fields.find((item) => item.value === draft.field);
            const prefix = `条件 ${index + 1}`;
            const control = `${prefix}的值`;
            return (
              <fieldset
                key={draft.key}
                className="admin-user-filter-condition"
                aria-label={prefix}
              >
                <div className="admin-user-filter-heading">
                  <strong>{prefix}</strong>
                  <Button
                    variant="ghost"
                    aria-label={`删除${prefix}`}
                    onClick={() =>
                      setDrafts((values) =>
                        values.filter((item) => item.key !== draft.key),
                      )
                    }
                  >
                    <Icon name="close" size={16} />
                  </Button>
                </div>
                <select
                  aria-label={`${prefix}的字段`}
                  value={draft.field}
                  required
                  onChange={(event) => {
                    const next = fields.find(
                      (item) => item.value === event.target.value,
                    );
                    update(draft.key, {
                      field: event.target.value,
                      operator: next?.operators[0] ?? "",
                      value: next?.type === "boolean" ? "0" : "",
                    });
                  }}
                >
                  <option value="" disabled>
                    选择字段
                  </option>
                  {fields.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
                {field && (
                  <>
                    <select
                      aria-label={`${prefix}的运算符`}
                      value={draft.operator}
                      required
                      onChange={(event) =>
                        update(draft.key, { operator: event.target.value })
                      }
                    >
                      {field.operators.map((operator) => (
                        <option value={operator} key={operator}>
                          {operatorLabels[operator]}
                        </option>
                      ))}
                    </select>
                    {field.type === "plan" ? (
                      <>
                        <select
                          aria-label={control}
                          required
                          value={draft.value}
                          disabled={plans.loading}
                          onChange={(event) =>
                            update(draft.key, { value: event.target.value })
                          }
                        >
                          <option value="" disabled>
                            {plans.loading ? "正在加载套餐..." : "选择套餐"}
                          </option>
                          {plans.data?.map((plan) => (
                            <option key={plan.id} value={plan.id}>
                              {plan.name}
                            </option>
                          ))}
                        </select>
                        {plans.error && (
                          <Alert>
                            {plans.error}
                            <Button variant="ghost" onClick={plans.reload}>
                              重试
                            </Button>
                          </Alert>
                        )}
                      </>
                    ) : field.type === "status" ? (
                      <select
                        aria-label={control}
                        required
                        value={draft.value}
                        onChange={(event) =>
                          update(draft.key, { value: event.target.value })
                        }
                      >
                        <option value="" disabled>
                          选择状态
                        </option>
                        <option value="0">正常</option>
                        <option value="1">封禁</option>
                      </select>
                    ) : field.type === "boolean" ? (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          className="admin-status-switch"
                          role="switch"
                          aria-label={control}
                          checked={draft.value === "1"}
                          onChange={(event) =>
                            update(draft.key, {
                              value: event.target.checked ? "1" : "0",
                            })
                          }
                        />
                        {draft.value === "1" ? "是" : "否"}
                      </label>
                    ) : (
                      <div className="admin-user-filter-value">
                        <Input
                          aria-label={control}
                          type={
                            field.type === "text"
                              ? "text"
                              : field.type === "date"
                                ? "date"
                                : "number"
                          }
                          value={draft.value}
                          required
                          maxLength={
                            field.value === "token"
                              ? 256
                              : field.value === "uuid"
                                ? 128
                                : 254
                          }
                          {...(field.type === "number" ||
                          field.type === "traffic"
                            ? {
                                min: field.value === "id" ? 1 : 0,
                                max:
                                  field.type === "traffic"
                                    ? Number.MAX_SAFE_INTEGER / 1024 ** 3
                                    : Number.MAX_SAFE_INTEGER,
                                step: field.type === "traffic" ? "any" : "1",
                              }
                            : {})}
                          onChange={(event) =>
                            update(draft.key, { value: event.target.value })
                          }
                          placeholder={
                            field.type === "traffic"
                              ? "输入数值（GB）"
                              : "输入值"
                          }
                        />
                        {field.type === "traffic" && <span>GB</span>}
                      </div>
                    )}
                  </>
                )}
              </fieldset>
            );
          })}
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="modal-actions">
          <Button
            variant="secondary"
            onClick={() => {
              onApply([]);
              onClose();
            }}
          >
            重置
          </Button>
          <Button
            type="submit"
            disabled={
              plans.loading && drafts.some((draft) => draft.field === "plan_id")
            }
          >
            应用筛选
          </Button>
        </div>
      </form>
    </Modal>
  );
}
