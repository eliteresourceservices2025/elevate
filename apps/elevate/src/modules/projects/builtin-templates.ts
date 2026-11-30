import type { LabelTone } from "./rules";
import type { TemplateContent } from "./templates";

// The four ready-made boards (approved by the owner 2026-11-28). They are code, so they cannot be edited in ELEVATE: to change one, make a
// board from it and save that as a new template. Due offsets are calendar days from the key date.

export const BUILTIN_KEYS = ["builtin:client_onboarding", "builtin:policy_rollout", "builtin:hiring_drive", "builtin:offboarding"] as const;
export type BuiltinKey = (typeof BUILTIN_KEYS)[number];

export type BuiltinTemplate = { id: BuiltinKey; name: string; description: string; dateLabel: string; content: TemplateContent };

type Task = [days: number, label: string, title: string, checklist?: string[]];

/** The last column is the done one; every starter task begins in the first. */
function board(columns: string[], labels: [string, LabelTone][], tasks: Task[]): TemplateContent {
  return {
    version: 1,
    columns: columns.map((name, i) => ({ name, isDone: i === columns.length - 1 })),
    labels: labels.map(([name, tone]) => ({ name, tone })),
    cards: tasks.map(([days, label, title, checklist = []]) => ({ title, column: 0, labels: [labels.findIndex(([name]) => name === label)], priority: "normal", dueOffsetDays: days, checklist })),
  };
}

const USUAL = ["To do", "In progress", "Done"];

export const BUILTIN_TEMPLATES: readonly BuiltinTemplate[] = [
  {
    id: "builtin:client_onboarding",
    name: "New client onboarding wave",
    description: "Getting a new client's team ready to start.",
    dateLabel: "First day of the new team",
    content: board(
      ["To do", "In progress", "Waiting on client", "Done"],
      [
        ["Client", "info"],
        ["Hiring", "success"],
        ["Access", "warning"],
        ["Training", "neutral"],
      ],
      [
        [-21, "Client", "Confirm roles, headcount and shift hours with the client", ["Roles and headcount", "Shift hours and time zone", "Start date"]],
        [-14, "Hiring", "Shortlist and confirm contractors/VAs"],
        [-10, "Hiring", "Send offers and collect signatures"],
        [-7, "Access", "Add the client and its projects in ELEVATE"],
        [-5, "Access", "Set schedules and attendance leads"],
        [-5, "Access", "Prepare devices and sign-ins", ["Equipment assigned", "Accounts requested", "Two-step sign-in set up"]],
        [-3, "Training", "Confirm required training is passed", ["HIPAA", "Cybersecurity basics", "Client add-on, if there is one"]],
        [0, "Training", "First-day welcome and walkthrough"],
        [7, "Client", "First-week check-in with the client"],
      ],
    ),
  },
  {
    id: "builtin:policy_rollout",
    name: "Policy rollout",
    description: "Writing, approving and publishing a policy.",
    dateLabel: "Day the policy takes effect",
    content: board(
      ["To do", "In review", "Ready to publish", "Done"],
      [
        ["Writing", "info"],
        ["Approval", "warning"],
        ["Communication", "success"],
      ],
      [
        [-30, "Writing", "Draft the policy"],
        [-21, "Approval", "Review with counsel"],
        [-14, "Approval", "Get executive approval"],
        [-7, "Communication", "Publish the policy in ELEVATE", ["Publish as a new version", "Ask for acknowledgment", "Check who it is for"]],
        [-7, "Communication", "Announce it to the team"],
        [7, "Communication", "Follow up missing acknowledgments"],
        [30, "Writing", "Review how the policy is working"],
      ],
    ),
  },
  {
    id: "builtin:hiring_drive",
    name: "Hiring drive",
    description: "Filling a set of openings by a start date.",
    dateLabel: "Target start date",
    content: board(
      USUAL,
      [
        ["Sourcing", "info"],
        ["Screening", "neutral"],
        ["Interviews", "warning"],
        ["Offer", "success"],
      ],
      [
        [-45, "Sourcing", "Confirm openings and requirements"],
        [-40, "Sourcing", "Post the job in Recruiting", ["Job post written", "Application form checked"]],
        [-38, "Sourcing", "Share the job post"],
        [-28, "Screening", "Screen applications"],
        [-18, "Interviews", "Interview the shortlist", ["Interviewers chosen", "Scorecards ready"]],
        [-10, "Offer", "Send offers"],
        [-3, "Offer", "Mark as hired and start onboarding in ELEVATE"],
      ],
    ),
  },
  {
    id: "builtin:offboarding",
    name: "Offboarding",
    description: "Planning someone's last two weeks.",
    dateLabel: "Last working day",
    content: board(
      USUAL,
      [
        ["Handover", "info"],
        ["Access", "destructive"],
        ["Equipment", "warning"],
        ["Records", "neutral"],
      ],
      [
        [-14, "Records", "Confirm the last working day and tell the lead"],
        [-14, "Records", "Start offboarding in ELEVATE"],
        [-10, "Handover", "Plan the work handover", ["Open tasks listed", "New owner for each", "Notes shared"]],
        [-7, "Handover", "Move direct reports to another lead"],
        [-2, "Records", "Hold the exit interview"],
        [0, "Access", "Remove client and system access", ["Ask the client to remove their access", "Sign out of shared tools", "Remove from group chats"]],
        [0, "Equipment", "Collect equipment"],
        [3, "Records", "Check final hours are approved"],
      ],
    ),
  },
];
