"use strict";
const CHANNELS = ["telegram", "feishu", "discord"];
const KIND_ICON = { open: "🟢", close: "📊", lock: "🛑", fault: "🚨", test: "🔔" };

function safeHttps(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { throw Error("告警 Webhook URL 格式无效"); }
  if (u.protocol !== "https:") throw Error("告警 Webhook 仅支持 HTTPS");
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local"))
    throw Error("告警 Webhook 不允许指向本机地址");
  return u;
}

function validateConfig(o) {
  const channel = o?.channel;
  if (!CHANNELS.includes(channel)) throw Error("请选择有效的告警通道（Telegram / 飞书 / Discord）");
  if (channel === "telegram") {
    const token = String(o.token || "").trim();
    const chatId = String(o.chatId || "").trim();
    if (!/^\d{6,15}:[A-Za-z0-9_-]{25,80}$/.test(token)) throw Error("Telegram Bot Token 格式无效");
    if (!/^-?\d{5,20}$/.test(chatId)) throw Error("Telegram Chat ID 格式无效");
    return { channel, token, chatId };
  }
  const url = String(o.url || "").trim();
  const parsed = safeHttps(url);
  if (channel === "feishu" && !/feishu\.cn|larksuite\.com/.test(parsed.hostname))
    throw Error("请填写飞书 / Lark 官方 Webhook 地址");
  if (channel === "discord" && !/discord(app)?\.com/.test(parsed.hostname))
    throw Error("请填写 Discord 官方 Webhook 地址");
  return { channel, url };
}

function createNotifier(transport = fetch) {
  // Secrets stay strictly in process memory and are never persisted to disk.
  let cfg = null;
  let lastError = null;
  let sentCount = 0;

  function status() {
    return { configured: !!cfg, channel: cfg?.channel || "", sentCount, lastError };
  }
  function configure(o) {
    cfg = validateConfig(o);
    lastError = null;
    return status();
  }
  function clear() {
    cfg = null;
    lastError = null;
    return status();
  }
  async function send(kind, title, detail = "") {
    if (!cfg) return { sent: false, skipped: true };
    const icon = KIND_ICON[kind] || "ℹ️";
    const text = `${icon} ${title}\n${detail}`.trim().slice(0, 1500);
    try {
      let url, body;
      if (cfg.channel === "telegram") {
        url = `https://api.telegram.org/bot${cfg.token}/sendMessage`;
        body = { chat_id: cfg.chatId, text, disable_web_page_preview: true };
      } else if (cfg.channel === "feishu") {
        url = cfg.url;
        body = { msg_type: "text", content: { text } };
      } else {
        url = cfg.url;
        body = { content: text };
      }
      const res = await transport(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw Error(`告警通道返回 HTTP ${res.status}`);
      sentCount++;
      lastError = null;
      return { sent: true };
    } catch (e) {
      lastError = e?.name === "TimeoutError" ? "告警请求超时" : (e?.message || "告警发送失败").slice(0, 80);
      return { sent: false, error: lastError };
    }
  }
  function emit(kind, title, detail = "") {
    if (!cfg) return;
    // Fire-and-forget: notification failures must never block trading or emergency exits.
    void send(kind, title, detail).catch(() => {});
  }
  return { status, configure, clear, send, emit };
}

module.exports = { CHANNELS, validateConfig, createNotifier };
