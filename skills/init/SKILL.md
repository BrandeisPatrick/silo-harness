---
name: init
description: Writes or improves the project's instructions file (AGENTS.md), with the commands and rules every session needs. Use when the user asks to set up a project for the agent.
argument-hint: "[what matters most]"
disable-model-invocation: true
---
Write the file this project gives an agent to read at the start of every session. (Typed after the command: "$ARGUMENTS".)

1. **Find the file.** Look in the working directory for `SILOHARNESS.md`, `AGENTS.md` and `CLAUDE.md`, in that order. Improve the first one there is; if there is none, write `AGENTS.md`, which other agents read too.
2. **Read before you write.** The README, the package or build files, the CI configuration, the linter's settings, the rules other tools keep (`.cursor/rules`, `.github/copilot-instructions.md`), and enough of the source to see how it hangs together.
3. **Write what a newcomer could not guess:**
   - the commands that build, check and test it, and how to run a single test. Run each one that only builds or tests, and write down only what worked;
   - how the parts fit together, where that takes more than one file to see;
   - the rules of the code that differ from what is usual, and what must not be touched.
4. **Leave out** what is plain from the file names, general advice, and anything you did not find in the project. No secrets.
5. Keep it under 100 lines. In a file that was there, keep what is still true and change the rest.

End with two sentences: what you wrote or changed, and what you were not sure of.
