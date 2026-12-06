import dns from 'dns/promises';
import http from 'http';
import https from 'https';
import net from 'net';

export type GuardrailWebhookEvent = 'NEEDS_APPROVAL' | 'BLOCK';

export interface GuardrailWebhookPayload {
  event: GuardrailWebhookEvent;
  decision: GuardrailWebhookEvent;
  ruleId: string;
  actionName: string;
  estimatedAmount: number;
  timestamp: string;
  approvalId?: string;
  agentId: string;
  targetTool: string;
  reason: string;
}

/** Backwards-compatible type alias */
export type ApprovalWebhookPayload = GuardrailWebhookPayload;

export interface WebhookDeliveryResult {
  ok: boolean;
  statusCode?: number;
  statusText: string;
  message: string;
  timestamp: string;
}

export type WebhookValidationResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

const WEBHOOK_TIMEOUT_MS = 5000;
const MAX_WEBHOOK_RESPONSE_BYTES = 16 * 1024;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // Multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateOrReservedIpv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // Unique local addresses (fc00::/7)
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    // Link-local addresses (fe80::/10)
    if (/^fe[89ab]/.test(ip)) return true;
    // Multicast (ff00::/8)
    if (ip.startsWith('ff')) return true;
    // Documentation (2001:db8::/32) & NAT64 (64:ff9b::/96)
    if (ip.startsWith('2001:db8:') || ip.startsWith('64:ff9b:')) return true;
    // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice('::ffff:'.length);
      if (net.isIP(mapped) === 4) {
        return isPrivateOrReservedIpv4(mapped);
      }
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateOrReservedIpv4(v4);
        }
      }
      return true;
    }
    return false;
  }
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.arpa') ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata'
  ) {
    return true;
  }
  const stripped = lower.replace(/^\[|\]$/g, '');
  if (net.isIP(stripped) !== 0) {
    return isPrivateOrReservedIp(stripped);
  }
  return false;
}

export function redactWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return 'configured webhook endpoint';
  }
}

class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

function sanitizeWebhookErrorMessage(err: unknown): string {
  if (err instanceof SsrfBlockedError) {
    return err.message;
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.message === 'WEBHOOK_TIMEOUT')) {
    return `Webhook delivery timed out after ${WEBHOOK_TIMEOUT_MS / 1000}s.`;
  }
  const raw = err instanceof Error ? err.message : 'Unable to reach webhook endpoint.';
  const lower = raw.toLowerCase();
  if (lower.includes('enotfound') || lower.includes('eai_again')) {
    return 'Webhook host could not be resolved via DNS.';
  }
  if (lower.includes('econnrefused')) {
    return 'Webhook endpoint refused the connection.';
  }
  if (lower.includes('etimedout') || lower.includes('timeout')) {
    return `Webhook delivery timed out after ${WEBHOOK_TIMEOUT_MS / 1000}s.`;
  }
  if (lower.includes('cert') || lower.includes('tls') || lower.includes('ssl')) {
    return 'TLS/SSL handshake failed with webhook endpoint.';
  }
  return 'Webhook delivery failed due to a network or endpoint error.';
}

export async function validateWebhookUrl(rawUrl: string): Promise<WebhookValidationResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: 'Webhook URL cannot be empty.' };
  }
  if (trimmed.length > 2048 || /\s/.test(trimmed)) {
    return { ok: false, error: 'Webhook URL must be a valid URL under 2048 characters.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid http:// or https:// webhook URL.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Webhook URL must use https:// or http://.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Webhook URL must not contain embedded credentials.' };
  }

  if (isBlockedHostname(parsed.hostname)) {
    return {
      ok: false,
      error: 'Webhook URL cannot target localhost, loopback, private, or metadata addresses.',
    };
  }

  // Pre-validate DNS resolution so restricted internal hostnames are rejected at save time
  if (net.isIP(parsed.hostname.replace(/^\[|\]$/g, '')) === 0) {
    try {
      const records = await dns.lookup(parsed.hostname, { all: true });
      if (records.some((record) => isPrivateOrReservedIp(record.address))) {
        return {
          ok: false,
          error: 'Webhook hostname resolves to a restricted private or loopback network address.',
        };
      }
    } catch {
      // Allow saving/testing unresolvable hostnames so delivery reports DNS error cleanly
    }
  }

  return { ok: true, url: parsed.toString() };
}

function postJsonWithPinnedLookup(
  targetUrl: URL,
  bodyString: string,
  eventHeader: string
): Promise<{ statusCode: number; statusMessage: string }> {
  return new Promise((resolve, reject) => {
    const transport = targetUrl.protocol === 'https:' ? https : http;
    let settled = false;

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const finishSuccess = (statusCode: number, statusMessage: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ statusCode, statusMessage });
    };

    const ssrfSafeLookup: http.RequestOptions['lookup'] = (hostname, options, callback) => {
      const bareHost = hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(bareHost) !== 0) {
        if (isPrivateOrReservedIp(bareHost)) {
          callback(
            new SsrfBlockedError(
              'Webhook target resolved to a restricted private or loopback IP address.'
            ),
            '',
            4
          );
          return;
        }
        callback(null, bareHost, net.isIP(bareHost) as 4 | 6);
        return;
      }

      dns
        .lookup(bareHost, { all: true })
        .then((records) => {
          if (!records || records.length === 0) {
            callback(new Error('ENOTFOUND'), '', 4);
            return;
          }
          if (records.some((r) => isPrivateOrReservedIp(r.address))) {
            callback(
              new SsrfBlockedError(
                'Webhook hostname resolved to a restricted private or loopback network address.'
              ),
              '',
              4
            );
            return;
          }
          const wantsAll = typeof options === 'object' && options !== null && Boolean(options.all);
          if (wantsAll) {
            (
              callback as unknown as (
                err: NodeJS.ErrnoException | null,
                addresses: Array<{ address: string; family: number }>
              ) => void
            )(null, records);
          } else {
            callback(null, records[0].address, records[0].family as 4 | 6);
          }
        })
        .catch((err) => {
          callback(err instanceof Error ? err : new Error('DNS lookup failed'), '', 4);
        });
    };

    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port || undefined,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'POST',
        lookup: ssrfSafeLookup,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(bodyString, 'utf8'),
          'User-Agent': 'AgentPulse-Guardrail/1.0',
          'X-AgentPulse-Event': eventHeader,
        },
      },
      (res) => {
        let receivedBytes = 0;
        res.on('data', (chunk: Buffer) => {
          receivedBytes += chunk.length;
          if (receivedBytes > MAX_WEBHOOK_RESPONSE_BYTES) {
            res.destroy();
          }
        });
        res.on('end', () => {
          finishSuccess(res.statusCode ?? 0, (res.statusMessage || '').trim());
        });
        res.on('close', () => {
          if (!settled && typeof res.statusCode === 'number') {
            finishSuccess(res.statusCode, (res.statusMessage || '').trim());
          }
        });
        res.on('error', (err) => {
          finishError(err);
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('WEBHOOK_TIMEOUT'));
    }, WEBHOOK_TIMEOUT_MS);

    req.on('error', (err) => {
      finishError(err);
    });

    req.write(bodyString);
    req.end();
  });
}

export async function dispatchGuardrailWebhook(
  webhookUrl: string,
  payload: GuardrailWebhookPayload
): Promise<WebhookDeliveryResult> {
  const timestamp = new Date().toISOString();
  const safeTarget = redactWebhookUrl(webhookUrl);

  try {
    const validation = await validateWebhookUrl(webhookUrl);
    if (!validation.ok) {
      return {
        ok: false,
        statusText: validation.error,
        message: validation.error,
        timestamp,
      };
    }

    const parsedTarget = new URL(validation.url);
    const { statusCode, statusMessage } = await postJsonWithPinnedLookup(
      parsedTarget,
      JSON.stringify(payload),
      payload.event
    );

    const formattedStatus = statusMessage ? `${statusCode} ${statusMessage}` : `${statusCode}`;

    if (statusCode >= 300 && statusCode < 400) {
      return {
        ok: false,
        statusCode,
        statusText: `HTTP ${formattedStatus} (redirect blocked)`,
        message: `Webhook endpoint returned redirect HTTP ${statusCode}; redirects are not followed.`,
        timestamp,
      };
    }

    if (statusCode < 200 || statusCode >= 300) {
      return {
        ok: false,
        statusCode,
        statusText: `HTTP ${formattedStatus}`,
        message: `Webhook endpoint (${safeTarget}) responded with HTTP ${statusCode}.`,
        timestamp,
      };
    }

    return {
      ok: true,
      statusCode,
      statusText: statusCode === 200 && !statusMessage ? '200 OK' : formattedStatus,
      message: `Alert delivered (${statusCode === 200 && !statusMessage ? '200 OK' : `HTTP ${formattedStatus}`}) to ${safeTarget}.`,
      timestamp,
    };
  } catch (err) {
    const errMsg = sanitizeWebhookErrorMessage(err);
    return {
      ok: false,
      statusText: errMsg,
      message: errMsg,
      timestamp,
    };
  }
}

/** Backwards-compatible alias */
export const dispatchApprovalWebhook = dispatchGuardrailWebhook;
