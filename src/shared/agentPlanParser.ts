import type { RiskFlag } from './guardrailEngine.ts';
import type { ProposedAgentStep } from './agentRunnerTypes.ts';

export interface NormalizedAgentPlan {
  agentId: string;
  missionSummary: string;
  steps: ProposedAgentStep[];
}

export type PlanParseOutcome =
  | {
      ok: true;
      plan: NormalizedAgentPlan;
      strategy: string;
    }
  | {
      ok: false;
      code: 'EMPTY_RESPONSE' | 'INVALID_MODEL_JSON' | 'NO_STEPS_GENERATED';
      error: string;
      detail: string;
    };

function normalizeRiskFlag(value: unknown): RiskFlag {
  if (typeof value !== 'string') return 'low';
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'low' ||
    normalized === 'medium' ||
    normalized === 'high' ||
    normalized === 'critical'
  ) {
    return normalized;
  }
  if (normalized === 'moderate') return 'medium';
  if (normalized === 'elevated') return 'high';
  if (normalized === 'severe' || normalized === 'extreme') return 'critical';
  return 'low';
}

function parseAmount(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) / 100 : 0;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/[$,\s]/g, '');
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : 0;
  }
  return 0;
}

function coerceParamScalar(rawVal: unknown): unknown {
  if (typeof rawVal !== 'string') return rawVal;
  const trimmed = rawVal.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
    return Number(trimmed);
  }
  return rawVal;
}

function extractParameters(stepObj: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = {};

  if (Array.isArray(stepObj.parameterEntries)) {
    for (const entry of stepObj.parameterEntries) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        if (typeof rec.key === 'string' && rec.key.trim()) {
          params[rec.key.trim()] = coerceParamScalar(rec.value ?? '');
        }
      }
    }
  }

  const rawObjectParams =
    (stepObj.parameters && typeof stepObj.parameters === 'object' && !Array.isArray(stepObj.parameters)
      ? stepObj.parameters
      : null) ??
    (stepObj.params && typeof stepObj.params === 'object' && !Array.isArray(stepObj.params)
      ? stepObj.params
      : null) ??
    (stepObj.arguments && typeof stepObj.arguments === 'object' && !Array.isArray(stepObj.arguments)
      ? stepObj.arguments
      : null);

  if (rawObjectParams) {
    for (const [key, value] of Object.entries(rawObjectParams as Record<string, unknown>)) {
      if (key.trim() && !(key.trim() in params)) {
        params[key.trim()] = coerceParamScalar(value);
      }
    }
  }

  return params;
}

function extractFencedBlocks(text: string): string[] {
  const blocks: string[] = [];
  const fenceRegex = /```(?:json|JSON)?\s*([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(text)) !== null) {
    const content = match[1]?.trim();
    if (content) blocks.push(content);
  }
  return blocks;
}

function extractBalancedJsonSegments(text: string): string[] {
  const segments: string[] = [];
  let start = -1;
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{' || ch === '[') {
      if (stack.length === 0) {
        start = i;
      }
      stack.push(ch === '{' ? '}' : ']');
    } else if ((ch === '}' || ch === ']') && stack.length > 0) {
      const expected = stack[stack.length - 1];
      if (ch === expected) {
        stack.pop();
        if (stack.length === 0 && start !== -1) {
          segments.push(text.slice(start, i + 1));
          start = -1;
        }
      } else {
        // Mismatched bracket; reset scanner
        stack.length = 0;
        start = -1;
      }
    }
  }

  return segments;
}

function stripTrailingCommas(jsonText: string): string {
  // Remove trailing commas outside string literals before } or ]
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonText.length; i++) {
    const ch = jsonText[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < jsonText.length && /\s/.test(jsonText[j])) {
        j++;
      }
      if (j < jsonText.length && (jsonText[j] === '}' || jsonText[j] === ']')) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function tryParseJson(candidate: string): { ok: true; value: unknown; repaired: boolean } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(candidate), repaired: false };
  } catch (firstErr) {
    const cleaned = stripTrailingCommas(candidate);
    if (cleaned !== candidate) {
      try {
        return { ok: true, value: JSON.parse(cleaned), repaired: true };
      } catch {
        // Fall through with original parse error
      }
    }
    return {
      ok: false,
      error: firstErr instanceof Error ? firstErr.message : 'Invalid JSON syntax',
    };
  }
}

function deriveSnakeActionName(description: string, fallbackTool: string, index: number): string {
  const words = description
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length > 0) {
    return words.slice(0, 5).join('_').slice(0, 64);
  }
  const cleanTool = fallbackTool
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleanTool ? `invoke_${cleanTool}` : `step_${index + 1}_action`;
}

export function parseGeminiAgentPlan(
  rawText: string,
  requestedAgentId = ''
): PlanParseOutcome {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'EMPTY_RESPONSE',
      error: 'Gemini returned an empty plan response.',
      detail: 'Model output contained 0 non-whitespace characters.',
    };
  }

  const candidates: Array<{ label: string; text: string }> = [
    { label: 'direct-json', text: trimmed },
  ];

  for (const fenced of extractFencedBlocks(trimmed)) {
    candidates.push({ label: 'markdown-fence', text: fenced });
  }

  for (const segment of extractBalancedJsonSegments(trimmed)) {
    candidates.push({ label: 'balanced-json-extract', text: segment });
  }

  let parsedValue: unknown = undefined;
  let matchedStrategy = '';
  let lastParseError = 'Unable to locate valid JSON in model output.';
  let foundAnyJson = false;

  for (const candidate of candidates) {
    const attempt = tryParseJson(candidate.text);
    if (attempt.ok) {
      parsedValue = attempt.value;
      matchedStrategy = attempt.repaired ? `${candidate.label}+trailing-comma-repair` : candidate.label;
      foundAnyJson = true;
      break;
    } else if (candidate.label === 'direct-json') {
      lastParseError = attempt.error;
    }
  }

  if (!foundAnyJson) {
    return {
      ok: false,
      code: 'INVALID_MODEL_JSON',
      error: 'Gemini returned malformed JSON that could not be parsed into action steps.',
      detail: `JSON parsing failed (${lastParseError}); extracted ${candidates.length - 1} fallback candidate(s), none valid.`,
    };
  }

  // Handle double-encoded JSON string if the model serialized JSON as a string
  if (typeof parsedValue === 'string') {
    const innerAttempt = tryParseJson(parsedValue.trim());
    if (innerAttempt.ok) {
      parsedValue = innerAttempt.value;
      matchedStrategy = `${matchedStrategy}+unwrapped-string`;
    }
  }

  let rawSteps: unknown[] | null = null;
  let parsedObj: Record<string, unknown> = {};

  if (Array.isArray(parsedValue)) {
    rawSteps = parsedValue;
    matchedStrategy = `${matchedStrategy}+top-level-array`;
  } else if (parsedValue && typeof parsedValue === 'object') {
    parsedObj = parsedValue as Record<string, unknown>;
    const candidateArray =
      (Array.isArray(parsedObj.steps) ? parsedObj.steps : null) ??
      (Array.isArray(parsedObj.actions) ? parsedObj.actions : null) ??
      (Array.isArray(parsedObj.plan) ? parsedObj.plan : null) ??
      (Array.isArray(parsedObj.toolCalls) ? parsedObj.toolCalls : null);
    rawSteps = candidateArray;
  }

  if (!rawSteps || rawSteps.length === 0) {
    const topKeys = Object.keys(parsedObj);
    return {
      ok: false,
      code: 'NO_STEPS_GENERATED',
      error: 'Gemini did not produce any executable action steps.',
      detail: topKeys.length > 0
        ? `JSON parsed via ${matchedStrategy}, but "steps" array was missing or empty (received keys: ${topKeys.join(', ')}).`
        : `JSON parsed via ${matchedStrategy}, but yielded an empty step list.`,
    };
  }

  const resolvedAgentId =
    requestedAgentId.trim() ||
    (typeof parsedObj.agentId === 'string' && parsedObj.agentId.trim()
      ? parsedObj.agentId.trim()
      : 'agent_gemini_runner');

  const steps: ProposedAgentStep[] = [];
  rawSteps.forEach((rawStep, idx) => {
    if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
      return;
    }
    const s = rawStep as Record<string, unknown>;
    const nestedPayload =
      s.payload && typeof s.payload === 'object' && !Array.isArray(s.payload)
        ? (s.payload as Record<string, unknown>)
        : null;

    const source = nestedPayload ? { ...s, ...nestedPayload } : s;

    const rawTool =
      (typeof source.targetTool === 'string' && source.targetTool.trim()) ||
      (typeof source.tool_name === 'string' && source.tool_name.trim()) ||
      (typeof source.tool === 'string' && source.tool.trim()) ||
      (typeof source.target === 'string' && source.target.trim()) ||
      (typeof source.service === 'string' && source.service.trim()) ||
      'agent_tool_runtime';

    const rawRationale =
      (typeof s.action_description === 'string' && s.action_description.trim()) ||
      (typeof s.rationale === 'string' && s.rationale.trim()) ||
      (typeof s.reason === 'string' && s.reason.trim()) ||
      (typeof s.description === 'string' && s.description.trim()) ||
      'Execute proposed tool step.';

    const rawAction =
      (typeof source.actionName === 'string' && source.actionName.trim()) ||
      (typeof source.action_name === 'string' && source.action_name.trim()) ||
      (typeof source.action === 'string' && source.action.trim()) ||
      (typeof source.name === 'string' && source.name.trim()) ||
      deriveSnakeActionName(rawRationale, rawTool, idx);

    const stepNumCandidate = Number(s.step_number ?? s.stepNumber);
    const stepNumber =
      Number.isInteger(stepNumCandidate) && stepNumCandidate > 0
        ? stepNumCandidate
        : steps.length + 1;

    steps.push({
      stepNumber,
      rationale: rawRationale,
      payload: {
        agentId: resolvedAgentId,
        actionName: rawAction,
        targetTool: rawTool,
        estimatedAmount: parseAmount(
          source.estimatedAmount ?? source.estimated_cost ?? source.cost ?? source.amount
        ),
        riskFlag: normalizeRiskFlag(source.riskFlag ?? source.risk_flag ?? source.risk),
        parameters: extractParameters(source),
      },
    });
  });

  if (steps.length === 0) {
    return {
      ok: false,
      code: 'NO_STEPS_GENERATED',
      error: 'Gemini returned step entries that were not valid action objects.',
      detail: `JSON parsed via ${matchedStrategy}, but none of the ${rawSteps.length} step item(s) were objects.`,
    };
  }

  const missionSummary =
    typeof parsedObj.missionSummary === 'string' && parsedObj.missionSummary.trim()
      ? parsedObj.missionSummary.trim()
      : typeof parsedObj.summary === 'string' && parsedObj.summary.trim()
        ? parsedObj.summary.trim()
        : `Planned ${steps.length} tool actions for mission.`;

  return {
    ok: true,
    strategy: matchedStrategy,
    plan: {
      agentId: resolvedAgentId,
      missionSummary,
      steps,
    },
  };
}
