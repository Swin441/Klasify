import {
  Bell,
  Bot,
  BookOpen,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  ClipboardList,
  Gauge,
  GitBranch,
  GraduationCap,
  ListChecks,
  MessageSquare,
  Radio,
  Receipt,
  Settings,
  Sparkles,
  UserRound,
  Users,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";

// ============================================================
// Klasify navigation registry — single source of truth for the
// institute-first information architecture (Phase 1).
//
// Both the Sidebar (grouped sections) and the Header (page title)
// render from this registry, so a route's label only ever lives in
// one place. Labels are translation keys in the `Sidebar` namespace
// of messages/en.json + messages/ko.json.
//
// PHASE 1 NOTE: hrefs intentionally keep their legacy physical paths
// (/coaching-catalog/*, /follow-up-queue, /pipelines, …) — this phase
// re-homes navigation, it does not rename routes. The legacy CRM
// dashboard (/dashboard) is deliberately absent from the groups; it
// stays reachable by URL and gets its title via LEGACY_TITLE_KEYS in
// getPageTitleKey().
// ============================================================

export interface NavItem {
  href: string;
  /** Translation key (Sidebar namespace). */
  labelKey: string;
  icon: LucideIcon;
  /**
   * When true, the nav row renders a small "Beta" chip after the label.
   * Purely informational — doesn't affect routing or access.
   */
  beta?: boolean;
  /**
   * Placeholder for a roadmap module: rendered muted and non-clickable
   * with a "Planned" chip, so the information architecture is visible
   * without advertising a dead link. Used for Fees & Payments, which
   * has no standalone page yet (fee/payment access today lives on the
   * student profile drawer).
   */
  planned?: boolean;
}

export interface NavGroup {
  /** Translation key (Sidebar namespace). */
  titleKey: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    titleKey: "groupOverview",
    items: [{ href: "/overview", labelKey: "overview", icon: Gauge }],
  },
  {
    titleKey: "groupAcademics",
    items: [
      { href: "/coaching-catalog/courses", labelKey: "courses", icon: BookOpen },
      { href: "/coaching-catalog/batches", labelKey: "batches", icon: Users },
      { href: "/schedule", labelKey: "timetable", icon: CalendarRange },
      { href: "/exams", labelKey: "examsResults", icon: ClipboardList },
    ],
  },
  {
    titleKey: "groupPeople",
    items: [
      { href: "/students", labelKey: "students", icon: UserRound },
      { href: "/admissions", labelKey: "admissions", icon: GraduationCap },
      { href: "/contacts", labelKey: "enquiriesPeople", icon: Users },
      // Legacy CRM kanban, retained for now as the enquiry pipeline.
      // Phase 4 re-parents it fully onto admissions.
      { href: "/pipelines", labelKey: "enquiryPipeline", icon: GitBranch },
    ],
  },
  {
    titleKey: "groupOperations",
    items: [
      { href: "/attendance", labelKey: "attendance", icon: CalendarCheck },
      // Counsellor follow-up queue — calls, WhatsApp, counselling,
      // admission and fee follow-ups (migration 040).
      { href: "/follow-ups", labelKey: "followUps", icon: CalendarClock },
      // The automation-created per-student queue that /automation-settings
      // rules write into — kept visible so the automation output is
      // always reachable.
      { href: "/follow-up-queue", labelKey: "smartFollowUps", icon: ListChecks },
    ],
  },
  {
    titleKey: "groupFinance",
    items: [
      // No standalone page yet — keep existing access paths (student
      // profile → fees/payments). Communicated as "Planned" (Phase 5).
      { href: "/fees", labelKey: "feesPayments", icon: Receipt, planned: true },
    ],
  },
  {
    titleKey: "groupCommunication",
    items: [
      // WhatsApp is a channel inside Klasify, not the product — it
      // lives here, under Communication, never at the top of the nav.
      { href: "/inbox", labelKey: "whatsappInbox", icon: MessageSquare },
      { href: "/broadcasts", labelKey: "campaigns", icon: Radio },
      { href: "/notifications", labelKey: "notifications", icon: Bell },
    ],
  },
  {
    titleKey: "groupAutomationAi",
    items: [
      // Institute automation rules (fixed high-value triggers).
      { href: "/automation-settings", labelKey: "automation", icon: Sparkles },
      // Legacy CRM message automations + flows — kept reachable under
      // Automation & AI so existing functionality isn't orphaned.
      { href: "/automations", labelKey: "messageAutomations", icon: Zap },
      { href: "/flows", labelKey: "flows", icon: Workflow, beta: true },
      { href: "/agents", labelKey: "aiAssistant", icon: Bot },
      { href: "/copilot", labelKey: "aiCopilot", icon: Sparkles, beta: true },
    ],
  },
  {
    titleKey: "groupSettings",
    items: [{ href: "/settings", labelKey: "settings", icon: Settings }],
  },
];

/**
 * Title keys for routes that are no longer in the main navigation but
 * remain reachable (compatibility routes). Consulted by
 * `getPageTitleKey` so the header still shows the right title on them.
 */
export const LEGACY_TITLE_KEYS: Record<string, string> = {
  "/dashboard": "dashboard",
  "/coaching-catalog": "courses",
};

/**
 * Resolve the Sidebar-namespace label key for the current pathname.
 * Longest match wins (exact or prefix). Falls back to the product
 * home ("overview").
 */
export function getPageTitleKey(pathname: string): string {
  const candidates: Array<[string, string]> = [];

  for (const [href, key] of Object.entries(LEGACY_TITLE_KEYS)) {
    candidates.push([href, key]);
  }
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.planned) continue;
      candidates.push([item.href, item.labelKey]);
    }
  }

  let bestLength = 0;
  let bestKey = "overview";
  for (const [href, key] of candidates) {
    if (
      (pathname === href || pathname.startsWith(href)) &&
      href.length > bestLength
    ) {
      bestLength = href.length;
      bestKey = key;
    }
  }

  return bestKey;
}