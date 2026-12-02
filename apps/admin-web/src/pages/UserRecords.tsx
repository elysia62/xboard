import { useState } from "react";
import { ADMIN, type AdminUser, type UserTrafficLog } from "@xboard/api-client";
import { Modal, QueryState, useQuery, Button, dateUtc } from "@xboard/ui";
import { PagerIcon } from "./DataTablePager";
import { adminBytes } from "./format";
import "./UserDialogs.css";

export function UserRecords({
  user,
  onClose,
}: {
  user: AdminUser;
  onClose: () => void;
}) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const query = useQuery<{ items: UserTrafficLog[]; total: number }>(
    ADMIN +
      "/stat/getStatUser?" +
      new URLSearchParams({
        user_id: String(user.id),
        page: String(page),
        page_size: String(pageSize),
      }),
  );
  const pages = Math.ceil((query.data?.total ?? 0) / pageSize);
  return (
    <Modal
      title="流量使用记录"
      className="admin-user-records"
      onClose={onClose}
    >
      <QueryState
        loading={query.loading}
        error={query.error}
        retry={query.reload}
      >
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                {["时间", "上行流量", "下行流量", "倍率", "总计"].map(
                  (name) => (
                    <th scope="col" key={name}>
                      {name}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {query.data?.items.map((record) => (
                <tr key={record.record_at + ":" + record.server_rate}>
                  <td>{dateUtc(record.record_at).slice(0, 10)}</td>
                  <td>{adminBytes(record.raw_u)}</td>
                  <td>{adminBytes(record.raw_d)}</td>
                  <td>{record.server_rate}x</td>
                  <td>{adminBytes(record.u + record.d)}</td>
                </tr>
              ))}
              {!query.data?.items.length && (
                <tr>
                  <td colSpan={5}>暂无记录</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="user-records-footer">
          <label className="admin-page-size">
            每页显示
            <select
              aria-label="每页显示"
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value));
                setPage(1);
              }}
            >
              {[10, 20, 30, 40, 50].map((size) => (
                <option key={size}>{size}</option>
              ))}
            </select>
            条记录
          </label>
          <div className="admin-page-buttons">
            <Button
              aria-label="上一页"
              variant="secondary"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              <PagerIcon name="previous" />
            </Button>
            <span>
              第 {page} / {pages} 页
            </span>
            <Button
              aria-label="下一页"
              variant="secondary"
              disabled={page >= pages}
              onClick={() => setPage(page + 1)}
            >
              <PagerIcon name="next" />
            </Button>
          </div>
        </div>
      </QueryState>
    </Modal>
  );
}
