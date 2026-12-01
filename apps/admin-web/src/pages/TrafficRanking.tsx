import "./ResponsiveTable.css";
import { useState } from "react";
import { ADMIN } from "@xboard/api-client";
import type { TrafficStatistics } from "@xboard/contracts";
import {
  useQuery,
  PageHeader,
  Panel,
  Button,
  Input,
  Field,
  QueryState,
  Empty,
  Pager,
  TrafficChart,
  bytes,
} from "@xboard/ui";
const date = (value: number) => new Date(value).toISOString().slice(0, 10);
export function TrafficRanking() {
  const today = date(Date.now()),
    [start, setStart] = useState(date(Date.now() - 29 * 86400000)),
    [end, setEnd] = useState(today),
    [kind, setKind] = useState<"user" | "node">("user"),
    [page, setPage] = useState(1);
  const [filter, setFilter] = useState({ start, end, kind });
  const query = useQuery<TrafficStatistics>(
    ADMIN +
      "/stat/ranking?" +
      new URLSearchParams({ ...filter, page: String(page) }),
  );
  return (
    <>
      <PageHeader
        title="流量统计"
        description="按 UTC 日期筛选用户或节点的流量排名；折算流量用于额度计量，原始流量反映节点传输。"
      />
      <Panel>
        <form
          className="filter-bar"
          onSubmit={(event) => {
            event.preventDefault();
            setFilter({ start, end, kind });
            setPage(1);
          }}
        >
          <Field label="开始日期（UTC）">
            <Input
              type="date"
              required
              value={start}
              onChange={(event) => setStart(event.target.value)}
            />
          </Field>
          <Field label="结束日期（UTC）">
            <Input
              type="date"
              required
              value={end}
              onChange={(event) => setEnd(event.target.value)}
            />
          </Field>
          <Field label="排名对象">
            <select
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as "user" | "node")
              }
            >
              <option value="user">用户</option>
              <option value="node">节点</option>
            </select>
          </Field>
          <Button type="submit">查询排名</Button>
        </form>
      </Panel>
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        <Panel title="每日折算流量" className="section-gap">
          <TrafficChart data={query.data?.days ?? []} />
        </Panel>
        <Panel
          title={filter.kind === "user" ? "用户流量排名" : "节点流量排名"}
          className="section-gap"
        >
          {query.data?.rows.length ? (
            <div className="table-scroll">
              <table role="table" className="data-table admin-responsive-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      排名
                    </th>
                    <th role="columnheader" scope="col">
                      {filter.kind === "user" ? "用户" : "节点"}
                    </th>
                    <th role="columnheader" scope="col">
                      折算上传
                    </th>
                    <th role="columnheader" scope="col">
                      折算下载
                    </th>
                    <th role="columnheader" scope="col">
                      折算合计
                    </th>
                    <th role="columnheader" scope="col">
                      原始合计
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {query.data.rows.map((row, index) => (
                    <tr role="row" key={row.id}>
                      <td role="cell" data-label="排名">
                        {(page - 1) * 50 + index + 1}
                      </td>
                      <td
                        role="cell"
                        data-label={filter.kind === "user" ? "用户" : "节点"}
                        className="admin-card-primary"
                      >
                        {row.name}
                        <div className="table-secondary">#{row.id}</div>
                      </td>
                      <td role="cell" data-label="折算上传">
                        {bytes(row.u)}
                      </td>
                      <td role="cell" data-label="折算下载">
                        {bytes(row.d)}
                      </td>
                      <td role="cell" data-label="折算合计">
                        <strong>{bytes(row.total)}</strong>
                      </td>
                      <td role="cell" data-label="原始合计">
                        {bytes(row.raw_total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty title="所选日期没有流量记录" />
          )}
          <Pager
            page={page}
            count={query.data?.rows.length ?? 0}
            onChange={setPage}
          />
        </Panel>
      </QueryState>
    </>
  );
}
