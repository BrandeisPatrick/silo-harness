// The suites speak to servers on this machine only. A proxy of whoever runs them is not theirs to use.
for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
  delete process.env[name];
  delete process.env[name.toLowerCase()];
}

// Whoever runs them from an agent's command: what a person does in them is a person's still
delete process.env.SILO_AGENT_SESSION;

let failures = 0;
exports.check = (label, cond, detail) => {
  if (!cond) failures++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${detail !== undefined ? ` | ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`.slice(0, 400));
};
exports.done = () => {
  console.log(failures ? `\n${failures} FAILED` : '\nALL OK');
  process.exit(failures ? 1 : 0);
};

/** The same JSON: equal values with their keys in the same order */
exports.same = (a, b, ...more) => {
  // (it only compares: called like a check, with a name, it would say nothing whatever it finds)
  if (more.length) throw new Error('same(a, b) compares two values; check(name, same(a, b)) says so');
  return JSON.stringify(a) === JSON.stringify(b);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
exports.sleep = sleep;

/** Polls fn every 10 ms until it returns something truthy, and returns that; at the deadline, its last value for a check to report */
async function eventually(fn, ms = 4000) {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v || Date.now() > until) return v;
    await sleep(10);
  }
}
exports.eventually = eventually;

/** eventually, but the deadline throws "Timed out waiting for <what>" */
exports.waitFor = async (fn, ms, what = 'condition') => {
  const v = await eventually(fn, ms);
  if (!v) throw new Error(`Timed out waiting for ${what}`);
  return v;
};
