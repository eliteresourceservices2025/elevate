# Applicant pool phase 4: client share links — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** HR makes a link that shows chosen people in the pool to a client without an account; the client can pick "Interview this person" or "Not a fit", and HR is told.

**Architecture:** Three tables (`pool_shares`, `pool_share_items`, `pool_share_responses`), HR actions in `share-actions.ts` ("use server", `pool.share`), HR reads in `share-queries.ts`, the public side in `share-public.ts` (server-only, actor-free) behind `share-guard.ts` (copied from ELEVATE Sign's `external-route.ts`), the public page `/shared/[token]` and routes under `/api/shared/[token]/`. Branch `claude/elevate-applicant-pool-phase-4`, cut from phase 3.

**Spec:** `docs/superpowers/specs/2026-12-04-applicant-pool-design.md` (pool_shares to pool_share_responses, `/talent-pool/shares`, public `/shared/[token]`, "Client link security").

## Global constraints

- Token: `randomBytes(32).toString("base64url")` (43 characters), only its sha256 stored; the full link is shown once (on creation and on "New link"). Unknown, expired and turned-off links all show the same "This link is no longer available" page.
- Guard order: token format, per-IP limit (`sharePublic`, fails closed in production), hash lookup, not turned off or expired, per-token limit keyed by sha256(token).
- The public side sets no cookies and writes no browser storage (a test scans its source); robots noindex, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'` on the page (the resume route may be framed by our own page only).
- Only people with valid consent, not archived or erased, and not in a closed status (withdrew, hired, not qualified) are added or shown; removing or archiving someone hides them on the live link at once. Files shown are the ones picked when the link was made, and only while still active.
- Life: 14 days by default, 1 to 90; extending re-checks consent; a turned-off link cannot be extended.
- Audit: HR actions with ids and counts; public views `pool.share_viewed`, `pool.share_file_viewed` (video only at the start of a viewing), `pool.share_responded` with actor null, ids only. Responses keep no IP or user agent on the row (the audit log has them, as for ELEVATE Sign outside signers).
- Notices: `notify()` to the link's maker and HR, relative link, no note text and no applicant name.
- Erase: takes the person off every link and blanks the note and typed name of their responses (redact guard extended to several columns).

## Decisions (my calls)

- The person who picked is asked for an optional name; the note is up to 1,000 characters. The latest answer per person counts; earlier ones stay as history.
- No menu item: "Client links" is a header button on the pool page and the pages sit under it (breadcrumbs).
- A person's newest active resume and newest video are attached when added; HR can't pick files in this phase (later).
- At most 50 people per link.

## Review focus

1. A guessed, expired, turned-off or rotated token never shows anything and never says which.
2. A file id from another link, another person, or one archived since cannot be read through a link.
3. Someone whose consent ran out after the link was made disappears from it.
4. The respond route cannot answer for a person not on the link, and floods are limited.
5. No cookie, storage or referrer leak of the token.
