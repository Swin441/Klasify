// ============================================================
// Phase 2B Step 1 — migration 052 static guard.
//
// Reads the actual migration file so the trigger-vocabulary CHECK
// constraints can never drift silently: every existing rule key must
// be preserved in each widened constraint and 'installment_reminder'
// must be admitted. No database is required.
// ============================================================

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/052_installment_automation.sql',
);

const sql = readFileSync(MIGRATION_PATH, 'utf8');

/**
 * Expected vocabulary per widened constraint. Kept explicit so a
 * future edit that drops a value (or adds a value to the wrong
 * constraint) fails loudly.
 */
const EXPECTED: Record<string, string[]> = {
  automation_rules_rule_key_check: [
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result',
    'installment_reminder',
  ],
  automation_follow_ups_trigger_type_check: [
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result',
    'ai_action',
    'installment_reminder',
  ],
  automation_executions_trigger_type_check: [
    'attendance_absent',
    'low_attendance',
    'fee_outstanding',
    'admission_welcome',
    'exam_result',
    'installment_reminder',
  ],
};

function quotedValues(text: string): string[] {
  const out: string[] = [];
  const re = /'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1]);
  return out;
}

/** Extract `ADD CONSTRAINT <name> CHECK (<value list>)` per constraint. */
function constraintValues(sqlText: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const re =
    /ADD CONSTRAINT (automation_[a-z_]+_check)\s+CHECK\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sqlText)) !== null) {
    result[m[1]] = quotedValues(m[2]);
  }
  return result;
}

describe('migration 052 — installment automation vocabulary', () => {
  const constraints = constraintValues(sql);

  it('widens exactly the three trigger-vocabulary constraints', () => {
    expect(Object.keys(constraints).sort()).toEqual(
      Object.keys(EXPECTED).sort(),
    );
  });

  it('preserves every existing rule key and admits installment_reminder', () => {
    for (const [name, expected] of Object.entries(EXPECTED)) {
      const values = constraints[name];
      expect(values, name).toEqual(expected);
      // The vocabulary list must not contain duplicates.
      expect(new Set(values).size, name).toBe(values.length);
    }
  });

  it('guards each widening on the existing constraint name (safe to replay)', () => {
    const guards = sql.match(
      /pg_get_constraintdef\(oid\) LIKE '%installment_reminder%'/g,
    );
    expect(guards).toHaveLength(3);
    expect(sql).toContain("conname = 'automation_rules_rule_key_check'");
    expect(sql).toContain(
      "conname = 'automation_follow_ups_trigger_type_check'",
    );
    expect(sql).toContain(
      "conname = 'automation_executions_trigger_type_check'",
    );
  });
});