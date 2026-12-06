-- Hours per day on a pay rate was a whole-number smallint, so a 7.5-hour workday could only be saved as 7 or 8 and printed that way on the
-- contractor payment statement. Existing whole numbers convert unchanged (8 becomes 8.00); the 1 to 12 check still applies.
ALTER TABLE "payroll"."pay_lines" ALTER COLUMN "hours_per_day" SET DATA TYPE numeric(4, 2);
