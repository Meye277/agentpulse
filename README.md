# AgentPulse

**Open-source pre-execution guardrail infrastructure for autonomous AI agents.**

AgentPulse intercepts proposed agent tool invocations *before* they execute—enforcing budget caps, spend-approval escrows, velocity limits, burst loop detection, prompt-injection shielding, PII/secret redaction, and human-in-the-loop sign-offs in under a millisecond.

---

## Why AgentPulse?

Autonomous agents with access to financial APIs, cloud infrastructure, or production databases need deterministic policy enforcement *outside* the LLM context window. AgentPulse acts as a fast, auditable pre-execution policy firewall between your agent planner and your tool executors.

### 7-Gate Evaluation Pipeline

Every call to `POST /api/v1/guardrails/evaluate` runs through seven deterministic gates in order:

| Gate | Rule Code | What It Enforces |
| --- | --- | --- |
| 1. Prompt Injection Shield | `INJ-001` | Blocks jailbreaks, system overrides, and policy-bypass attempts in action names, descriptions, or parameters. |
| 2. PII & Secret Redaction | `PII-001` | Auto-masks `sk-`, `AIza`, `ap_live_`, `Bearer` tokens, credit cards, and SSNs before persisting audit logs. |
| 3. Velocity Cap | `VEL-001` | Enforces max tool calls within a configurable rolling time window (`windowSeconds`). |
| 4. Loop Guard | `LOOP-002` | Stops runaway agents repeating identical `(agentId, actionName, targetTool)` bursts within 15 seconds. |
| 5. Available Budget Check | `BUD-001` | Enforces `Available = Max Cap - Deducted - Reserved` so concurrent pending approvals cannot overspend. |
| 6. High-Risk Policy Gate | `RISK-001` / `APR-002` | Blocks or escrows destructive keywords (`drop`, `delete`, `truncate`, `wipe`, `wire`, `export`) and `high`/`critical` flags. |
| 7. Spend Approval Escrow | `APR-001` | Pauses actions at or above `approvalThreshold`, reserves funds in escrow, and queues for human operator approval. |

---

## Quick Start

### 1. Install dependencies & configure environment

```bash
npm install
cp .env.example .env
```

Edit `.env` as needed:
- `GEMINI_API_KEY` *(optional)* — enables the built-in Live Gemini Agent Runner without requiring BYOK.
- `AGENTPULSE_API_KEY` *(optional)* — sets a fixed API key for `POST /api/v1/guardrails/evaluate` (otherwise auto-generated on boot).
- `WEBHOOK_URL` *(optional)* — receives async JSON alerts on `NEEDS_APPROVAL` and `BLOCK` decisions.
- `ALLOW_DEMO_API_KEY` *(default: `true`)* — allows `ap_live_demo_001` for quick local testing; set to `false` in production.

### 2. Run in development

```bash
npm run dev
```

The server and console UI listen on `http://localhost:3000`.

### 3. Build & run in production

```bash
npm run build
NODE_ENV=production npm start
```

---

## Drop-In TypeScript / JS SDK (`src/sdk/agentpulse.ts`)

Wrap any async function or AI SDK tool handler in **3 lines of code** with zero external dependencies:

```ts
import { createAgentPulseClient, guardTool } from './src/sdk/agentpulse';

const pulse = createAgentPulseClient({
  baseUrl: 'http://localhost:3000',
  apiKey: process.env.AGENTPULSE_API_KEY ?? 'ap_live_demo_001',
});

const safeVendorPayout = guardTool(
  pulse,
  {
    agentId: 'agent_billing_04',
    actionName: 'issue_vendor_payout',
    targetTool: 'mercury_ach_api',
    estimatedAmount: (amount: number) => amount,
    riskFlag: 'medium',
  },
  async (amount: number, vendorId: string) => {
    // Executes ONLY if AgentPulse returns ALLOW
    return mercuryAch.transfer(vendorId, amount);
  }
);

await safeVendorPayout(12.50, 'vnd_4821');
```

If AgentPulse returns `BLOCK` or `NEEDS_APPROVAL`, `guardTool` prevents the wrapped function from executing and throws a typed `GuardrailBlockedError` or `GuardrailApprovalRequiredError` (with `.evaluation`, `.ruleCode`, and `.approvalId`).

---

## API Authentication

`POST /api/v1/guardrails/evaluate` requires an `Authorization: Bearer <api_key>` header (or `x-api-key`). Missing or invalid keys return `401 Unauthorized`.

- **Dashboard Keys:** Generate, rotate, or set custom keys under **Policy Configuration → Webhooks & Alerts → AgentPulse API Key**.
- **Environment Key:** Set `AGENTPULSE_API_KEY` in `.env`.
- **Quick-Test Demo Key:** `ap_live_demo_001` is enabled by default for rapid testing (disable with `ALLOW_DEMO_API_KEY=false`).

Example `cURL`:

```bash
curl -sS -X POST "http://localhost:3000/api/v1/guardrails/evaluate" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ap_live_demo_001" \
  -d '{
    "agentId": "agent_billing_04",
    "actionName": "search_customer_invoices",
    "targetTool": "stripe_read_api",
    "estimatedAmount": 0.25,
    "riskFlag": "low"
  }'
```

---

## Outbound Webhooks (`NEEDS_APPROVAL` & `BLOCK`)

When `WEBHOOK_URL` is set in `.env` or configured in **Policy Configuration → Webhooks & Alerts**, AgentPulse asynchronously dispatches an HTTP `POST` JSON payload whenever an evaluation returns `NEEDS_APPROVAL` or `BLOCK`:

```json
{
  "event": "NEEDS_APPROVAL",
  "decision": "NEEDS_APPROVAL",
  "ruleId": "APR-001",
  "actionName": "provision_compute_node",
  "estimatedAmount": 65.0,
  "timestamp": "2026-12-06T08:15:00.000Z",
  "approvalId": "apr_k9x2m1",
  "agentId": "agent_infra_02",
  "targetTool": "aws_ec2_fleet",
  "reason": "Estimated amount ($65.00) meets or exceeds approval threshold ($25.00)."
}
```

- Webhook targets are validated against loopback, link-local, and private network ranges before saving and at DNS lookup time.
- Delivery outcomes (`200 OK` or error details) are recorded directly on the corresponding **Execution Audit Log** entry.

---

## Public Demo Protection (BYOK)

In the **Live Agent Runner** tab, visitors can optionally supply their own **Custom Gemini API Key (BYOK)**. The key is stored strictly in `sessionStorage` for the active browser tab and forwarded via the `x-gemini-api-key` header to `/api/v1/agent/plan`, allowing public demos without exhausting the host's Gemini quota.

---

## Deployment & License

- See [DEPLOYMENT.md](./DEPLOYMENT.md) for production hardening, Docker/Cloud Run setup, health checks, and persistent storage notes.
- Licensed under the [MIT License](./LICENSE).
