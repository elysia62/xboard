import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import {
  USER,
  type SiteConfig,
  type SubscribeInfo,
  type SubscriptionNode,
} from "@xboard/api-client";
import {
  Alert,
  Button,
  CopyButton,
  Icon,
  QueryState,
  useQuery,
} from "@xboard/ui";
import { importClients } from "./import-clients";
import { clientImportUrl, subscriptionQrUrl } from "./subscription-links";

const qrProtocols = {
  anytls: "Anytls",
  vless: "Vless",
  hysteria2: "Hy2",
  shadowsocks: "Shadowsocks",
  vmess: "Vmess",
  trojan: "Trojan",
  tuic: "TUIC",
  naive: "Naive",
  socks: "SOCKS",
  http: "HTTP",
} satisfies Record<SubscriptionNode["protocol"], string>;

function platform(): string {
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("iphone") || ua.includes("ipad")) return "ios";
  if (ua.includes("macintosh")) return "mac";
  if (ua.includes("android")) return "android";
  return "unknown";
}

export function QuickSubscription({
  onClose,
  navigate,
}: {
  onClose: () => void;
  navigate: (path: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const backdropPress = useRef(false);
  const info = useQuery<SubscribeInfo>(USER + "/getSubscribe");
  const nodes = useQuery<SubscriptionNode[]>(USER + "/server/fetch");
  const site = useQuery<SiteConfig>("/api/v1/guest/comm/config");
  const [qr, setQr] = useState(false);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [qrError, setQrError] = useState("");
  const [failedLogo, setFailedLogo] = useState("");
  const logo =
    site.data?.logo && site.data.logo !== failedLogo ? site.data.logo : "";
  const canvas = useRef<HTMLCanvasElement>(null);
  const available = new Set(nodes.data?.map((node) => node.protocol));
  const types = (
    Object.keys(qrProtocols) as (keyof typeof qrProtocols)[]
  ).filter((type) => available.has(type));
  const all = !!selected?.includes("all");
  const url = subscriptionQrUrl(info.data?.subscribe_url ?? "", selected ?? []);
  const toggleType = (type: string) => {
    const current = all
      ? types
      : (selected ?? []).filter((item) => item !== "auto");
    const next = current.includes(type)
      ? current.filter((item) => item !== type)
      : [...current, type];
    setSelected(
      next.length === types.length ? ["all"] : next.length ? next : ["auto"],
    );
  };
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  useEffect(() => {
    if (!qr || !url || !canvas.current) return;
    let active = true;
    setQrError("");
    void QRCode.toCanvas(canvas.current, url, {
      width: 140,
      margin: 0,
      errorCorrectionLevel: logo ? "H" : "M",
      color: { dark: "#316c72", light: "#ffffff" },
    }).catch(() => {
      if (active) setQrError("二维码生成失败，请复制订阅地址。");
    });
    return () => {
      active = false;
    };
  }, [qr, url, logo]);
  const go = (path: string) => {
    onClose();
    navigate(path);
  };
  return (
    <dialog
      ref={dialog}
      className={`user-quick-subscription${qr ? " user-quick-qr" : ""}`}
      aria-label={qr ? "扫描二维码订阅" : "一键订阅"}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        backdropPress.current =
          event.target === event.currentTarget &&
          (event.clientX < rect.left ||
            event.clientX > rect.right ||
            event.clientY < rect.top ||
            event.clientY > rect.bottom);
      }}
      onClick={(event) => {
        if (!backdropPress.current || event.target !== event.currentTarget)
          return;
        backdropPress.current = false;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <QueryState loading={info.loading} error={info.error} retry={info.reload}>
        {info.data &&
          (qr ? (
            <div className="user-qr-content">
              <strong>选择协议:</strong>
              <div className="user-qr-protocols">
                {[
                  { type: "auto", label: "自动" },
                  { type: "all", label: "全部" },
                  ...types.map((type) => ({ type, label: qrProtocols[type] })),
                ].map(({ type, label }) => (
                  <label key={type}>
                    <input
                      type="checkbox"
                      checked={
                        type === "auto"
                          ? selected === null || selected.includes("auto")
                          : all || !!selected?.includes(type)
                      }
                      onChange={() => {
                        if (type === "auto") setSelected(["auto"]);
                        else if (type === "all")
                          setSelected([all ? "auto" : "all"]);
                        else toggleType(type);
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {nodes.error && <Alert>{nodes.error}</Alert>}
              {qrError && <Alert>{qrError}</Alert>}
              <div className="user-qr-image" hidden={!!qrError}>
                <canvas ref={canvas} aria-label="订阅二维码" role="img" />
                {logo && (
                  <img
                    key={logo}
                    src={logo}
                    alt=""
                    referrerPolicy="no-referrer"
                    onLoad={(event) => {
                      event.currentTarget.hidden = false;
                    }}
                    onError={() => setFailedLogo(logo)}
                    hidden
                  />
                )}
              </div>
              <p>使用支持扫码的客户端进行订阅</p>
              {qrError && (
                <CopyButton
                  value={url}
                  label="复制订阅地址"
                  successLabel="复制成功"
                  manualCopyLabel="订阅地址"
                />
              )}
            </div>
          ) : (
            <>
              <div className="user-client-options">
                {types.includes("hysteria2") && (
                  <div className="user-client-copy">
                    <Icon name="globe" size={30} />
                    <CopyButton
                      value={subscriptionQrUrl(info.data.subscribe_url, [
                        "hysteria2",
                      ])}
                      label="复制HY2订阅地址"
                      successLabel="复制成功"
                      manualCopyLabel="HY2订阅地址"
                    />
                  </div>
                )}
                <button
                  type="button"
                  className="user-client-option"
                  onClick={() => setQr(true)}
                >
                  <span className="user-client-icon">
                    <Icon name="grid" size={30} />
                  </span>
                  <span>扫描二维码订阅</span>
                </button>
                <div className="user-client-copy">
                  <Icon name="copy" size={30} />
                  <CopyButton
                    value={url}
                    label="复制订阅地址"
                    successLabel="复制成功"
                    manualCopyLabel="订阅地址"
                  />
                </div>
                {importClients
                  .filter((client) => client.platforms.includes(platform()))
                  .map((client) => {
                    const href = clientImportUrl(
                      url,
                      client.format,
                      site.data?.site_name ?? "Xboard",
                    );
                    return href ? (
                      <a
                        key={client.name}
                        className="user-client-option"
                        href={href}
                      >
                        <span className="user-client-icon">
                          <img src={client.icon} alt="" />
                        </span>
                        <span>导入到 {client.name}</span>
                      </a>
                    ) : null;
                  })}
              </div>
              <div className="user-client-footer">
                <Button onClick={() => go("/knowledge")}>
                  不会使用，查看使用教程
                </Button>
              </div>
            </>
          ))}
      </QueryState>
    </dialog>
  );
}
