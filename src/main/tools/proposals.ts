/** The tools that make a proposal: their calls are shown as proposal cards instead of tool rows. */
export const PROPOSAL_TOOLS = ['propose_skill', 'propose_memory', 'propose_mod'];

/** A proposal id as the tools' results name it ("… proposal pr_1a2b3c …"). */
export const PROPOSAL_ID_RE = /\bproposal (pr_[0-9a-f]{6,})\b/;
