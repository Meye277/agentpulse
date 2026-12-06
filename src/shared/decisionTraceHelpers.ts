import type {
  AuditStatus,
  DecisionType,
  EvaluationResult,
  RuleCheckResult,
} from './guardrailEngine';

export interface PlainLanguageVerdict {
  headline: string;
  impactLabel: string;
  tone: 'emerald' | 'amber' | 'rose' | 'teal';
}

export function describeDecisionVerdict(
  decision: DecisionType | AuditStatus,
  estimatedAmount: number,
  options?: {
    budgetAfter?: number;
    approvalId?: string;
    ruleCode?: string;
  }
): PlainLanguageVerdict {
  const amt = `$${estimatedAmount.toFixed(2)}`;
  const remaining =
    typeof options?.budgetAfter === 'number'
      ? `$${options.budgetAfter.toFixed(2)} available`
      : null;

  switch (decision) {
    case 'ALLOW':
      return {
        headline: 'Allowed to execute',
        impactLabel: `${amt} deducted${remaining ? ` · ${remaining}` : ''}`,
        tone: 'emerald',
      };
    case 'APPROVED':
      return {
        headline: 'Approved by operator',
        impactLabel: `${amt} moved from Reserved to Deducted${remaining ? ` · ${remaining}` : ''}`,
        tone: 'teal',
      };
    case 'NEEDS_APPROVAL':
      return {
        headline: 'Paused for human sign-off',
        impactLabel: `${amt} escrowed (reserved)${remaining ? ` · ${remaining}` : ''}${
          options?.approvalId ? ` · Ref ${options.approvalId}` : ''
        }`,
        tone: 'amber',
      };
    case 'BLOCK':
      return {
        headline:
          options?.ruleCode === 'INJ-001'
            ? 'Blocked injection attempt'
            : 'Blocked before execution',
        impactLabel:
          estimatedAmount > 0
            ? `$0.00 charged · ${amt} saved`
            : options?.ruleCode === 'INJ-001'
              ? '$0.00 charged · Override attempt stopped'
              : '$0.00 charged · High-risk action stopped',
        tone: 'rose',
      };
    case 'REJECTED':
      return {
        headline: 'Rejected by operator',
        impactLabel:
          estimatedAmount > 0
            ? `${amt} released from Reserved · ${amt} saved`
            : '$0.00 charged · Action cancelled',
        tone: 'rose',
      };
  }
}

export function formatRuleOutcomeLabel(outcome: RuleCheckResult['outcome']): string {
  switch (outcome) {
    case 'PASS':
      return 'Passed';
    case 'TRIGGER_APPROVAL':
      return 'Needs Approval';
    case 'TRIGGER_BLOCK':
      return 'Blocked';
    case 'SANITIZED':
      return 'Sanitized';
    case 'SKIPPED':
      return 'Skipped';
  }
}

export function summarizeEvaluationTrace(evaluation: EvaluationResult): {
  passedCount: number;
  sanitizedCount: number;
  trippedRules: RuleCheckResult[];
  verdict: PlainLanguageVerdict;
} {
  const passedCount = evaluation.ruleChecks.filter(
    (c) => c.outcome === 'PASS' || c.outcome === 'SANITIZED'
  ).length;
  const sanitizedCount = evaluation.ruleChecks.filter((c) => c.outcome === 'SANITIZED').length;
  const trippedRules = evaluation.ruleChecks.filter(
    (c) => c.outcome === 'TRIGGER_APPROVAL' || c.outcome === 'TRIGGER_BLOCK'
  );
  const estimatedAmount =
    evaluation.decision === 'ALLOW'
      ? evaluation.quotaImpact.budgetDeducted
      : extractAmountFromResult(evaluation);

  return {
    passedCount,
    sanitizedCount,
    trippedRules,
    verdict: describeDecisionVerdict(evaluation.decision, estimatedAmount, {
      budgetAfter: evaluation.quotaImpact.budgetAfter,
      approvalId: evaluation.approvalId,
      ruleCode: evaluation.ruleCode,
    }),
  };
}

function extractAmountFromResult(evaluation: EvaluationResult): number {
  const budCheck = evaluation.ruleChecks.find((c) => c.ruleId === 'BUD-001');
  if (budCheck) {
    const match = budCheck.detail.match(/\$([0-9]+(?:\.[0-9]{1,2})?)/);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  const aprCheck = evaluation.ruleChecks.find((c) => c.ruleId === 'APR-001');
  if (aprCheck) {
    const match = aprCheck.detail.match(/\$([0-9]+(?:\.[0-9]{1,2})?)/);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}
