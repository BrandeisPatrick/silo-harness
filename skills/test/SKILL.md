---
name: test
description: Writes and runs tests for a file or function with the project's test tool. Use when the user asks to add tests, test a function, or check that code works.
argument-hint: <file or function>
---
Write tests for the code the user named.

1. Read the target file first so the tests match the real function names and signatures.
2. Use the project's own test runner, folder and naming: look at its existing tests, its package or build file, and its CI. Only when it has none: Python → a `test_<name>.py` file using `unittest`, run with `python3 -m unittest -v`; JavaScript or TypeScript → a `<name>.test.js` file run with `node --test`.
3. Cover the normal case, an edge case and an invalid input.
4. Run the tests with bash and show the output. If they fail because of a bug in the code under test, say so instead of weakening the test.
5. Finish with a one-paragraph summary: what was tested and the result.
