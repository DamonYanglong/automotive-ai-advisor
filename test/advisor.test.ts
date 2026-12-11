import assert from "node:assert/strict";
import test from "node:test";
import { evaluate } from "../src/advisor.ts";

delete process.env.OPENAI_API_KEY;

test("MCP retrieval uses the context for the selected scenario", async () => {
  const daily = await evaluate("What should I check first?", "daily-commute");
  const family = await evaluate("What should I check first?", "family-trip");
  assert.match(daily.citations[0].label, /charging/i);
  assert.match(family.citations[0].label, /passengers/i);
  assert.notEqual(daily.answer, family.answer);
});

test("test-drive interest offers a handoff, but declining does not", async () => {
  const interested = await evaluate("I'd like a test drive", "family-trip");
  const declined = await evaluate("I don't want a test drive", "family-trip");
  const informational = await evaluate("What should I check during a test drive?", "family-trip");
  assert.equal(interested.offerHandoff, true);
  assert.equal(declined.offerHandoff, false);
  assert.equal(informational.offerHandoff, false);
  assert.match(interested.citations[0].label, /test.drive/i);
});

test("the advisor declines to invent terms that are outside the evidence", async () => {
  const answer = await evaluate("What discount can I get?", "daily-commute");
  assert.match(answer.answer, /don't have verified/);
  assert.deepEqual(answer.citations, []);
  assert.equal(answer.offerHandoff, false);
});
