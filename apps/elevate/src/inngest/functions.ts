import "server-only";
import { DEFAULT_TIMEZONE, SECONDARY_TIMEZONE, formatInZone } from "@/lib/time";
import { purgeShots, rebuildActivityMinutes, runTrackerOfflineAlerts } from "@/modules/activity/jobs";
import { purgeEvidence, purgeSelfies, rebuildAttendanceDays, runExtraHoursReminders, runHrApprovalSummary, runLeadApprovalReminders, runMissedClockouts, runOverbreakAlerts, runQuietSessionAlerts, runWeeklyExtraHoursNotice } from "@/modules/attendance/jobs";
import { purgeCardUploads, runCardDueReminders } from "@/modules/projects/jobs";
import { purgeSupportFiles, runSupportSweep } from "@/modules/support/jobs";
import { runAckReminders } from "@/modules/announcements/jobs";
import { purgeOrphanContentFiles } from "@/modules/announcements/content-files";
import { listJibbleImportPeople, reportJibbleImport, runJibbleImport, type ImportRun } from "@/modules/jibble/import";
import { runJibbleRetiredWatch } from "@/modules/jibble/retired-watch";
import { processMirrorQueue, purgeJibbleData, runJibbleComparison, runJibbleRepair, runJibbleUnmatchedReport, syncJibblePeople } from "@/modules/jibble/jobs";
import { runCredentialReminders } from "@/modules/credentials/jobs";
import { listLearnCourses } from "@/modules/learn/course-catalog";
import { db } from "@/lib/db";
import { runLearnAssign, runLearnPurge, runLearnReminders, runLearnSync } from "@/modules/learn/jobs";
import { runAnniversaryReminders } from "@/modules/people/anniversary-jobs";
import { cleanupPendingUploads, runExpiryReminders } from "@/modules/documents/jobs";
import { runHolidaySync, runLeaveExpiry } from "@/modules/timeoff/jobs";
import { runLeaveRequestReminders } from "@/modules/timeoff/request-jobs";
import { runDailyDigest } from "@/modules/notifications/digest";
import { flushEmailQueue } from "@/modules/notifications/email-queue";
import { runAutoStop, runAutoStopSweep } from "@/modules/attendance/auto-stop";
import { addDays } from "@/modules/attendance/schedule";
import { todayInZone } from "@/modules/org/service";
import { runRecruitingRetention, sendCandidateEmails } from "@/modules/recruiting/jobs";
import { runPeopleRetention } from "@/modules/people/retention";
import { runEsignReminders, runEsignSealSweep } from "@/modules/signing/jobs";
import { runChecklistReminders, runChecklistSync, runSeparations } from "@/modules/onboarding/jobs";
import { runImportPurge } from "@/modules/imports/jobs";
import { runPipelineFollowUps } from "@/modules/client-pipeline/jobs";
import { runCallsDaily } from "@/modules/calls/jobs";
import { runChatAccessNotices } from "@/modules/chat-access/jobs";
import { runChatChannelSync, runChatDigest } from "@/modules/messages/jobs";
import { runSafevoiceNotify } from "@/modules/safevoice/jobs";
import { runEarlyReviewScheduler, runReviewReminders } from "@/modules/reviews/jobs";
import { runAnalyticsNightly } from "@/modules/analytics/build";
import { runHealthCheck, trackJob as track } from "@/modules/health/service";
import { inngest } from "./client";

// Every job is a thin wrapper around a plain, tested function in its module.

/** Daily at 1:00 AM in the company time zone: expiry reminders at 30 days, 7 days and the day itself. */
export const documentExpiryReminders = inngest.createFunction(
  { id: "document-expiry-reminders", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 1 * * *` } },
  async ({ step }) => step.run("send-reminders", () => track("document-expiry-reminders", () => runExpiryReminders(todayInZone()))),
);

/** Daily at 1:05 AM in the company time zone: certificate expiry reminders at 30 days, 7 days and the end date. */
export const credentialReminders = inngest.createFunction(
  { id: "credential-reminders", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 5 1 * * *` } },
  async ({ step }) => step.run("send-reminders", () => track("credential-reminders", () => runCredentialReminders(todayInZone()))),
);

/** Daily at 1:35 AM: training assignments for each course (new people, renewals, people who left, expired certificates). */
export const learnAssign = inngest.createFunction(
  { id: "learn-assign", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 35 1 * * *` } },
  async ({ step }) =>
    step.run("assign", () =>
      track("learn-assign", async () => {
        // One run per course; each does nothing until its course has a published version.
        const runs = [];
        for (const course of await listLearnCourses(db)) runs.push(await runLearnAssign(todayInZone(), undefined, course.slug));
        return runs;
      }),
    ),
);

/** Daily at 8:50 AM Manila: HIPAA training reminders (30 days, 7 days, the due date) and the weekly overdue notices. */
export const learnRemind = inngest.createFunction(
  { id: "learn-remind", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 50 8 * * *` } },
  async ({ step }) => step.run("remind", () => track("learn-remind", () => runLearnReminders(todayInZone()))),
);

/** Every 30 minutes: certificates earned in Learn are recorded in Certificates. */
export const learnSync = inngest.createFunction(
  { id: "learn-sync", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("sync", () => track("learn-sync", () => runLearnSync())),
);

/** Daily at 3:50 AM: finished sign-in tokens and sessions, and exam answers older than 12 months. */
export const learnPurge = inngest.createFunction(
  { id: "learn-purge", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 50 3 * * *` } },
  async ({ step }) => step.run("purge", () => track("learn-purge", () => runLearnPurge())),
);

/** Daily at 1:25 AM in the company time zone: seven days before a work anniversary, tell Super Admin, HR, recruiters and the person's leads. */
export const anniversaryReminders = inngest.createFunction(
  { id: "anniversary-reminders", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 25 1 * * *` } },
  async ({ step }) => step.run("send-reminders", () => track("anniversary-reminders", () => runAnniversaryReminders(todayInZone()))),
);

/** Daily at 2:00 AM: remove uploads that were started and never finished. */
export const documentPendingCleanup = inngest.createFunction(
  { id: "document-pending-cleanup", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 2 * * *` } },
  async ({ step }) =>
    step.run("cleanup", () =>
      track("document-pending-cleanup", async () => {
        const uploads = await cleanupPendingUploads();
        const content = await purgeOrphanContentFiles();
        return { removed: uploads.removed + content.removed };
      }),
    ),
);

/** Daily at 1:30 AM: acknowledgment reminders (3 days before, the due day, weekly while overdue). */
export const acknowledgmentReminders = inngest.createFunction(
  { id: "acknowledgment-reminders", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 30 1 * * *` } },
  async ({ step }) => step.run("remind", () => track("acknowledgment-reminders", async () => ({ acknowledgments: await runAckReminders(todayInZone()), cardsDue: await runCardDueReminders(todayInZone()) }))),
);

/** Weekdays at 8:00 AM Manila time: queue the daily digest for people with unread notifications. */
export const dailyDigest = inngest.createFunction(
  { id: "daily-digest", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 0 8 * * 1-5` } },
  async ({ step }) => step.run("queue", () => track("daily-digest", () => runDailyDigest(formatInZone(new Date(), SECONDARY_TIMEZONE, "yyyy-MM-dd")))),
);

/** Every 30 minutes: send queued email within the daily budget (acknowledgments first, then digests). */
export const emailSender = inngest.createFunction(
  { id: "email-sender", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("send", () => track("email-sender", () => flushEmailQueue())),
);

/** Daily at 1:15 AM: write off prize days past their expiry and remind people of ones expiring within 7 days. */
export const leaveExpiry = inngest.createFunction(
  { id: "leave-expiry", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 15 1 * * *` } },
  async ({ step }) => step.run("expire", () => track("leave-expiry", () => runLeaveExpiry(todayInZone()))),
);

/** Monthly (1st, 2:00 AM): add the public holidays Nager.Date lists for this year and next that are missing. HR still verifies Philippine days. */
export const holidaySync = inngest.createFunction(
  { id: "holiday-sync", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 2 1 * *` } },
  async ({ step }) => step.run("sync", () => track("holiday-sync", () => runHolidaySync(todayInZone()))),
);

/** Daily at 1:20 AM: remind approvers of requests waiting 2 working days, and send stale lead steps (4 days) to HR. */
export const leaveRequestReminders = inngest.createFunction(
  { id: "leave-request-reminders", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 20 1 * * *` } },
  async ({ step }) => step.run("remind", () => track("leave-request-reminders", () => runLeaveRequestReminders(todayInZone()))),
);

/** Daily at 2:30 AM: rebuild attendance_days from the clock events for the last few days. */
export const attendanceRebuild = inngest.createFunction(
  { id: "attendance-rebuild", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 30 2 * * *` } },
  async ({ step }) => step.run("rebuild", () => track("attendance-rebuild", () => rebuildAttendanceDays())),
);

/** Hourly: tell people and their leads about sessions open for more than 12 hours. */
export const missedClockouts = inngest.createFunction(
  { id: "missed-clockouts", triggers: { cron: "5 * * * *" } },
  async ({ step }) => step.run("check", () => track("missed-clockouts", () => runMissedClockouts())),
);

/**
 * Stops a person's clock when their hours run out. A clock-in, the end of a break or a client switch sends an event: the run waits until the
 * person's limit, checks again (the limit may have moved) and stops the clock. A newer event for the same person replaces the older run.
 * Every 30 minutes the schedule also checks everyone still clocked in, which covers a missed event.
 */
export const autoStop = inngest.createFunction(
  { id: "auto-stop", triggers: [{ event: "attendance/auto-stop.requested" }, { cron: "*/30 * * * *" }], cancelOn: [{ event: "attendance/auto-stop.requested", match: "data.employeeId" }] },
  async ({ event, step }) => {
    const employeeId = (event?.data as { employeeId?: unknown } | undefined)?.employeeId;
    if (typeof employeeId !== "string" || !/^[0-9a-f-]{36}$/i.test(employeeId)) return step.run("sweep", () => track("auto-stop", () => runAutoStopSweep()));
    for (let i = 0; i < 8; i += 1) {
      const result = await step.run(`check-${i}`, () => track("auto-stop", () => runAutoStop(employeeId)));
      if (result.status !== "early") return result;
      await step.sleepUntil(`wait-${i}`, new Date(result.limitMs));
    }
    return { status: "gave-up" };
  },
);

/** Every 10 minutes: tell leads about timed breaks that are still running past their length. */
export const overbreakAlerts = inngest.createFunction(
  { id: "overbreak-alerts", triggers: { cron: "*/10 * * * *" } },
  async ({ step }) => step.run("check", () => track("overbreak-alerts", () => runOverbreakAlerts())),
);

/** Daily at 2:40 AM: delete clock-in selfies after 30 days. */
export const selfiePurge = inngest.createFunction(
  { id: "selfie-purge", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 40 2 * * *` } },
  async ({ step }) => step.run("purge", () => track("selfie-purge", () => purgeSelfies())),
);

/** Daily at 3:00 AM: rebuild yesterday's and today's ELEVATE Tracker activity totals. */
export const trackerRollup = inngest.createFunction(
  { id: "tracker-rollup", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 3 * * *` } },
  async ({ step }) =>
    step.run("rebuild", () =>
      track("tracker-rollup", async () => {
        const today = todayInZone();
        const yesterday = addDays(today, -1);
        const a = await rebuildActivityMinutes(yesterday);
        const b = await rebuildActivityMinutes(today);
        return { people: a.people + b.people };
      }),
    ),
);

/** Daily at 3:10 AM: delete ELEVATE Tracker screenshots after 30 days. */
export const trackerShotPurge = inngest.createFunction(
  { id: "tracker-shot-purge", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 10 3 * * *` } },
  async ({ step }) => step.run("purge", () => track("tracker-shot-purge", () => purgeShots())),
);

/** Every 30 minutes: tell leads when a clocked-in person's tracker has gone quiet. */
export const trackerOfflineAlerts = inngest.createFunction(
  { id: "tracker-offline-alerts", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("check", () => track("tracker-offline-alerts", () => runTrackerOfflineAlerts())),
);

/** Every 30 minutes: tell leads about clocked-in people who have not been seen for 2 hours. */
export const quietSessionAlerts = inngest.createFunction(
  { id: "quiet-session-alerts", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("check", () => track("quiet-session-alerts", () => runQuietSessionAlerts())),
);

/** Daily at 2:50 AM: delete time-claim screenshots 90 days after the decision (and ones never attached). */
export const evidencePurge = inngest.createFunction(
  { id: "evidence-purge", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 50 2 * * *` } },
  async ({ step }) => step.run("purge", () => track("evidence-purge", async () => ({ claims: await purgeEvidence(), support: await purgeSupportFiles(), cards: await purgeCardUploads() }))),
);

/** Every 30 minutes: overdue notices for support tickets, and closing the ones resolved a week ago. */
export const supportSweep = inngest.createFunction(
  { id: "support-sweep", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("sweep", () => track("support-sweep", () => runSupportSweep())),
);

/** Sends waiting clock calls to Jibble: right away when a clock event asks, and every 15 minutes as a safety sweep (retries). */
export const jibbleMirror = inngest.createFunction(
  { id: "jibble-mirror", triggers: [{ event: "jibble/mirror.requested" }, { cron: "*/15 * * * *" }] },
  async ({ step }) => step.run("send", () => track("jibble-mirror", () => processMirrorQueue())),
);

/** Every 30 minutes: bring in the hours of people who clock in Jibble (their time entries become clock events; edits and deletions are followed). */
export const jibbleImport = inngest.createFunction(
  { id: "jibble-import", triggers: [{ event: "jibble/import.requested" }, { cron: "*/30 * * * *" }] },
  async ({ event, step }) => {
    // The event (sent when HR moves many people to the Jibble clock) names who to read and how many days back; the schedule reads everyone for 3 days.
    const data = (event?.data ?? {}) as { employeeIds?: unknown; days?: unknown };
    const requested = Array.isArray(data.employeeIds) ? data.employeeIds.filter((id): id is string => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) : null;
    const days = typeof data.days === "number" ? data.days : undefined;
    const due = await step.run("list", () => listJibbleImportPeople());
    const ids = requested ? due.filter((id) => requested.includes(id)) : due;
    // With nobody to read, the run still checks in: otherwise the job looks as if it never ran.
    if (due.length === 0) await step.run("idle", () => track("jibble-import", async () => ({ people: 0 })));
    // A few people per step, so each step is short and one slow person cannot stop the rest.
    const runs: ImportRun[] = [];
    for (let i = 0; i < ids.length; i += 8) {
      const chunk = ids.slice(i, i + 8);
      runs.push(await step.run(`import-${i / 8}`, () => track("jibble-import", () => runJibbleImport({ employeeIds: chunk, days }))));
    }
    // After the steps, so a later step that worked does not hide an earlier person who failed.
    await step.run("report", () => reportJibbleImport(runs));
    return { people: ids.length };
  },
);

/** The experimental checker targets five minutes; the legacy repair schedule remains every 30 minutes. */
export const jibbleRepair = inngest.createFunction(
  { id: "jibble-repair", triggers: { cron: process.env.JIBBLE_COORDINATION_ENABLED === "true" ? "*/5 * * * *" : "*/30 * * * *" } },
  // Repair puts Jibble right for people it is still on for; the watch stops a running timer for people it was turned off for (it never starts one).
  async ({ step }) => step.run("repair", () => track("jibble-repair", async () => ({ ...(await runJibbleRepair()), watch: await runJibbleRetiredWatch() }))),
);

/** Daily at 3:20 AM: tell HR who clocked in with no Jibble account yesterday (they worked without screenshots). */
export const jibbleUnmatched = inngest.createFunction(
  { id: "jibble-unmatched", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 20 3 * * *` } },
  async ({ step }) => step.run("report", () => track("jibble-unmatched", () => runJibbleUnmatchedReport())),
);

/** Daily at 3:00 AM: match people to Jibble accounts by work email. */
export const jibblePeopleSync = inngest.createFunction(
  { id: "jibble-people-sync", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 3 * * *` } },
  async ({ step }) => step.run("sync", () => track("jibble-people-sync", () => syncJibblePeople())),
);

/** Daily at 3:10 AM (after the 2:30 attendance rebuild): compare yesterday's Jibble totals with ELEVATE's and clean up old totals. */
export const jibbleComparison = inngest.createFunction(
  { id: "jibble-comparison", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 10 3 * * *` } },
  async ({ step }) => {
    const compared = await step.run("compare", () => track("jibble-comparison", () => runJibbleComparison()));
    await step.run("purge", () => purgeJibbleData());
    return compared;
  },
);

/** Hourly: nudge requests for extra hours whose window is about to start and nobody has answered. */
export const extraHoursReminders = inngest.createFunction(
  { id: "extra-hours-reminders", triggers: { cron: "0 * * * *" } },
  async ({ step }) => step.run("remind", () => track("extra-hours-reminders", () => runExtraHoursReminders())),
);

/** Mondays at 8:00 AM Manila: HR gets last week's approved extra hours per client. */
export const extraHoursWeekly = inngest.createFunction(
  { id: "extra-hours-weekly", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 0 8 * * 1` } },
  async ({ step }) => step.run("summarize", () => track("extra-hours-weekly", () => runWeeklyExtraHoursNotice())),
);

/** Mondays at 8:00 AM Manila: remind each lead of unapproved hours from last week. */
export const approvalReminders = inngest.createFunction(
  { id: "approval-reminders", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 0 8 * * 1` } },
  async ({ step }) => step.run("remind", () => track("approval-reminders", () => runLeadApprovalReminders())),
);

/** Wednesdays at 8:00 AM Manila: tell HR who is still holding up last week's hours. */
export const approvalSummary = inngest.createFunction(
  { id: "approval-summary", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 0 8 * * 3` } },
  async ({ step }) => step.run("summarize", () => track("approval-summary", () => runHrApprovalSummary())),
);

/** Hourly: tell HR when a scheduled job has stopped running or a Jibble call has waited too long. */
export const healthCheck = inngest.createFunction(
  { id: "health-check", triggers: { cron: "10 * * * *" } },
  async ({ step }) => step.run("check", () => track("health-check", () => runHealthCheck())),
);

/** Every 30 minutes: send queued applicant emails (received, rejection, interview) under their own daily cap. */
export const candidateEmailSender = inngest.createFunction(
  { id: "candidate-email-sender", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("send", () => track("candidate-email-sender", () => sendCandidateEmails())),
);

/** Daily at 3:30 AM Phoenix: remove personal data of applicants past the retention period (only when HR has switched it on). */
export const recruitingRetention = inngest.createFunction(
  { id: "recruiting-retention", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 30 3 * * *` } },
  async ({ step }) => step.run("purge", () => track("recruiting-retention", () => runRecruitingRetention())),
);

/** Daily at 3:35 AM Phoenix: move separated people's records to the HR-only archive or anonymize them (only when HR has switched it on). */
export const peopleRetention = inngest.createFunction(
  { id: "people-retention", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 35 3 * * *` } },
  async ({ step }) => step.run("retain", () => track("people-retention", () => runPeopleRetention())),
);

/** Daily at 8:30 AM Manila: expire overdue documents and remind people whose turn it is to sign. */
export const esignReminders = inngest.createFunction(
  { id: "esign-reminders", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 30 8 * * *` } },
  async ({ step }) => step.run("remind", () => track("esign-reminders", () => runEsignReminders())),
);

/** Every 30 minutes: seal any document where everyone has signed but sealing did not finish. */
export const esignSealSweep = inngest.createFunction(
  { id: "esign-seal-sweep", triggers: { cron: "*/30 * * * *" } },
  async ({ step }) => step.run("seal", () => track("esign-seal-sweep", () => runEsignSealSweep())),
);

/** Hourly: remove access for people whose last working day has ended in their own time zone. */
export const offboardingSeparations = inngest.createFunction(
  { id: "offboarding-separations", triggers: { cron: "5 * * * *" } },
  async ({ step }) => step.run("separate", () => track("offboarding-separations", () => runSeparations())),
);

/** Every 30 minutes: close checklist tasks that ELEVATE can see are done. */
export const checklistSync = inngest.createFunction(
  { id: "checklist-sync", triggers: { cron: "20 * * * *" } },
  async ({ step }) => step.run("sync", () => track("checklist-sync", () => runChecklistSync())),
);

/** Daily at 8:30 AM Manila: remind owners of checklist tasks that are due or late. */
export const checklistReminders = inngest.createFunction(
  { id: "checklist-reminders", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 30 8 * * *` } },
  async ({ step }) => step.run("remind", () => track("checklist-reminders", () => runChecklistReminders(formatInZone(new Date(), SECONDARY_TIMEZONE, "yyyy-MM-dd")))),
);

/** Daily at 1:45 AM in the company time zone: open the month 3 and month 5 early-engagement reviews that came due. */
export const earlyReviews = inngest.createFunction(
  { id: "early-reviews", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 45 1 * * *` } },
  async ({ step }) => step.run("open", () => track("early-reviews", () => runEarlyReviewScheduler(todayInZone()))),
);

/** Daily at 8:45 AM Manila: remind whoever has the next step on a review that is due or late. */
export const reviewReminders = inngest.createFunction(
  { id: "review-reminders", triggers: { cron: `TZ=${SECONDARY_TIMEZONE} 45 8 * * *` } },
  async ({ step }) => step.run("remind", () => track("review-reminders", () => runReviewReminders(formatInZone(new Date(), SECONDARY_TIMEZONE, "yyyy-MM-dd")))),
);

/** Hourly: tell the designated Safe Voice handlers (in the app, counts and a link only) when there is something new. */
export const safevoiceNotify = inngest.createFunction(
  { id: "safevoice-notify", triggers: { cron: "20 * * * *" } },
  async ({ step }) => step.run("notify", () => track("safevoice-notify", () => runSafevoiceNotify())),
);

/** Daily at 2:50 AM Phoenix (after the 2:30 attendance rebuild): People analytics summaries; the first run backfills a year, later runs heal gaps. */
export const analyticsNightly = inngest.createFunction(
  { id: "analytics-nightly", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 50 2 * * *` } },
  async ({ step }) => step.run("build", () => track("analytics-nightly", () => runAnalyticsNightly())),
);

/** Daily at 3:40 AM in the company time zone: discard import previews nobody committed within 14 days. */
export const importPurge = inngest.createFunction(
  { id: "import-purge", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 40 3 * * *` } },
  async ({ step }) => step.run("purge", () => track("import-purge", () => runImportPurge())),
);

/** Daily at 6:45 AM in the company time zone: client pipeline follow-up reminders (a follow-up date that has come, a contract waited on too long). */
export const clientPipelineFollowUps = inngest.createFunction(
  { id: "client-pipeline-follow-ups", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 45 6 * * *` } },
  async ({ step }) => step.run("remind", () => track("client-pipeline-follow-ups", () => runPipelineFollowUps(todayInZone()))),
);

/** Daily at 3:40 AM Phoenix: bring the automatic team, department and company chat channels in line with ELEVATE's organization. */
export const chatChannelSync = inngest.createFunction(
  { id: "chat-channel-sync", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 40 3 * * *` } },
  async ({ step }) => step.run("sync", () => track("chat-channel-sync", () => runChatChannelSync())),
);

/** Daily at 8:00 AM Phoenix: one lowest-priority email to people with unread chat messages (a count and a link, never the messages). */
export const chatDigest = inngest.createFunction(
  { id: "chat-digest", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 8 * * *` } },
  async ({ step }) => step.run("digest", () => track("chat-digest", () => runChatDigest(todayInZone()))),
);

/** Daily at 3:50 AM Phoenix: end calls nobody is in, and delete call recordings older than 30 days. */
export const callsDaily = inngest.createFunction(
  { id: "calls-daily", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 50 3 * * *` } },
  async ({ step }) => step.run("daily", () => track("calls-daily", () => runCallsDaily())),
);

/** Daily at 4:00 AM Phoenix: tell the people in a chat when HR's approved access to it has ended and was used. */
export const chatAccessNotices = inngest.createFunction(
  { id: "chat-access-notices", triggers: { cron: `TZ=${DEFAULT_TIMEZONE} 0 4 * * *` } },
  async ({ step }) => step.run("notices", () => track("chat-access-notices", () => runChatAccessNotices())),
);

export const functions = [documentExpiryReminders, credentialReminders, learnAssign, learnRemind, learnSync, learnPurge, anniversaryReminders, documentPendingCleanup, acknowledgmentReminders, dailyDigest, emailSender, leaveExpiry, holidaySync, leaveRequestReminders, attendanceRebuild, missedClockouts, overbreakAlerts, autoStop, selfiePurge, trackerRollup, trackerShotPurge, trackerOfflineAlerts, quietSessionAlerts, evidencePurge, supportSweep, jibbleMirror, jibblePeopleSync, jibbleComparison, jibbleImport, jibbleRepair, jibbleUnmatched, extraHoursReminders, extraHoursWeekly, approvalReminders, approvalSummary, healthCheck, candidateEmailSender, recruitingRetention, esignReminders, esignSealSweep, offboardingSeparations, checklistSync, checklistReminders, earlyReviews, reviewReminders, safevoiceNotify, analyticsNightly, importPurge, clientPipelineFollowUps, chatChannelSync, chatDigest, callsDaily, chatAccessNotices];
