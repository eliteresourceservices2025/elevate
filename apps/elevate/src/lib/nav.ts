import {
  Activity,
  BookOpen,
  Headset,
  LifeBuoy,
  PencilRuler,
  ShieldAlert,
  Bell,
  BarChart3,
  Boxes,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  ShieldCheck,
  FileText,
  LayoutDashboard,
  LogOut,
  MessageSquare,
  Network,
  UserRound,
  PenLine,
  Settings,
  ShieldQuestion,
  SquareKanban,
  Sparkles,
  Star,
  UserPlus,
  FolderSearch,
  Users,
  Camera,
  CheckCheck,
  Award,
  Clock,
  Download,
  History,
  Hourglass,
  GraduationCap,
  ListChecks,
  ListTodo,
  Receipt,
  Handshake,
  UsersRound,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { PAYSLIP_LABELS } from "@/modules/payroll/constants";

/** Shown only to people who hold one of these scopes for the action. Pages and actions still enforce it; this just keeps the menu short. */
export type NavAccess = { action: string; scopes: ("own" | "team" | "all")[] };
/** `access` may list several rules: the item shows when ANY of them holds. */
export type NavItem = { href: string; label: string; icon: LucideIcon; description: string; access?: NavAccess | NavAccess[] };
export type NavGroup = { label: string; items: NavItem[] };

// Placeholder links for every module; each becomes real in its build phase.
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, description: "Your day at a glance." },
      { href: "/messages", label: "Messages", icon: MessageSquare, description: "Chat with your team and groups." },
      { href: "/tasks", label: "My tasks", icon: ListTodo, description: "Tasks assigned to you.", access: { action: "projects.my_tasks", scopes: ["own"] } },
      { href: "/approvals", label: "Approvals", icon: CheckCheck, description: "Requests and hours waiting for your decision.", access: [{ action: "timeoff.approve", scopes: ["all", "team"] }, { action: "attendance.approve_correction", scopes: ["all", "team"] }, { action: "extra_hours.decide", scopes: ["all", "team"] }, { action: "hours.approve", scopes: ["all", "team"] }] },
    ],
  },
  {
    label: "Core HR",
    items: [
      { href: "/people", label: "People", icon: Users, description: "Profiles, employment details and client assignments.", access: { action: "people.browse_directory", scopes: ["all"] } },
      { href: "/people/me", label: "My profile", icon: UserRound, description: "Your own details, documents and requests." },
      { href: "/my-data", label: "My data", icon: ShieldCheck, description: "What ELEVATE holds about you, downloads and privacy requests." },
      { href: "/my-pay", label: PAYSLIP_LABELS.pageTitle, icon: Wallet, description: "Your contractor payment statements, once the pay run they belong to is paid.", access: { action: "payroll.view_own", scopes: ["own"] } },
      { href: "/org-chart", label: "Org chart", icon: Network, description: "Departments, teams and reporting lines." },
      { href: "/documents", label: "Documents", icon: FileText, description: "Per-person files and company policies." },
      { href: "/announcements", label: "Announcements", icon: Bell, description: "Company posts and policy acknowledgments." },
    ],
  },
  {
    label: "Time and attendance",
    items: [
      { href: "/time-off", label: "Time off", icon: CalendarDays, description: "Prize days off and holiday calendars." },
      { href: "/attendance", label: "Attendance", icon: Clock, description: "Time clock, lates, absences and hours export." },
      { href: "/extra-hours", label: "Extra hours", icon: Hourglass, description: "Ask for extra hours, confirm the client's requests and decide them." },
      { href: "/make-up-hours", label: "Make-up hours", icon: History, description: "Make up missed hours in another window, with your lead's approval." },
      { href: "/team-attendance", label: "Team attendance", icon: UsersRound, description: "Who is clocked in, flags and end-of-day reports.", access: { action: "attendance.view", scopes: ["all", "team"] } },
      { href: "/activity", label: "Activity", icon: Activity, description: "Who is working right now and what the ELEVATE Tracker App recorded.", access: { action: "activity.view", scopes: ["all", "team"] } },
      { href: "/tracker/download", label: "ELEVATE Tracker App", icon: Download, description: "Download the app, add your computer and see what changed in each version." },
      { href: "/hours-review", label: "Hours review", icon: ListChecks, description: "Approve weekly hours for payroll.", access: { action: "hours.approve", scopes: ["all", "team"] } },
      { href: "/schedules", label: "Schedules", icon: CalendarClock, description: "Shifts in the client's time zone and Manila time." },
      { href: "/clock-sources", label: "Clock sources", icon: Camera, description: "Where each person's hours come from, and the move away from Jibble.", access: { action: "jibble.manage", scopes: ["all", "team", "own"] } },
    ],
  },
  {
    label: "Talent",
    items: [
      { href: "/recruiting", label: "Recruiting", icon: UserPlus, description: "Job openings, pipeline and interviews.", access: { action: "recruiting.summary", scopes: ["all", "team"] } },
      { href: "/recruiting/applicants", label: "Applicants", icon: Users, description: "Everyone who applied, across all jobs, with search and filters.", access: { action: "recruiting.view", scopes: ["all", "team"] } },
      { href: "/talent-pool", label: "Applicant pool", icon: FolderSearch, description: "People ready to put forward to clients, sorted into folders.", access: { action: "pool.view", scopes: ["all"] } },
      { href: "/talent-pool/interviews", label: "Pool interviews", icon: CalendarClock, description: "The day's interviews and system checks for people in the applicant pool.", access: { action: "pool.view", scopes: ["all"] } },
      { href: "/onboarding", label: "Onboarding", icon: ClipboardCheck, description: "New-hire checklists and tasks." },
      { href: "/offboarding", label: "Offboarding", icon: LogOut, description: "Clearance, asset return and access removal." },
      { href: "/signing", label: "Signing", icon: PenLine, description: "ELEVATE Sign: contracts and policy signatures." },
    ],
  },
  {
    label: "Engagement",
    items: [
      { href: "/reviews", label: "Reviews", icon: Star, description: "Review cycles, early-engagement reviews and goals." },
      { href: "/credentials", label: "Certificates", icon: Award, description: "Training certificates that expire, such as HIPAA, with reminders.", access: { action: "credentials.view", scopes: ["all", "team", "own"] } },
      { href: "/assets", label: "Assets", icon: Boxes, description: "Equipment inventory and assignments.", access: { action: "assets.view", scopes: ["all", "team", "own"] } },
      { href: "/analytics", label: "Analytics", icon: BarChart3, description: "Headcount, turnover, attendance and hiring.", access: [{ action: "analytics.view", scopes: ["all", "team"] }, { action: "analytics.view_hiring", scopes: ["all"] }] },
      { href: "/safe-voice-cases", label: "Safe Voice cases", icon: ShieldQuestion, description: "Anonymous report handling (designated handlers only; Executives see counts).", access: [{ action: "safevoice.handle", scopes: ["all"] }, { action: "safevoice.view_counts", scopes: ["all"] }] },
    ],
  },
  {
    label: "Learning",
    items: [
      { href: "/help", label: "Help center", icon: BookOpen, description: "Step-by-step guides with pictures and videos on how to use ELEVATE." },
      { href: "/whats-new", label: "What's new", icon: Sparkles, description: "Every ELEVATE release, with its version and what changed." },
      { href: "/learn", label: "My training", icon: GraduationCap, description: "Your assigned training (HIPAA, Cybersecurity basics), exams and certificates (opens ELEVATE Learn)." },
      { href: "/course-studio", label: "Course studio", icon: PencilRuler, description: "Read and edit the training courses and exam questions, and publish new versions.", access: { action: "learn.manage_content", scopes: ["all"] } },
      { href: "/training", label: "Training status", icon: ClipboardCheck, description: "Who has passed each course (HIPAA, Cybersecurity basics), who is not yet, and who is overdue.", access: { action: "learn.view_status", scopes: ["all", "team"] } },
    ],
  },
  {
    label: "Admin",
    items: [
      { href: "/payroll", label: "Payroll", icon: Wallet, description: "Pay runs, rates and settings for the people chosen to run payroll.", access: { action: "payroll.view", scopes: ["all"] } },
      { href: "/invoices", label: "Invoices", icon: Receipt, description: "Bill each client for the client payroll hours of a pay run, and set billing rates.", access: { action: "invoices.view", scopes: ["all"] } },
      { href: "/client-pipeline", label: "Client pipeline", icon: Handshake, description: "Prospective and current clients, where each VA deal stands, and follow-ups.", access: { action: "clientpipeline.view", scopes: ["all"] } },
      { href: "/settings", label: "Settings", icon: Settings, description: "Roles, policies, templates, time zones and audit log." },
    ],
  },
  {
    label: "Speak up",
    items: [
      { href: "/incidents", label: "Privacy incidents", icon: ShieldAlert, description: "Report a privacy or security mistake or worry; the privacy team handles reports here." },
      { href: "/projects", label: "Projects", icon: SquareKanban, description: "Boards and tasks for internal staff.", access: { action: "projects.use", scopes: ["all"] } },
      { href: "/support", label: "Support", icon: LifeBuoy, description: "Something not working, or a problem with your hours? Send a ticket." },
      { href: "/support-desk", label: "Support desk", icon: Headset, description: "Answer the tickets that come to you.", access: [{ action: "support.handle", scopes: ["team", "all"] }, { action: "support.handle_desk", scopes: ["all"] }] },
    ],
  },
];

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);
