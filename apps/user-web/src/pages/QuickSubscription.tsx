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
  const [selected, setSelected] = useState<string[]>([]);
  const [qrError, setQrError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const types = [...new Set(nodes.data?.map((node) => node.protocol) ?? [])];
  const url = subscriptionQrUrl(info.data?.subscribe_url ?? "", selected);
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
      errorCorrectionLevel: "M",
      color: { dark: "#316c72", light: "#ffffff" },
    }).catch(() => {
      if (active) setQrError("二维码生成失败，请复制订阅地址。");
    });
    return () => {
      active = false;
    };
  }, [qr, url]);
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
              <strong>选择协议：</strong>
              <div className="user-qr-protocols">
                <button
                  type="button"
                  aria-pressed={!selected.length}
                  onClick={() => setSelected([])}
                >
                  自动
                </button>
                <button
                  type="button"
                  aria-pressed={
                    !!types.length && selected.length === types.length
                  }
                  onClick={() =>
                    setSelected(selected.length === types.length ? [] : types)
                  }
                >
                  全部
                </button>
                {types.map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={selected.includes(type)}
                    onClick={() =>
                      setSelected(
                        selected.includes(type)
                          ? selected.filter((item) => item !== type)
                          : [...selected, type],
                      )
                    }
                  >
                    {type === "shadowsocks"
                      ? "Shadowsocks"
                      : type === "hysteria2"
                        ? "Hy2"
                        : type === "vmess"
                          ? "Vmess"
                          : type === "vless"
                            ? "Vless"
                            : type === "anytls"
                              ? "Anytls"
                              : type === "trojan"
                                ? "Trojan"
                                : type.toUpperCase()}
                  </button>
                ))}
              </div>
              {nodes.error && <Alert>{nodes.error}</Alert>}
              {qrError && <Alert>{qrError}</Alert>}
              <canvas
                ref={canvas}
                aria-label="订阅二维码"
                role="img"
                hidden={!!qrError}
              />
              <p>使用支持扫码的客户端进行订阅</p>
              <CopyButton value={url} label="复制订阅地址" />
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
                  <CopyButton value={url} label="复制订阅地址" />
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
                <Button variant="ghost" onClick={() => go("/subscription")}>
                  高级订阅
                </Button>
              </div>
            </>
          ))}
      </QueryState>
    </dialog>
  );
}
