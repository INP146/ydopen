/* On-device HTTP client talking directly to local ydopen-agent (127.0.0.1:19461). */
export const AGENT_BASE = 'http://127.0.0.1:19461';

let httpApi = null;

async function ensureHttp() {
  if (httpApi) return httpApi;
  const mod = await import('http');
  httpApi = mod.default || mod;
  return httpApi;
}

export async function agentRequest(method, pathAndQuery, timeoutMs = 5000) {
  const http = await ensureHttp();
  const reply = await http.request({
    url: AGENT_BASE + pathAndQuery,
    method,
    timeout: timeoutMs
  });
  if (!reply || typeof reply.body !== 'string') {
    throw new Error('无法连接本机 ydopen-agent (127.0.0.1:19461)');
  }
  let data = null;
  try {
    data = JSON.parse(reply.body);
  } catch (_err) {
    throw new Error('Agent 返回非 JSON 响应 (HTTP ' + reply.status + ')');
  }
  if (reply.status >= 400) {
    throw new Error((data && data.error) || ('HTTP ' + reply.status));
  }
  return data;
}

export async function fetchCoreSnapshot() {
  const health = await agentRequest('GET', '/health', 3500);
  const sys = await agentRequest('GET', '/system/status', 5000);
  const ssh = await agentRequest('GET', '/services/ssh', 3500);
  const usb = await agentRequest('GET', '/services/usb', 3500);
  let appGuard = null;
  try {
    appGuard = await agentRequest('GET', '/services/miniapp-guard', 3000);
  } catch (_e) {
    appGuard = null;
  }
  return { health, sys, ssh, usb, appGuard };
}

export async function fetchSshKeys() {
  const res = await agentRequest('GET', '/services/ssh/keys', 3500);
  return Array.isArray(res && res.keys) ? res.keys : [];
}

export function postSshAction(action) {
  return agentRequest('POST', '/services/ssh?action=' + encodeURIComponent(action));
}

export function postUsbAction(action) {
  return agentRequest('POST', '/services/usb?action=' + encodeURIComponent(action));
}

export function postAppGuardAction(action) {
  return agentRequest('POST', '/services/miniapp-guard?action=' + encodeURIComponent(action));
}

export function triggerDeviceReboot() {
  return agentRequest('POST', '/system/reboot', 4000);
}

export async function fetchInstalledApps() {
  const res = await agentRequest('GET', '/apps', 5000);
  return Array.isArray(res && res.apps) ? res.apps : [];
}

export function launchAppById(appId) {
  return agentRequest('POST', '/apps/launch?appId=' + encodeURIComponent(appId), 8000);
}

export async function uninstallAppById(appId) {
  const res = await agentRequest(
    'POST',
    '/apps/uninstall?appId=' + encodeURIComponent(appId),
    10000
  );
  return Array.isArray(res && res.apps) ? res.apps : [];
}

export function fetchDeviceLogs(source, maxBytes = 6144) {
  return agentRequest(
    'GET',
    '/debug/logs?source=' + encodeURIComponent(source) + '&maxBytes=' + Number(maxBytes || 6144),
    5000
  );
}

export function clearManagedLog(source) {
  return agentRequest('POST', '/debug/logs/clear?source=' + encodeURIComponent(source), 5000);
}
