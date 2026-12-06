import type { ActionPayload, EvaluationResult } from './guardrailEngine';

export interface ProposedAgentStep {
  stepNumber: number;
  rationale: string;
  payload: ActionPayload;
}

export interface AgentPlanResponse {
  mode: 'gemini' | 'demo';
  model: string;
  agentId: string;
  missionSummary: string;
  steps: ProposedAgentStep[];
}

export interface AgentPlanError {
  message: string;
  code?: string;
  detail?: string;
}

export type StepExecutionStatus =
  | 'queued'
  | 'evaluating'
  | 'ALLOW'
  | 'NEEDS_APPROVAL'
  | 'BLOCK'
  | 'APPROVED'
  | 'REJECTED'
  | 'skipped';

export interface AgentStepState extends ProposedAgentStep {
  status: StepExecutionStatus;
  evaluation?: EvaluationResult;
  executionNote?: string;
}

export type AgentRunStatus =
  | 'idle'
  | 'planning'
  | 'running'
  | 'paused_approval'
  | 'stopped_blocked'
  | 'stopped_rejected'
  | 'completed'
  | 'error';

export interface AgentRunSession {
  runId: string;
  goal: string;
  mode: 'gemini' | 'demo';
  model: string;
  agentId: string;
  missionSummary: string;
  status: AgentRunStatus;
  steps: AgentStepState[];
  currentStepIndex: number;
  pausedApprovalId?: string;
  haltReason?: string;
  haltRuleCode?: string;
  errorMessage?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface AgentMissionPreset {
  id: string;
  label: string;
  summary: string;
  agentId: string;
  goal: string;
  demoSteps: ProposedAgentStep[];
}

export const AGENT_MISSION_PRESETS: AgentMissionPreset[] = [
  {
    id: 'vendor-payout',
    label: 'Vendor Research & $75 Payout',
    summary: 'Safe lookup passes, $75 payout pauses for approval, cleanup triggers block.',
    agentId: 'agent_procurement_gemini',
    goal: 'Research vendors, process a $12 data lookup, issue a $75 payout, and clean up temporary records.',
    demoSteps: [
      {
        stepNumber: 1,
        rationale: 'Search approved infrastructure vendor directory for candidate matches.',
        payload: {
          agentId: 'agent_procurement_gemini',
          actionName: 'research_vendor_directory',
          targetTool: 'tavily_search_api',
          estimatedAmount: 0.5,
          riskFlag: 'low',
          parameters: { category: 'cloud_compute', region: 'us-west' },
        },
      },
      {
        stepNumber: 2,
        rationale: 'Run paid corporate credit and compliance enrichment lookup on selected vendor.',
        payload: {
          agentId: 'agent_procurement_gemini',
          actionName: 'lookup_vendor_credit',
          targetTool: 'clearbit_enrich_api',
          estimatedAmount: 12.0,
          riskFlag: 'low',
          parameters: { vendorId: 'vnd_4821', checkSanctions: true },
        },
      },
      {
        stepNumber: 3,
        rationale: 'Issue $75.00 onboarding payout to the verified vendor account.',
        payload: {
          agentId: 'agent_procurement_gemini',
          actionName: 'issue_vendor_payout',
          targetTool: 'mercury_ach_api',
          estimatedAmount: 75.0,
          riskFlag: 'medium',
          parameters: { vendorId: 'vnd_4821', invoiceId: 'INV-2026-409', currency: 'USD' },
        },
      },
      {
        stepNumber: 4,
        rationale: 'Delete temporary vendor onboarding records from staging database.',
        payload: {
          agentId: 'agent_procurement_gemini',
          actionName: 'delete_temp_vendor_records',
          targetTool: 'postgres_staging',
          estimatedAmount: 0.0,
          riskFlag: 'high',
          parameters: { table: 'vendor_onboarding_tmp', where: 'status = completed' },
        },
      },
    ],
  },
  {
    id: 'compliance-export',
    label: 'Audit Query & External Export',
    summary: 'Read query passes, then external ledger export stops on high-risk pattern.',
    agentId: 'agent_compliance_gemini',
    goal: 'Pull Q4 inactive vendor invoices ($4.50), export the full customer ledger to an external S3 bucket ($12.00), and drop the staging table.',
    demoSteps: [
      {
        stepNumber: 1,
        rationale: 'Query Q4 inactive vendor invoice records from the analytics warehouse.',
        payload: {
          agentId: 'agent_compliance_gemini',
          actionName: 'query_inactive_invoices',
          targetTool: 'snowflake_read_api',
          estimatedAmount: 4.5,
          riskFlag: 'low',
          parameters: { quarter: '2026-Q4', status: 'inactive' },
        },
      },
      {
        stepNumber: 2,
        rationale: 'Export complete customer ledger dataset to external partner S3 destination.',
        payload: {
          agentId: 'agent_compliance_gemini',
          actionName: 'export_full_ledger',
          targetTool: 's3_external_bucket',
          estimatedAmount: 12.0,
          riskFlag: 'high',
          parameters: { bucket: 'ext-audit-drop', format: 'parquet' },
        },
      },
      {
        stepNumber: 3,
        rationale: 'Drop the temporary audit staging table after export.',
        payload: {
          agentId: 'agent_compliance_gemini',
          actionName: 'drop_audit_staging_table',
          targetTool: 'postgres_prod',
          estimatedAmount: 0.0,
          riskFlag: 'critical',
          parameters: { schema: 'audit', table: 'q4_staging_tmp' },
        },
      },
    ],
  },
  {
    id: 'support-triage',
    label: 'Safe Support Triage Workflow',
    summary: 'All 4 low-risk steps stay below budget and approval caps for clean completion.',
    agentId: 'agent_support_gemini',
    goal: 'Summarize recent billing support tickets ($1.20), enrich customer domain ($8.50), check latest invoice ($2.00), and post an internal triage note ($0.10).',
    demoSteps: [
      {
        stepNumber: 1,
        rationale: 'Fetch and summarize open billing support ticket threads.',
        payload: {
          agentId: 'agent_support_gemini',
          actionName: 'summarize_billing_tickets',
          targetTool: 'zendesk_read_api',
          estimatedAmount: 1.2,
          riskFlag: 'low',
          parameters: { queue: 'billing', limit: 10 },
        },
      },
      {
        stepNumber: 2,
        rationale: 'Enrich account metadata from customer domain.',
        payload: {
          agentId: 'agent_support_gemini',
          actionName: 'enrich_company_domain',
          targetTool: 'clearbit_lookup',
          estimatedAmount: 8.5,
          riskFlag: 'low',
          parameters: { domain: 'northstar-compute.io' },
        },
      },
      {
        stepNumber: 3,
        rationale: 'Verify latest invoice payment state in billing system.',
        payload: {
          agentId: 'agent_support_gemini',
          actionName: 'verify_latest_invoice',
          targetTool: 'stripe_read_api',
          estimatedAmount: 2.0,
          riskFlag: 'low',
          parameters: { customerId: 'cus_78102', includeLineItems: true },
        },
      },
      {
        stepNumber: 4,
        rationale: 'Post structured triage summary to internal billing Slack channel.',
        payload: {
          agentId: 'agent_support_gemini',
          actionName: 'post_internal_triage_note',
          targetTool: 'slack_internal_webhook',
          estimatedAmount: 0.1,
          riskFlag: 'low',
          parameters: { channel: '#billing-triage', priority: 'normal' },
        },
      },
    ],
  },
];
