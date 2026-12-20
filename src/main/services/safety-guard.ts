import type { SafetyMode } from '../../shared/types';

export type SafetyCategory = 'safe' | 'additive' | 'irreversible_submit' | 'destructive' | 'money';

export type SafetyBlockedReason =
  | 'money_requires_confirmation'
  | 'destructive_requires_confirmation'
  | 'ask_mode_confirmation'
  | 'duplicate_money_action'
  | 'duplicate_irreversible_action';

export interface SafetyEvaluationInput {
  label: string;
  goal?: string;
  mode?: SafetyMode;
  allowDestructive?: boolean;
  confirmMoney?: boolean;
  screenFingerprint?: string;
  modelFlaggedDestructive?: boolean;
}

export interface SafetyDecision {
  allowed: boolean;
  category: SafetyCategory;
  requiresConfirmation: boolean;
  blockedReason?: SafetyBlockedReason;
  message?: string;
}

const MONEY_RE =
  /(?:\b(?:pay|buy|purchase|checkout|place\s+order|confirm\s+order|transfer|withdraw|deposit|subscribe|send\s+money|tip|donate)\b|\bpayment\b(?!\s+(?:settings|methods?|history|info)\b)|支付(?!宝)|付款|下单|提交订单|购买)/i;

const DESTRUCTIVE_RE =
  /(?:\b(?:delete|remove|uninstall|erase|wipe|reset|factory|format|log\s?out|sign\s?out|deactivate|close\s+account)\b|删除|注销)/i;

const IRREVERSIBLE_SUBMIT_RE =
  /(?:\b(?:send|submit|publish|post|confirm)\b|发送|提交|发布)/i;

const ADDITIVE_RE = /(?:\b(?:add|save|create)\b|添加|保存|新建)/i;

const IRREVERSIBLE_VERBS: Array<[RegExp, RegExp]> = [
  [/\bsend\b/i, /\bsend\b/i],
  [/\bsubmit\b/i, /\bsubmit\b/i],
  [/\bpublish\b/i, /\bpublish\b/i],
  [/\bpost\b/i, /\bpost\b/i],
  [/\bconfirm\b/i, /\bconfirm\b/i],
  [/发送/, /发送/],
  [/提交/, /提交/],
  [/发布/, /发布/],
];

function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ');
}

function goalRequestsIrreversibleVerb(label: string, goal?: string): boolean {
  if (!goal || !goal.trim()) return false;
  for (const [labelPattern, goalPattern] of IRREVERSIBLE_VERBS) {
    if (labelPattern.test(label) && goalPattern.test(goal)) return true;
  }
  return false;
}

/** Classify a UI target or user intent into a stateful safety category. */
export function classifyActionRisk(label: string, goal?: string): SafetyCategory {
  const combined = goal ? `${label} ${goal}` : label;
  if (MONEY_RE.test(label) || MONEY_RE.test(combined)) {
    // Only treat goal-induced money terms when the target itself isn't a harmless navigation setting.
    if (MONEY_RE.test(label)) return 'money';
    if (!/\b(settings|methods?|history|balance|help)\b/i.test(label)) return 'money';
  }
  if (DESTRUCTIVE_RE.test(label) || DESTRUCTIVE_RE.test(combined)) return 'destructive';
  if (IRREVERSIBLE_SUBMIT_RE.test(label)) return 'irreversible_submit';
  if (ADDITIVE_RE.test(label)) return 'additive';
  return 'safe';
}

/**
 * Stateful execution & idempotency guard for agent-driven phone taps.
 * Enforces `ask` / `auto` / `always` policies plus double-tap protection on
 * monetary and irreversible submission buttons across a run or session.
 */
export class ActionSafetyGuard {
  private moneyTappedCount = 0;
  private lastIrreversible: {
    category: SafetyCategory;
    normalizedLabel: string;
    screenFingerprint: string;
  } | null = null;
  private readonly additiveTapped = new Map<string, number>();

  evaluate(input: SafetyEvaluationInput): SafetyDecision {
    const mode: SafetyMode = input.mode ?? 'auto';
    const allowDestructive = Boolean(input.allowDestructive);
    const confirmMoney = Boolean(input.confirmMoney);
    const fingerprint = input.screenFingerprint?.trim() ?? '';
    const norm = normalizeLabel(input.label);

    const baseCategory = classifyActionRisk(input.label, input.goal);
    // Preserve model-reported destructive warnings unless already classified as higher-risk 'money'.
    const category: SafetyCategory =
      input.modelFlaggedDestructive && baseCategory !== 'money' ? 'destructive' : baseCategory;

    // 1. Duplicate money guard: applies in ALL modes (including 'always').
    if (category === 'money' && this.moneyTappedCount >= 1) {
      return {
        allowed: false,
        category,
        requiresConfirmation: true,
        blockedReason: 'duplicate_money_action',
        message:
          'Blocked duplicate payment/order tap in the same run. Check the phone to verify whether the action completed.',
      };
    }

    // 2. Duplicate irreversible submit on an unchanged screen: applies in ALL modes.
    if (
      (category === 'irreversible_submit' || baseCategory === 'irreversible_submit') &&
      fingerprint &&
      this.lastIrreversible &&
      this.lastIrreversible.normalizedLabel === norm &&
      this.lastIrreversible.screenFingerprint === fingerprint
    ) {
      return {
        allowed: false,
        category,
        requiresConfirmation: true,
        blockedReason: 'duplicate_irreversible_action',
        message:
          `Blocked repeated "${input.label}" tap because the screen has not changed since the last submission.`,
      };
    }

    // 3. Money confirmation rule: in 'ask' and 'auto', money ALWAYS requires confirmMoney: true.
    if (category === 'money' && !confirmMoney) {
      return {
        allowed: false,
        category,
        requiresConfirmation: true,
        blockedReason: 'money_requires_confirmation',
        message: `Monetary action "${input.label}" requires explicit confirmMoney: true in ${mode} mode.`,
      };
    }

    // 4. Mode-specific destructive / irreversible policies.
    if (mode === 'ask') {
      if (category === 'destructive' && !allowDestructive) {
        return {
          allowed: false,
          category,
          requiresConfirmation: true,
          blockedReason: 'destructive_requires_confirmation',
          message: `Destructive action "${input.label}" requires allowDestructive: true in ask mode.`,
        };
      }
      if (category === 'irreversible_submit' && !allowDestructive) {
        return {
          allowed: false,
          category,
          requiresConfirmation: true,
          blockedReason: 'ask_mode_confirmation',
          message: `Action "${input.label}" requires confirmation (allowDestructive: true) in ask mode.`,
        };
      }
    } else if (mode === 'auto') {
      if (category === 'destructive' && !allowDestructive) {
        return {
          allowed: false,
          category,
          requiresConfirmation: true,
          blockedReason: 'destructive_requires_confirmation',
          message: `Destructive action "${input.label}" requires allowDestructive: true.`,
        };
      }
      if (
        category === 'irreversible_submit' &&
        !allowDestructive &&
        !goalRequestsIrreversibleVerb(input.label, input.goal)
      ) {
        return {
          allowed: false,
          category,
          requiresConfirmation: true,
          blockedReason: 'ask_mode_confirmation',
          message: `Action "${input.label}" submits or publishes data not explicitly requested by the goal.`,
        };
      }
    }

    return {
      allowed: true,
      category,
      requiresConfirmation: false,
    };
  }

  recordExecuted(input: { label: string; category: SafetyCategory; screenFingerprint?: string }): void {
    const norm = normalizeLabel(input.label);
    const screenFingerprint = input.screenFingerprint?.trim() ?? '';
    if (input.category === 'money') {
      this.moneyTappedCount += 1;
      this.lastIrreversible = {
        category: input.category,
        normalizedLabel: norm,
        screenFingerprint,
      };
      return;
    }
    if (input.category === 'irreversible_submit' || input.category === 'destructive') {
      this.lastIrreversible = {
        category: input.category,
        normalizedLabel: norm,
        screenFingerprint,
      };
      return;
    }
    if (input.category === 'additive') {
      this.additiveTapped.set(norm, (this.additiveTapped.get(norm) ?? 0) + 1);
    }
  }

  getAdditiveCount(label: string): number {
    return this.additiveTapped.get(normalizeLabel(label)) ?? 0;
  }

  reset(): void {
    this.moneyTappedCount = 0;
    this.lastIrreversible = null;
    this.additiveTapped.clear();
  }
}
