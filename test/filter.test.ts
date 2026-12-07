import assert from "node:assert/strict";
import { test } from "node:test";
import { Store } from "../src/db.ts";
import { type RawMessage, filterMessage, messageKey } from "../src/filter.ts";
import { ME, testConfig } from "./helpers.ts";

const config = testConfig();
const msg = (over: Partial<RawMessage> = {}): RawMessage => ({ channel: "C1", channel_type: "channel", user: "U2", text: `<@${ME}> is qa down?`, ts: "1.1", ...over });
const kind = (over: Partial<RawMessage> = {}, c = config) => filterMessage(c, msg(over)).kind;

test("a tag runs; everything else is skipped", () => {
  assert.equal(kind(), "run");
  assert.equal(kind({ text: "is qa down?" }), "skip");
  assert.equal(kind({ user: ME }), "skip");
  assert.equal(kind({ bot_id: "B1" }), "skip");
  assert.equal(kind({ channel: "C0RANDOM" }), "skip");
  assert.equal(kind({ user: "U0FAMILY" }), "skip");
  assert.equal(kind({ subtype: "message_changed" }), "skip");
  assert.equal(kind({ text: `<@${ME}> thanks!` }), "skip");
  assert.equal(kind({ text: `<@${ME}> ok` }), "skip");
  assert.equal(kind({ text: `<@${ME}> ping` }), "ping");
});

test("DMs and user groups only when enabled", () => {
  const dm = { channel_type: "im", text: "can you check prod?" };
  assert.equal(kind(dm), "skip");
  assert.equal(kind(dm, testConfig({ triggers: { dms_to_me: true } })), "run");
  const group = { text: "<!subteam^S1|devops> deploy failed" };
  assert.equal(kind(group), "skip");
  assert.equal(kind(group, testConfig({ triggers: { my_user_groups: ["S1"] } })), "run");
});

test("a message is claimed once", () => {
  const store = new Store(":memory:");
  const key = messageKey({ channel: "C1", ts: "1.1" });
  assert.equal(store.claimMessage(key), true);
  assert.equal(store.claimMessage(key), false);
});

test("your typed name triggers as a whole word", () => {
  const c = testConfig({ triggers: { keywords: ["alex"] } });
  for (const text of ["alex can you check qa?", "@Alex is prod down?", "please check this, Alex.", "ALEX: deploy failed"]) assert.equal(kind({ text }, c), "run", text);
  for (const text of ["alexneyulu joined today", "mail alex@example.com about it", "see <https://x.io/alex/page> for details", "branch feature/alex-fix is red", "who is naganjaneyulu here"]) {
    assert.equal(kind({ text }, c), "skip", text);
  }
  assert.equal(kind({ text: "alex ping" }, c), "ping");
  assert.equal(kind({ text: "thanks alex" }, c), "skip");
  assert.equal(kind({ text: "alex can you check qa?" }), "skip", "off unless configured");
  assert.equal(kind({ text: "alex can you check qa?", user: ME }, c), "skip");
});
