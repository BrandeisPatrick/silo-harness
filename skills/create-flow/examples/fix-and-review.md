---
name: fix-and-review
description: Fixes a bug in a copy of the project, tests it, has it reviewed from two sides, and opens a pull request when you say so.
limits: $8, 90 min
copy: yes
asks:
  bug: What goes wrong, and how do you see it?
---
Keep the change as small as the bug. Never change a test to make it pass.

## Find the cause
- may: change files
{bug}
Make it happen first, with a test that fails because of it. Say which file and line is to
blame, and why. If you cannot make it happen, you are stuck: say what you tried.

## Fix
- may: change files
Fix the cause that was found. The new test passes, and so do the others. Commit.

## Tests
- run: npm test
- if not approved: back to Fix, at most 4 times

## Review
- if not approved: back to Fix, at most 3 times

### Is it right?
- agent: code-reviewer
- gets: Find the cause, Fix
- may: run commands
Read the change and what calls it. Look for a case that still fails, or that worked before
and does not now. Show each with the input that breaks it.

### Is it safe?
- agent: security-reviewer
- gets: Fix
Read the change as someone who wants to misuse it. Only what this change adds or opens.

## Your turn
- person: owner of the code
- gets: Find the cause, Fix, Review
- if not approved: back to Fix
Look at the diff. Is this the fix you want?

## Pull request
- gets: Find the cause, Fix, Review
- may: act outside
Push the branch and open a pull request that says what was wrong and how it was fixed.
