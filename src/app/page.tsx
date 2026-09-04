import { redirect } from 'next/navigation'

// Product home is the institute overview (Phase 1). The legacy CRM
// dashboard (/dashboard) remains available as a compatibility route.
export default function RootPage() {
  redirect('/overview')
}
