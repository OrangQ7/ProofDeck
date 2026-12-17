import { AlertTriangle } from "lucide-react";
import { ApiRequestError } from "../api";
import type { Locale } from "../i18n";

export function isUnavailableDemoCase(error: unknown): boolean {
  return error instanceof ApiRequestError && (error.status === 404 || error.status === 409);
}

export function LoadFailure({ error, locale, retry, onBack, onReopenDemo, updatedAt, partial }: {
  error: unknown;
  locale: Locale;
  retry: () => void;
  onBack: () => void;
  onReopenDemo?: () => void;
  updatedAt?: number | null;
  partial?: string[];
}) {
  const zh = locale === "zh";
  const kind = error instanceof ApiRequestError ? error.kind : "server";
  const reopen = isUnavailableDemoCase(error) ? onReopenDemo : undefined;
  const message = reopen
    ? (zh ? "这个演示案例已重置或不可用，重新打开即可继续。" : "This demo was reset or is unavailable. Open the current case to continue.")
    : partial?.length
    ? (zh ? "部分模块未加载" : "Some modules could not load")
    : ({
      timeout: zh ? "请求超时" : "The request timed out",
      offline: zh ? "暂时无法连接服务" : "The service is unreachable",
      missing: zh ? "项目或请求的模块不存在" : "The project or module was not found",
      server: zh ? "服务暂时无法完成请求" : "The service could not complete the request",
    })[kind];
  return (
    <div className="panel" role="alert" style={{ padding: 16, marginBottom: 12 }}>
      <strong><AlertTriangle size={14} aria-hidden="true" /> {message}</strong>
      {partial?.length ? <div>{partial.join(" · ")}</div> : null}
      {updatedAt ? <div>{zh ? "保留上次成功数据，更新时间" : "Showing last successful data, updated"} {new Date(updatedAt).toLocaleString(locale)}</div> : null}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button type="button" className="btn-primary" onClick={reopen ?? retry}>{reopen ? (zh ? "重新打开演示" : "Reopen demo") : (zh ? "重试" : "Retry")}</button>
        <button type="button" className="btn-secondary" onClick={onBack}>{zh ? "返回项目库" : "Back to library"}</button>
      </div>
    </div>
  );
}
