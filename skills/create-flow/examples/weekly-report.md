---
name: weekly-report
description: The weekly sales and support report. Checked against the numbers, signed off by you, then sent.
limits: $4, 40 min
asks:
  week: Which week? (the last full week)
---
The readers are the management team. They have two minutes. Every figure comes from the
files in `data/` or a connected tool, and names where it came from. A figure nobody can
trace is left out and said to be missing.

## Gather

### Sales
- agent: number-reader
Orders, revenue and the five largest changes against the week before, for {week}.

### Support
- agent: number-reader
New, solved and open tickets for {week}, and the three subjects that came up most.

## Write
- gets: Sales, Support
Write the report for {week}: one line that says how the week went, a table of the main
figures with last week beside them, three things that need attention. One page at most.

## Check the figures
- gets: Write, Sales, Support
- if not approved: back to Write, at most 3 times
Look up every figure in the report again, at its source. Do not trust the report's own
words. A wrong, missing or untraceable figure is a problem. Style is not.

## Sign-off
- person: head of sales
- gets: Write
- if not approved: back to Write
Is this what management should read on Monday?

## Send
- gets: Write
- may: act outside
Send the signed report, word for word, to the address in `data/recipients.txt`.
