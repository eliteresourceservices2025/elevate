---
title: Clock sources and turning Jibble off
summary: Turn Jibble off for people on the ELEVATE clock, tick the phase-out checklist and clean up what Jibble left behind.
category: attendance
audience: super_admin, hr_admin, team_lead
order: 6
updated: 2026-12-11
---

ELEVATE is the time clock and the only source of hours. Jibble is being phased out. A person who uses the ELEVATE clock should not use Jibble at all: once Jibble is **turned off** for them, ELEVATE never clocks them in or out of Jibble, never puts them back in after they stop it, and no longer flags their days against Jibble.

# Open the page

Click **Clock sources** in the left menu. It has four tabs: **Phase-out**, **Cleanup**, **Hours from Jibble** and **Connection and calls**.

![The Clock sources page, Phase-out tab: how many people are on each clock, the Turn Jibble off button and each person's status.](help:check-the-jibble-link/01-jibble.png)

# Phase-out

The four boxes at the top show how many people are on the Jibble clock, how many are on the ELEVATE clock but not turned off yet, how many are turned off, and how many are fully done.

1. If you see **Jibble is not turned off yet for N people**, click **Turn Jibble off** and confirm. If a Jibble timer is still running, ELEVATE stops it. Do this once for the people moved earlier. People you move to the ELEVATE clock from now on are turned off at the same time, and they get a notice to close and uninstall Jibble.
2. ELEVATE cannot switch off Jibble's own app. Its desktop app can clock someone in when it opens or when the computer wakes. For each person, **remove them in Jibble** (you can add them back later), ask them to **uninstall the app**, and tick **Removed in Jibble** and **App uninstalled** in their row. The status then reads **Done**.
3. If someone is still active in Jibble after it was turned off, HR gets one alert a day with a count. ELEVATE stops a running timer, but only removing the person in Jibble stops it for good.

Moving someone to the Jibble clock turns Jibble back on for them. Moving them to the ELEVATE clock first reads their last 3 days from Jibble so no time is lost. If they are still clocked in, use **Close session and switch**.

# Cleanup

The **Cleanup** tab lists people Jibble was turned off for who still have something wrong:

- **Open session.** A session open for more than 12 hours needs a real stop time, so click **Fix in Hours review**.
- **Jibble time after the switch.** Type a reason and click **Remove Jibble time**. The entries are taken out of their hours and their days are rebuilt. Nothing is deleted; you can add time back with a correction.
- **Jibble flags.** **Clear flags** closes open Jibble issues and rebuilds their last 60 days so the Jibble flags go away.

# Hours from Jibble

For the few people still on the Jibble clock, ELEVATE reads their Jibble entries every 30 minutes and turns them into clock events. Use **Import now** to bring in the last 1 to 14 days at once. If someone works for more than one client, map each Jibble project or activity to a client on this tab. Time with no client is flagged **Choose the client** and cannot be approved until you map it.

# Connection and calls

This tab shows whether ELEVATE is connected (**Not set up**, **Token set**, **Self-test is on**, **Sending to Jibble is paused**, **Calls are reaching Jibble late**). If Jibble is down, the ELEVATE clock keeps working. It also holds recent shifts, the call history (search by person, filter by status; calls are kept 90 days) and people matching.

To match someone whose Jibble email differs, find them under **People matching**, type the email they use in Jibble or their Jibble member code in **Match by hand**, and save. Before using **Retry** on a failed call, check the person's status in both ELEVATE and Jibble. Older calls and repair calls cannot be retried.

# Privacy

Jibble screenshots can show client or patient information. Never download them into ELEVATE or share them.

# Common mistakes

- **Turning Jibble off but leaving the person in Jibble.** The app can still start a timer on its own. Remove them in Jibble and tick the checklist.
- **Using Jibble hours to settle a dispute.** Use the ELEVATE clock. It is the only source of hours.
- **Matching the wrong person.** Check the email twice.
