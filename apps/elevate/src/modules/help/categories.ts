// The Help center's categories, in the order they are shown. An article's `category` must be one of these slugs.
export const HELP_CATEGORIES = [
  { slug: "getting-started", title: "Getting started", description: "Sign in, find your way around and get help." },
  { slug: "people", title: "People and invitations", description: "Invite people, set roles and keep profiles up to date." },
  { slug: "onboarding", title: "Onboarding and offboarding", description: "Bring new people in and close out people who leave." },
  { slug: "recruiting", title: "Recruiting and hiring", description: "Job ads, applications, interviews and offers." },
  { slug: "attendance", title: "Time and attendance", description: "The time clock, hours review, corrections and extra hours." },
  { slug: "time-off", title: "Time off and schedules", description: "Prize days off, requests and shift schedules." },
  { slug: "documents", title: "Documents and signing", description: "Files, folders, policies and ELEVATE Sign." },
  { slug: "projects", title: "Projects and tasks", description: "Boards for internal staff, and the tasks assigned to you." },
  { slug: "clients", title: "Clients and VA requests", description: "The client pipeline: clients, what each one needs, and where each deal stands." },
  { slug: "reports", title: "Reports and analytics", description: "Headcount, attendance and hiring numbers." },
  { slug: "settings", title: "Settings and support", description: "Roles and access, support requests and privacy incident reports." },
  { slug: "payroll", title: "Payroll and payment statements", description: "Prepare and approve pay runs (people chosen for payroll) and read your own contractor payment statements." },
  // For everyone: what a person does for themselves
  { slug: "my-time", title: "Your time and clock", description: "Clock in and out, corrections, extra hours, time off and your schedule." },
  { slug: "my-profile", title: "Your profile and documents", description: "Your details, your files, your onboarding checklist and what you read and acknowledge." },
  { slug: "growth", title: "Training and growth", description: "Your training, certificates, equipment, reviews and goals." },
  { slug: "speaking-up", title: "Privacy and speaking up", description: "See what ELEVATE holds about you, report a concern, or report something anonymously." },
] as const;

export type HelpCategorySlug = (typeof HELP_CATEGORIES)[number]["slug"];

export const HELP_CATEGORY_SLUGS = HELP_CATEGORIES.map((c) => c.slug) as [HelpCategorySlug, ...HelpCategorySlug[]];

export function helpCategory(slug: string) {
  return HELP_CATEGORIES.find((c) => c.slug === slug) ?? null;
}
