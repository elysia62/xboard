// Icons and platform choices from pinned Xboard d826a3b theme/Xboard/assets/umi.js.
import type { SubscriptionInput } from "@xboard/contracts";
import clash from "./client-icons/clash.png";
import clash_meta from "./client-icons/clash-meta.png";
import sing_box from "./client-icons/sing-box.png";
import shadowrocket from "./client-icons/shadowrocket.png";
import quantumult_x from "./client-icons/quantumult-x.png";
import surge from "./client-icons/surge.png";
import stash from "./client-icons/stash.png";
import surfboard from "./client-icons/surfboard.png";
export const importClients: {
  name: string;
  format: SubscriptionInput["format"];
  icon: string;
  platforms: string[];
}[] = [
  { name: "Clash", format: "clash", icon: clash, platforms: ["windows"] },
  {
    name: "Clash Meta",
    format: "clashmeta",
    icon: clash_meta,
    platforms: ["mac", "android"],
  },
  {
    name: "SingBox",
    format: "sing_box",
    icon: sing_box,
    platforms: ["android", "mac", "ios"],
  },
  {
    name: "Shadowrocket",
    format: "shadowrocket",
    icon: shadowrocket,
    platforms: ["mac", "ios"],
  },
  {
    name: "QuantumultX",
    format: "quantumult_x",
    icon: quantumult_x,
    platforms: ["mac", "ios"],
  },
  { name: "Surge", format: "surge", icon: surge, platforms: ["mac", "ios"] },
  { name: "Stash", format: "stash", icon: stash, platforms: ["mac", "ios"] },
  {
    name: "Surfboard",
    format: "surfboard",
    icon: surfboard,
    platforms: ["android"],
  },
];
