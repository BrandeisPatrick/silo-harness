---
name: customer-import
description: For an engineer at a customer. Turns their sample export into a mapping the customer signs, then a tested import.
limits: $10, 2 h
copy: yes
asks:
  export: Which folder holds the customer's files?
  schema: Where is our schema described? (docs/schema.md)
---
The files in `{export}` are a customer's data. Nothing of them leaves this machine: use
column names and made-up examples, never a real row, in anything you write.

## Look at the files
- gives: list of file, rows, columns, oddities
One entry for each file in `{export}`. Oddities: mixed date formats, empty or repeated
keys, text in number columns, encodings.

## Map
- gets: Look at the files
For each field of our schema (`{schema}`): the file and column it comes from, how it is
changed on the way, and what happens to a row that does not fit. List what has no source.

## Try to break the mapping
- gets: Map, Look at the files
- if not approved: back to Map, at most 3 times
Take the odd rows the files really have and follow each through the mapping by hand. A row
that is lost, doubled or changed without a word in the mapping is a problem.

## Customer agrees
- person: the customer's data owner
- gets: Map
- if not approved: back to Map
Go through the mapping with them. Their open questions go into your note.

## Build
- gets: Map
- may: change files
Write the import and its tests exactly as the mapping says. A row that does not fit goes to
a rejects file with the reason. It can run twice without doubling anything.

## Tests
- run: npm test
- if not approved: back to Build, at most 4 times

## Trial run
- gets: Map, Build
- may: run commands
- if not approved: back to Build, at most 2 times
Run the import on `{export}` as a trial that writes nothing. Rows in must equal rows
imported plus rows rejected, for each file. Report the counts.

## Hand over
- person: you
- gets: Build, Trial run
Merge the copy when you are happy with it. The real import is yours to start.
