import { protocolSettings } from "@xboard/contracts";

/** Stored settings use the current contract; upgrades are not applied on read. */
export function readProtocolSettings(serialized: string) {
  return protocolSettings.parse(JSON.parse(serialized));
}
