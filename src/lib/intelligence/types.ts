// ============================================================
// Institute Intelligence — Phase 11 types.
//
// The single wire contract shared by:
//   - src/lib/intelligence/service.ts  (builds it),
//   - GET /api/intelligence/overview   (serialises it),
//   - src/app/(dashboard)/overview     (renders it).
//
// Design rules baked into these shapes:
//   - TIME SCOPE IS EXPLICIT. Every field is either a CURRENT-STATE
//     metric (active students, outstanding balances, pending
//     follow-ups) or a PERIOD metric scoped to `period`
//     (collected-in-range, attendance in range, new admissions).
//     Nothing in between — the UI labels each card accordingly and
//     the two scopes are never mixed silently.
//   - PERCENTAGES ARE NULLABLE. A missing denominator (no sessions,
//     no fees due, no results) yields `null`, never a fake 0%.
//   - NO RAW ROWS. Lists are bounded, pre-formatted snapshots sized
//     for the dashboard (recent payments <= 8, recent exams <= 5,
//     attention students <= 8, activity <= 12).
// ============================================================

/** How urgent an attention issue is. Higher = more urgent. */
export type AttentionSeverity = 'high' | 'medium' | 'low'

/**
 * One prioritised operational problem. Deterministic: produced by
 * transparent rules in src/lib/intelligence/service.ts, sorted by
 * sortAttentionIssues() in ./ui.
 */
export interface AttentionIssue {
  /** Stable machine id, e.g. 'low_attendance'. Never translated. */
  key: string
  severity: AttentionSeverity
  /** Short human title, e.g. 'Low attendance'. */
  title: string
  /** One-line explanation including the decisive numbers. */
  description: string
  /** How many students/items the issue covers. */
  count: number
  /** Deep link into the EXISTING workflow that resolves it. */
  href: string
}

/** Selected reporting window. Boundaries are ISO timestamps. */
export interface IntelligencePeriod {
  /** Inclusive window start (UTC midnight of the first day). */
  start: string
  /** Snapshot moment (the request time). */
  end: string
  /** Human label, e.g. 'Last 30 days'. */
  label: string
  /** Canonical range length in days (7 | 30 | 90). */
  days: number
}

/** One day bucket of attendance marks. Zero-filled across the period. */
export interface AttendanceDailyPoint {
  /** Local calendar day key YYYY-MM-DD (the session date column). */
  date: string
  present: number
  late: number
  absent: number
}

/** One day bucket of money received. Zero-filled across the period. */
export interface CollectionsDailyPoint {
  date: string
  /** Sum of payments whose payment_date falls on this day. */
  amount: number
}

/** A recently received payment, pre-hydrated for display. */
export interface RecentPaymentItem {
  id: string
  admissionId: string
  studentName: string | null
  amount: number
  /** DATE column value (YYYY-MM-DD). */
  paymentDate: string
  method: string
}

/** A student carrying a balance, ranked for the attention tables. */
export interface OutstandingStudentItem {
  admissionId: string
  studentName: string | null
  batchName: string | null
  outstanding: number
  paymentStatus: 'pending' | 'partial' | 'paid'
}


/** A student flagged by a deterministic per-student rule. */
export interface AttentionStudentItem {
  admissionId: string
  studentName: string | null
  batchName: string | null
  issue: 'low_attendance' | 'fee_outstanding'
  severity: AttentionSeverity
  /** low_attendance only: whole-number percentage in the period. */
  attendancePercentage?: number
  /** fee_outstanding only: remaining balance (major units). */
  outstandingAmount?: number
}

/** One recently conducted exam event. */
export interface RecentExamItem {
  id: string
  name: string
  examDate: string
  status: string
  batchName: string | null
}

/** One merged institute-level activity feed row. */
export interface IntelligenceActivityItem {
  id: string
  kind: 'admission' | 'payment' | 'exam' | 'followup'
  text: string
  /** Sort key (ISO timestamp). */
  at: string
  href: string
}

/** The full snapshot returned by GET /api/intelligence/overview. */
export interface InstituteOverview {
  period: IntelligencePeriod
  /** When the snapshot was built (ISO). */
  generatedAt: string
  /** Phase 14: today's scheduled-class counts (operational awareness). */
  todaySchedule: {
    /** Local calendar day key YYYY-MM-DD the counts refer to. */
    date: string
    total: number
    scheduled: number
    completed: number
    cancelled: number
  }

  students: {
    /** Current admitted students (lifetime state, not period-bound). */
    active: number
    /** Current cancelled admissions — visible context, not hidden. */
    cancelled: number
    /** Admissions dated inside the selected period. */
    newInRange: number
    /** Active students failing the low-attendance rule (see service). */
    lowAttendance: number
    /**
     * Active students whose batch held sessions in the period but who
     * have zero marks in it — silently drifting away.
     */
    noActivity: number
  }

  attendance: {
    /** (present + late) / total, null when nothing was marked in range. */
    percentage: number | null
    present: number
    late: number
    absent: number
    total: number
    /** Zero-filled per-day buckets spanning the period. */
    daily: AttendanceDailyPoint[]
  }

  fees: {
    /** SUM(total_fee) over ACTIVE admissions (current state). */
    expectedTotal: number
    /** SUM(amount_paid) over ACTIVE admissions (current state). */
    collectedTotal: number
    /** expectedTotal - collectedTotal, clamped >= 0 (current state). */
    outstanding: number
    /** collectedTotal / expectedTotal %, null when expectedTotal = 0. */
    collectionRate: number | null
    /** SUM(payments.amount) with payment_date inside the period. */
    collectedInRange: number
    /** Zero-filled per-day receipt buckets spanning the period. */
    daily: CollectionsDailyPoint[]
    /** Newest receipts in the period, newest first (<= 8). */
    recentPayments: RecentPaymentItem[]
    /** Active students with a balance, largest first (<= 5). */
    outstandingStudents: OutstandingStudentItem[]
  }

  exams: {
    /** Exam events dated inside the period. */
    conducted: number
    /** Results recorded for those events. */
    resultsRecorded: number
    /** Absent results among them. */
    absentCount: number
    /**
     * Mean of per-student percentages (absent and zero-maximum
     * results excluded), null when nothing is measurable.
     */
    averagePercentage: number | null
    /** Newest events in the period (<= 5). */
    recent: RecentExamItem[]
  }

  followUps: {
    /** Open work right now (current state). */
    pending: number
    /** Pending with due_at in the past (current state). */
    overdue: number
    /** Follow-ups completed inside the period. */
    completedInRange: number
    /** Pending items whose optional WhatsApp send FAILED. */
    failedSends: number
    /** automation_executions rows marked failed inside the period. */
    failedExecutionsInRange: number
  }

  attention: AttentionIssue[]
  /** Compact per-student attention list for the bottom table. */
  attentionStudents: AttentionStudentItem[]
  activity: IntelligenceActivityItem[]
}
