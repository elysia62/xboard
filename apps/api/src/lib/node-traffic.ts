import type { ServerRow } from "@xboard/database";
import { prepare_traffic_report } from "@xboard/wasm/worker";
import { ApiError } from "../lib";

interface PreparedTraffic {
  rows_json: string;
  identity_json: string;
  has_nonzero: boolean;
  rate_bps: number;
}

/** One WASM call validates the whole report before the ingestion transaction. */
export function prepareTraffic(
  traffic: unknown,
  node: Pick<ServerRow, "rate_bps" | "rate_time_enable" | "rate_time_ranges">,
  timestamp: number,
): PreparedTraffic {
  try {
    return JSON.parse(
      prepare_traffic_report(
        JSON.stringify({
          traffic,
          rate_bps: node.rate_bps,
          rate_time_enable: node.rate_time_enable === 1,
          rate_time_ranges: JSON.parse(node.rate_time_ranges) as unknown,
          timestamp,
        }),
      ),
    ) as PreparedTraffic;
  } catch {
    throw new ApiError(
      422,
      "流量报告或计费参数无效，或计费结果超出整数范围",
      "invalid_traffic_report",
    );
  }
}
