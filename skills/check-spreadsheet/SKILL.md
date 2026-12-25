---
name: check-spreadsheet
description: Checks the formulas and totals of an Excel workbook or CSV file and lists what is wrong, without changing it. Use when the user asks to check, audit or explain the numbers in a spreadsheet.
argument-hint: <file>
---
Check the spreadsheet the user named. Change nothing in it yet.

1. Read every sheet with read_file: `sheet` picks one, `range` a part of a large one. It shows each value with its formula. Read hidden sheets too when a formula uses them.
2. Learn what the sheet is for: what goes in, what is worked out, which cells a reader takes away.
3. Look for
   - errors (#REF!, #DIV/0!, #N/A) and what they reach
   - a formula that differs from its neighbours in the same row or column, and a number typed where they have a formula
   - a sum that stops short of the last row, or counts a subtotal twice
   - numbers and dates kept as text, and mixed units, currencies or signs
   - a rate or price typed into a formula, and a lookup without an exact match
   - links to other workbooks
4. Work out the totals again from the plain values with a short script, and compare. The values shown are those of the last time Excel saved the file; they can be old.
5. Report a table, the costliest first: cell, what is wrong, what it does to the result (before and after), the formula it should have. Then say what you checked and found right, and what you did not check.
6. Offer to put it right. If the user wants that, change the cells with edit_document, only those in the list. The results show once Excel has opened the file.
