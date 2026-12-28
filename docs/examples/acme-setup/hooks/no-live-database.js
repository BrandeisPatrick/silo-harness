// Refuses a command that names the live database. Exit code 2 blocks the call, and what is on stderr tells the agent why.
let input = '';
process.stdin.on('data', (part) => (input += part));
process.stdin.on('end', () => {
  const { command = '' } = JSON.parse(input).tool_input ?? {};
  if (!/\bbilling-live\b/.test(command)) return;
  console.error('That is the live database. Use billing-test.');
  process.exitCode = 2;
});
