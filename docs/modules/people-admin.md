# Invitations, certificates, deactivation, support, anniversaries

> Moved out of CLAUDE.md to keep that file short. These are the full working notes for this area: read them before changing it. The hard rules are repeated in CLAUDE.md's "Module notes" index.

## Invitations with roles (Settings > Invitations)

- A **Super Admin** can choose roles (all but Employee) and the **Safe Voice handler** flag when inviting (`core.invitations.roles` and `is_safevoice_handler`, migration 0044; a check constraint allows only the five grantable roles). HR can still invite but only as Employee: asking for roles or the flag needs `settings.manage_roles` / `settings.set_safevoice_handler` (the same Super-Admin-only rights as the Roles page), checked in `createInvitation`. A re-invite by HR keeps what a Super Admin chose; a Super Admin's new choice (even an empty one) replaces it.
- **Nothing is granted when inviting.** `provisionCoreUser` (first sign-in) reads the invitation in the same statement that marks it accepted, so the choices are applied **exactly once**, and **only if the invitation had not expired**. It writes the roles (`granted_by` = the inviter), sets the handler flag and audits `invitation.grants_applied` (roles and flag, `invitedBy` in the metadata).
- Only someone who may give roles sees what was chosen (`listInvitations` blanks roles and the flag for HR), so who is a Safe Voice handler is not read off the invitation list. The invitation email says nothing about roles.
- Tests: `src/modules/settings/invitation-grants.test.ts`, `tests/authz/settings-actions.test.ts`, `tests/integration/invitations.test.ts` (apply once, expired grants nothing, HR refused, re-invite rules, database constraint), `tests/e2e/invitations.spec.ts`.

## Certificates (training that expires, e.g. HIPAA)

- `src/modules/credentials/`, tables `talent.credentials` and `credential_reminders` (migration 0045, RLS on). Page `/credentials` ("Certificates" in the menu). A certificate is only a **name and dates** (issued optional, ends required) for a person: no file, number, score or price. Removing archives (`archivedAt`), never erases. The same person, name and end date is recorded once (partial unique index), so a repeat import adds nothing. A renewal is a NEW row with a later end date; the older one is shown as "Renewed" and is left out of the expired and expiring lists and the reminders (`isRenewed()` in `service.ts`).
- **Permissions:** `credentials.view` (HR and Super Admin all, Team Lead their downline, Employee their own; recruiters and executives nothing) and `credentials.manage` (HR, Super Admin: add, remove, import).
- **Reminders** (`runCredentialReminders`, daily 1:05 AM Phoenix, job `credential-reminders`, in the health registry): 30 days, 7 days and the end date, once each (reuses `documents/expiry.ts`: `dueReminder`, `describeExpiry`), to the person (in-app) and one summary to HR. A certificate **added or imported inside a window starts silent** (`silenceDueReminders` marks the passed thresholds as handled), so loading a file never causes a burst of notices. Nothing is sent for someone who has left. The dashboard's needs-attention list shows HR counts of expired and expiring certificates.
- **Load from TalentHR's assets file** (the card on `/credentials`, action `importCredentials`, pure part `planCredentialImport` in `rules.ts`): preview first, then confirm. Only rows whose name contains the text HR types (e.g. HIPAA) are looked at; a row becomes a certificate when it has an **Assignment Email** that matches a current person (by work email) and a valid **Warranty end date** (month/day/year); Purchase date becomes the issue date; prices and everything else are ignored. Skips are counted by reason (never listing values). The audit entry holds counts only. The instruction row (`GUIDE ROW = yes`) is dropped by the CSV reader.
- Tests: `src/modules/credentials/credentials.test.ts` (pure), `tests/authz/credentials-actions.test.ts`, `tests/integration/credentials.test.ts`, `tests/e2e/credentials.spec.ts`.

## Deactivating an account (Settings > Roles and access)

- `deactivateAccount` / `reactivateAccount` (`settings.deactivate_account`, Super Admin only; rules in `settings/deactivate.ts`): bans the sign-in at the auth service (`onboarding/accounts.ts` `disableLogin` / `enableLogin`), archives the `core.users` row, ends open sessions, audits `user.deactivate` / `user.reactivate`. Nothing is deleted. For test accounts and mistakes: **a person with an active people record is refused** (use Offboarding, which also ends schedule, leave and equipment), you cannot deactivate yourself, and the last active Super Admin stays. An accepted invitation stays as history.
- Tests: `src/modules/settings/deactivate.test.ts`, `tests/authz/settings-actions.test.ts`, `tests/integration/account-deactivation.test.ts`.

## Contact support and work anniversary reminders

- **Contact support** was replaced by the Support desk (2026-11-27): see `support-desk.md`. The login screen still shows the support address as a mailto link for people who cannot sign in.
- **Work anniversary reminders** (`runAnniversaryReminders`, `people/anniversary.ts` pure, daily 1:25 AM Phoenix, job `anniversary-reminders`, in the health registry; table `core.anniversary_notices`, one row per person and year): seven days before a start-date anniversary of **one year or more** (a missed day is made up until the day before, never on or after the day), **Super Admin, HR, every recruiter and the person's leads who hold the Team Lead role** get one in-app notice listing who and when. Executives in the chain are not notified. People who have left, people with no start date and first-year starters are skipped. A 29 February start falls on 28 February in a non-leap year.

## People records retention (Settings > People records retention)

Design and open decisions: `docs/modules/people-retention-design.md`. **Built, off by default.**

- `runPeopleRetention` (`src/modules/people/retention.ts`, pure stages in `retention-rules.ts`, daily 3:35 AM Phoenix, job `people-retention`, in the health registry). Settings row `core.people_retention_settings` (migration 0070; `enabled` false, 60 and 72 months from `employees.end_date`). HR and Super Admin only (`people.manage_retention`).
- Only people with status `separated` and an end date are touched; a person with a legal hold (`employees.legal_hold_at`, `setLegalHold`, reason required, audited) is skipped.
- **Archive stage:** `employees.retention_archived_at`; the directory and `getProfile` then open the record for HR only. Nothing erased.
- **Anonymize stage:** names, birth date, contact and address replaced, `work_email` set to `removed-<id>@removed.invalid`, `employee_sensitive`, emergency contacts and custom values deleted, document rows blanked (`documents/retention.ts`) and their files removed through `DocumentStorage`. A trigger refuses later updates to an anonymized record unless the job's `core.retention` flag is set. Audit entries (`retention.archive`, `retention.anonymize`, `retention.hold_set`, `retention.hold_lifted`, `retention.settings_change`) hold ids and counts only.
- **Not covered yet:** `core.change_requests` payloads and the before/after JSON in `core.employment_history` (append-only); counsel decides whether those need scrubbing. Time records follow their own 3-year rule.
- The settings page shows counts only (to archive, to anonymize, on hold).
- Tests: `src/modules/people/retention-rules.test.ts`, `tests/authz/people-retention-actions.test.ts`, `tests/integration/people-retention.test.ts`.

## Duplicate people records (migration 0082)

A person whose work email or name was edited here could end up in the directory and the org chart twice: the TalentHR import matched people **only by work email**, so a changed email looked like a new person and created a second record. Fixed in three places:

- **Imports match on the TalentHR id first** (`core.employees.talenthr_id`, unique, set when a person is imported or first matched by email), then on the work email. A person found by id **keeps the work email set here** (the preview warns). A **new** row whose name matches someone already here is an **error** when a birth date, mobile number or personal email also matches, and a **warning** on the name alone (`duplicates.ts`: `compareWithExisting`).
- **Add person** (`createEmployee`) refuses a lookalike (same name plus a shared email, mobile or birth date), asks to tick "This is a different person" on the same name alone, and still says "Someone with that work email already exists" for an exact email. **My profile** (`createMyProfile`) will not make a second record for someone whose name is already on another record.
- **People > Duplicates** (`/people/duplicates`, permission `people.merge`, HR and Super Admin): lists records sharing a name, and **sign-in accounts with no people record**. **Merge** (`mergeDuplicate`): the chosen record stays (the oldest is pre-selected), the other is **archived, never deleted** (its history stays on it), the **sign-in account in use follows the person** to the record that stays (roles the old account held are copied to it; Super Admin only when a Super Admin merges), the work email can move too (the duplicate gets a `merged-<id>@merged.invalid` placeholder to free the address), and direct reports move to the record that stays. **Link** (`relinkSignInAccount`): attaches an account with no record to a person's record, replacing their old account only when confirmed. Both are audited (`people.merge`, `people.relink_account`).
- **Ids after a merge:** the archived duplicate keeps its own ERS employee number (numbers are never reused). Its **TalentHR id moves to the record that stays** when that one has none, and the duplicate points at the keeper (`merged_into_id`), so an import that still names the duplicate (by id or email) updates the keeper and **never brings the duplicate back** (`followMerges`).
- **The usual way an HR or Super Admin got a second record:** the time clock page offered "Set up your profile" to anyone of theirs without a record, and a person whose sign-in email no longer matched their old record (they changed it, or HR did) got a **new record with the new email**. That form now first asks "Is one of these you?" (`claimMyProfile`, which links the account to the existing record, replacing an old account only when confirmed), and only creates a record after they confirm they are not in the list (`confirmNotListed`). A record that matches their email is still linked silently, as before.
- **Finding a person who changed name and email:** the duplicate finder groups records that share a name OR a personal email, mobile number or birth date (chained), and **Merge by hand** lets HR pick any two records. Imports also recognise a person the API pull already knows by their TalentHR id (`import_pull_items`, kind `leave_history`), so people imported before the id was stored here are matched too.
- Linking stays by account once made (`userId`), never by email text; a changed work email does not unlink anyone.
- Test fixtures: `fakeCompany(tag)` now makes ids, last names and phones unique per tag, because the import matches on the TalentHR id and warns about shared names and tests share one database.

## Addresses (US and Philippines)

- The address stays in five plain columns on `core.employees`. `modules/people/address-data.ts` holds the US states, the Philippine provinces and cities (`psgc-ph.json`, built once by `scripts/build-psgc.mts` from the PSA's PSGC data via the psgc.gitlab.io mirror; never fetched at runtime) and `formatAddress`, `addressLabels`, `addressIssues`.
- Rules follow the country: US state code in the list and ZIP `12345` or `12345-6789`; Philippines province and city in the lists and a 4-digit postal code; other countries are free text. Barangay is typed in the address line.
- Saved values are never blocked: `updateEmployee` and `requestContactChange` read the saved address and pass it as `legacy`, so an old free-text value that is not being changed still saves (the picker shows it as "(current) X"). Imports (`importedEmployeeSchema`) skip the lists.
- PSGC lists Maguindanao as one province (the 2022 split into del Norte and del Sur is not in the mirror yet); regenerate the file when the PSA publishes it.

## Birthday visibility on the dashboard

- `core.birthday_preferences` (migration 0165): one row per person once they switch their birthday off or on; no row means shown. Only the person changes it (`setMyBirthdayHidden`, `people.set_birthday_visibility`, own scope for every role). The toggle is on My profile > Personal. Copy: month and day only, never the year.
- **Privacy notice:** add one line saying colleagues see your birthday (month and day) on the dashboard unless you hide it; it joins the pending notice update (do not publish a notice just for this).

## Company documents for selected groups (owner decision 2026-11-24)

- A company document (`employee_id` null) can be for "Selected groups": `documents.audience = 'restricted'` plus rows in `docs.document_audience_members` (kind team, client, role or person; any mix, matching any one is enough). Teams match the person's team, clients a CURRENT assignment, roles the sign-in roles, people the people record. HR and Super Admin (`documents.manage_company`) always read and see who it is for (`audienceGroups` is for them only).
- It is enforced in `listCompanyDocuments` (a SQL match) and in `authorizeDocumentView`, which the download link and the in-page preview both use. A restricted file is never an announcement attachment (those need `all_staff`). Choosing "All staff" or "HR only" later clears the groups; "Selected groups" needs at least one.
- `listAudienceOptions` gives HR the teams, clients and people to pick from. Audit rows keep ids and counts only. The pending-upload cleanup deletes a pending restricted file with its groups (cascade).
