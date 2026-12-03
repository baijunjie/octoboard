// The skills the fixture daemon lists for a session's skill picker (`list_session_skills`, `fixtureComposer.ts`): the
// sample every session lists unless its fixture gives other ones.
import type { SessionSkill } from "../protocol";

/** What a session's agent offers, as the daemon lists it, sorted by name: some skills say what they are for at length,
 * some give no description, one belongs to a plugin (`superpowers:brainstorming`) and one is a nested command
 * (`frontend:component`). */
export const SAMPLE_SKILLS: SessionSkill[] = [
  { name: "deploy" },
  { name: "frontend:component", description: "Scaffold a component with its styles and test." },
  { name: "init", description: "Initialize a new CLAUDE.md file with documentation of the codebase." },
  { name: "release-notes" },
  { name: "review", description: "Review the pending changes for bugs, risky assumptions and missing tests, and report each finding with the file and line it concerns." },
  { name: "security-review", description: "Complete a security review of the pending changes on the current branch." },
  { name: "simplify", description: "Review the changed code for reuse, simplification and efficiency, then apply the fixes." },
  { name: "superpowers:brainstorming", description: "Explore the intent, requirements and design of a feature before any implementation starts, asking one question at a time." },
  { name: "superpowers:writing-plans", description: "Turn an agreed design into a step-by-step plan." },
];
