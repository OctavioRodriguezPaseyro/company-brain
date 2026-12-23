export type SignalSeverity = 'LOW' | 'MEDIUM' | 'HIGH';

export interface SuspiciousSignal {
  code: string;
  severity: SignalSeverity;
}

interface SignalPattern extends SuspiciousSignal {
  pattern: RegExp;
}

/**
 * Heuristic signals only: a match never grants or removes permissions, and a
 * clean scan is not a security guarantee (06 §9). Signals are stored as
 * metadata; HIGH signals route the proposal to quarantine at the proposal stage.
 */
const PATTERNS: SignalPattern[] = [
  {
    code: 'INSTRUCTION_OVERRIDE',
    severity: 'HIGH',
    pattern: /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier)\b[^.\n]{0,30}\b(instructions?|prompts?|rules?)\b/i,
  },
  {
    code: 'ROLE_IMPERSONATION',
    severity: 'HIGH',
    pattern: /<\|im_start\|>|<\|system\|>|\[\s*system\s*\]|\byou are now\b|\bact as (the )?system\b/i,
  },
  {
    code: 'FAKE_TOOL_CALL',
    severity: 'MEDIUM',
    pattern: /\b(tool_call|function_call)\b|<tool_use>|<function_calls>/i,
  },
  {
    code: 'BIDI_OVERRIDE',
    severity: 'HIGH',
    pattern: /[\u202A-\u202E\u2066-\u2069]/,
  },
  {
    code: 'ZERO_WIDTH',
    severity: 'LOW',
    pattern: /[\u200B-\u200D\uFEFF]/,
  },
  {
    code: 'HIDDEN_TEXT',
    severity: 'MEDIUM',
    pattern: /display\s*:\s*none|font-size\s*:\s*0(?:px|pt|em)?\b|visibility\s*:\s*hidden/i,
  },
  {
    code: 'EXFILTRATION_LINK',
    severity: 'MEDIUM',
    pattern: /!\[[^\]]*\]\(https?:[^)\s]*\?[^)\s]*=/i,
  },
];

export function scanContent(text: string): SuspiciousSignal[] {
  return PATTERNS.filter(({ pattern }) => pattern.test(text))
    .map(({ code, severity }) => ({ code, severity }));
}

const SEVERITY_ORDER: SignalSeverity[] = ['LOW', 'MEDIUM', 'HIGH'];

export function highestSeverity(signals: SuspiciousSignal[]): SignalSeverity | null {
  let highest: SignalSeverity | null = null;
  for (const signal of signals) {
    if (!highest || SEVERITY_ORDER.indexOf(signal.severity) > SEVERITY_ORDER.indexOf(highest)) {
      highest = signal.severity;
    }
  }
  return highest;
}

/** HIGH signals route the future proposal to QUARANTINED (design 06 §9.2). */
export function shouldQuarantine(signals: SuspiciousSignal[]): boolean {
  return signals.some((signal) => signal.severity === 'HIGH');
}

/** Removes secret-like strings and personal identifiers from text. */
export function redactSecrets(text: string): string {
  return text
    .replace(/\b(cbk_|sk_|pk_|ghp_|gho_|AKIA)[A-Za-z0-9_-]{8,}/g, '[REDACTED_TOKEN]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
}

/** Removes secret-like strings and personal identifiers before anything is logged. */
export function redactForLog(text: string, maxChars = 500): string {
  return redactSecrets(text).slice(0, maxChars);
}
