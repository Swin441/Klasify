import { describe, expect, it } from 'vitest';
// The history row type is owned by the service wire contract.
import type { AttendanceHistoryRow } from './service';
import {
  attendancePercentage,
  buildSavePayload,
  markAllPresent,
  normalizeStatus,
  sortHistoryDesc,
  summarizeHistory,
  summarizeRoster,
  type RosterEntry,
} from './ui';

function entry(id: string, status: RosterEntry['status']): RosterEntry {
  return { admissionId: id, displayName: id, subtitle: '', status, pending: false };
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

describe('summarizeHistory', () => {
  const row = (
    status: AttendanceHistoryRow['status'],
    date = '2026-01-01',
  ): AttendanceHistoryRow => ({
    session_date: date,
    status,
    marked_at: `${date}T10:00:00Z`,
  });

  it('counts each status across mixed records', () => {
    expect(
      summarizeHistory([
        row('present'),
        row('absent'),
        row('late'),
        row('present', '2026-01-02'),
      ]),
    ).toEqual({ total: 4, present: 2, absent: 1, late: 1 });
  });

  it('returns all zeros for an empty history', () => {
    expect(summarizeHistory([])).toEqual({
      total: 0,
      present: 0,
      absent: 0,
      late: 0,
    });
  });
});

describe('attendancePercentage', () => {
  it('counts Late as attended ((present + late) / total)', () => {
    expect(attendancePercentage({ total: 4, present: 2, absent: 1, late: 1 })).toBe(
      75,
    );
  });

  it('rounds to the nearest whole percent', () => {
    expect(attendancePercentage({ total: 3, present: 2, absent: 1, late: 0 })).toBe(
      67,
    );
  });

  it('never divides by zero when no sessions exist', () => {
    expect(attendancePercentage({ total: 0, present: 0, absent: 0, late: 0 })).toBeNull();
  });

  it('yields 0 when every session was missed', () => {
    expect(attendancePercentage({ total: 2, present: 0, absent: 2, late: 0 })).toBe(0);
  });
});

describe('sortHistoryDesc', () => {
  const row = (status: AttendanceHistoryRow['status'], date: string): AttendanceHistoryRow => ({
    session_date: date,
    status,
    marked_at: `${date}T10:00:00Z`,
  });

  it('orders newest sessions first without mutating the input', () => {
    const rows = [
      row('present', '2026-01-01'),
      row('absent', '2026-02-01'),
      row('late', '2026-01-15'),
    ];
    const sorted = sortHistoryDesc(rows);
    expect(sorted.map((r) => r.session_date)).toEqual([
      '2026-02-01',
      '2026-01-15',
      '2026-01-01',
    ]);
    expect(sorted).not.toBe(rows);
    expect(rows[0]?.session_date).toBe('2026-01-01');
  });

  it('keeps empty and single-item histories intact', () => {
    expect(sortHistoryDesc([])).toEqual([]);
    const single = [row('late', '2026-03-01')];
    expect(sortHistoryDesc(single).map((r) => r.session_date)).toEqual(['2026-03-01']);
  });
});
