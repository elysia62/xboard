import "./UserPages.css";
import { TableHelp } from "./TableHelp";
import { USER, type UserTrafficLog } from "@xboard/api-client";
import { useQuery, Panel, QueryState } from "@xboard/ui";

export function Traffic() {
  const daily = useQuery<UserTrafficLog[]>(USER + "/stat/getTrafficLog");
  return (
    <div className="user-page user-traffic">
      <Panel className="user-traffic-panel">
        <p className="user-traffic-notice">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="currentColor"
              d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"
            />
          </svg>
          流量明细仅保留近一个月数据以供查询。
        </p>
        <QueryState
          loading={daily.loading}
          error={daily.error}
          retry={daily.reload}
        >
          <div className="table-scroll user-traffic-table">
            <table>
              <thead>
                <tr>
                  <th title="按 UTC 日期统计">记录时间</th>
                  <th>实际上行</th>
                  <th>实际下行</th>
                  <th>扣费倍率</th>
                  <th>
                    总计{" "}
                    <TableHelp text="公式：(实际上行 + 实际下行) x 扣费倍率 = 扣除流量" />
                  </th>
                </tr>
              </thead>
              <tbody>
                {(daily.data ?? []).map((day) => (
                  <tr key={day.record_at + ":" + day.server_rate}>
                    <td>
                      {new Date(day.record_at * 1000)
                        .toISOString()
                        .slice(0, 10)}
                    </td>
                    <td>{trafficBytes(day.raw_u)}</td>
                    <td>{trafficBytes(day.raw_d)}</td>
                    <td>
                      <span className="user-traffic-rate">
                        {day.server_rate} x
                      </span>
                    </td>
                    <td>{trafficBytes(day.u + day.d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!daily.data?.length && (
              <div className="user-no-traffic">
                <svg
                  width="40"
                  height="40"
                  viewBox="0 0 28 28"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M26 7.5C26 11.0899 23.0899 14 19.5 14C15.9101 14 13 11.0899 13 7.5C13 3.91015 15.9101 1 19.5 1C23.0899 1 26 3.91015 26 7.5ZM16.8536 4.14645C16.6583 3.95118 16.3417 3.95118 16.1464 4.14645C15.9512 4.34171 15.9512 4.65829 16.1464 4.85355L18.7929 7.5L16.1464 10.1464C15.9512 10.3417 15.9512 10.6583 16.1464 10.8536C16.3417 11.0488 16.6583 11.0488 16.8536 10.8536L19.5 8.20711L22.1464 10.8536C22.3417 11.0488 22.6583 11.0488 22.8536 10.8536C23.0488 10.6583 23.0488 10.3417 22.8536 10.1464L20.2071 7.5L22.8536 4.85355C23.0488 4.65829 23.0488 4.34171 22.8536 4.14645C22.6583 3.95118 22.3417 3.95118 22.1464 4.14645L19.5 6.79289L16.8536 4.14645Z" />
                  <path d="M25 22.75V12.5991C24.5572 13.0765 24.053 13.4961 23.5 13.8454V16H17.5L17.3982 16.0068C17.0322 16.0565 16.75 16.3703 16.75 16.75C16.75 18.2688 15.5188 19.5 14 19.5C12.4812 19.5 11.25 18.2688 11.25 16.75L11.2432 16.6482C11.1935 16.2822 10.8797 16 10.5 16H4.5V7.25C4.5 6.2835 5.2835 5.5 6.25 5.5H12.2696C12.4146 4.97463 12.6153 4.47237 12.865 4H6.25C4.45507 4 3 5.45507 3 7.25V22.75C3 24.5449 4.45507 26 6.25 26H21.75C23.5449 26 25 24.5449 25 22.75ZM4.5 22.75V17.5H9.81597L9.85751 17.7041C10.2905 19.5919 11.9808 21 14 21L14.215 20.9947C16.2095 20.8953 17.842 19.4209 18.184 17.5H23.5V22.75C23.5 23.7165 22.7165 24.5 21.75 24.5H6.25C5.2835 24.5 4.5 23.7165 4.5 22.75Z" />
                </svg>
                无数据
              </div>
            )}
          </div>
        </QueryState>
      </Panel>
    </div>
  );
}

function trafficBytes(value: number): string {
  const units = ["KB", "MB", "GB", "TB"];
  let amount = value / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return amount.toFixed(2) + " " + units[unit];
}
