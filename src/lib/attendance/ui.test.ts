import { describe, expect, it } from 'vitest';
import {
  buildSavePayload,
  markAllPresent,
  normalizeStatus,
  summarizeRoster,
  type RosterEntry,
} from './ui';

function entry(id: string, status: RosterEntry['status']): RosterEntry {
  return { admissionId: id, displayName: id, subtitle: '', status };
}

describe('normalizeStatus', () => {
  it('passes through the three valid statuses', () => {
    expect(normalizeStatus('present')).toBe('present');
    expect(normalizeStatus('absent')).toBe('absent');
    expect(normalizeStatus('late')).toBe('late');
  });

  it('falls back to present for missing or unrecognised values', () => {
    expect(normalizeStatus(undefined)).toBe('present');
    expect(normalizeStatus(null)).toBe('present');
    expect(normalizeStatus('')).toBe('present');
    expect(normalizeStatus('PRESENT')).toBe('present');
    expect(normalizeStatus(42)).toBe('present');
  });
});

describe('markAllPresent', () => {
  it('returns a new array with every status set to present', () => {
    const rows = [entry('a', 'absent'), entry('b', 'late')];
    const result = markAllPresent(rows);
    expect(result.map((r) => r.status)).toEqual(['present', 'present']);
    expect(result).not.toBe(rows);
    expect(rows[0]?.status).toBe('absent'); // input untouched
  });

  it('handles an empty roster', () => {
    expect(markAllPresent([])).toEqual([]);
  });
});

describe('summarizeRoster', () => {
  it('counts each status', () => {
    const rows = [
      entry('a', 'present'),
      entry('b', 'present'),
      entry('c', 'absent'),
      entry('d', 'late'),
    ];
    expect(summarizeRoster(rows)).toEqual({
      total: 4,
      present: 2,
      absent: 1,
      late: 1,
    });
  });

  it('treats unrecognised statuses as present and handles empty rosters', () => {
    expect(summarizeRoster([entry('a', 'nope' as RosterEntry['status'])])).toEqual({
      total: 1,
      present: 1,
      absent: 0,
      late: 0,
    });
    expect(summarizeRoster([])).toEqual({
      total: 0,
      present: 0,
      absent: 0,
      late: 0,
    });
  });
});

describe('buildSavePayload', () => {
  it('maps entries to the POST /session records shape', () => {
    const rows = [entry('adm-1', 'present'), entry('adm-2', 'absent')];
    expect(buildSavePayload(rows)).toEqual([
      { admission_id: 'adm-1', status: 'present' },
      { admission_id: 'adm-2', status: 'absent' },
    ]);
  });
});
