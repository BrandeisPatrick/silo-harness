---
name: release-notes
description: Writes the notes of a release and has them signed
limits: $2, 20 min, 500k tokens
asks:
  since: Since which tag? (the last one)
---
## Write
- may: run commands
Read the commits since {since}. Write the notes for a customer: what is new, what is fixed, what they must do. One line each.

## Check
- gets: Write
- may: run commands
- if not approved: back to Write, at most 2 times
Is every line true of a commit, and is nothing a customer must do left out?

## Sign
- gets: Write
- person: whoever releases
Send the notes out once this is signed.
