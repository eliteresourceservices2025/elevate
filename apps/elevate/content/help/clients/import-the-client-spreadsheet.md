---
title: Import the client spreadsheet
summary: For executives and HR. Bring the clients and VA requests from the Google Sheet into the client pipeline once, checking every row first.
category: clients
audience: executive, hr_admin, super_admin
order: 2
updated: 2026-12-04
---

This guide is for Executives, HR Admins and Super Admins. It is for the one-time move from the Google Sheet we used before the client pipeline. All names here are made up.

# Step 1: download the sheet

In Google Sheets, choose **File**, **Download**, then **Comma-separated values (.csv)** or **Microsoft Excel (.xlsx)**. The first row must name the columns: Client, number of VAs, Status, Start Date, VA Hired, Notes.

# Step 2: upload it

1. Open **Client pipeline**, then choose **Import spreadsheet**.
2. Choose the file (2 MB at most), then **Read the file**.

Nothing is added yet. The next page shows every row.

# Step 3: check every row

Each row becomes one deal. Rows with the same client name are grouped under one client.

- A row that ELEVATE cannot read is marked in the column that needs fixing. Type the number of VAs as a whole number or a half (for example `3-2` cannot be read, so type `5` or `3`), pick the status, or correct the date.
- Tick **Leave out** for a row you don't want.
- **Adds a deal to this client** means that client is already in the pipeline.
- Names in **VA hired** are kept as written. They are not matched to People. Later, add each person with **Change status** on the deal.

When every row is fixed or left out, choose **Import** (the button shows how many rows). Everything is added in one go, or nothing is. **Discard** throws the preview away.

# If something went wrong

On **Import spreadsheet**, **Recent uploads** lists what was imported. **Undo** archives every deal that import added, and the clients it created that have nothing else. The history is kept.

# Common mistakes

- Uploading the sheet twice. The second time adds the deals again: use **Undo** on one of them.
- Leaving patient details in the Notes column. Remove them from the sheet before you upload it.

# Try it yourself

Make a copy of the sheet with two made-up rows, one of them with `3-2` as the number of VAs, and upload it. Fix the bad row, then choose **Discard** instead of importing.
