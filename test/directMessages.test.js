const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "hv-dm-"));
process.env.DB_PATH = path.join(tempDir, "dm.sqlite");

const { db, sendFriendRequest, acceptFriendRequest, blockFriendUser, unblockFriendUser } = require("../server/db");
const dm = require("../server/services/directMessages");
const { buildSummary } = require("../server/services/companionSummary");

const A = "76561198000000011", B = "76561198000000012", C = "76561198000000013";
for (const [id, name] of [[A, "Alpha"], [B, "Bravo"], [C, "Charlie"]]) db.prepare("INSERT INTO users (steam_id, username) VALUES (?, ?)").run(id, name);
acceptFriendRequest(B, sendFriendRequest(A, B).id);

test("friends can message each other and reading marks messages read", () => {
  dm._resetRate();
  const m = dm.send(A, B, "  hello there \u0007 ");
  assert.equal(m.body, "hello there");
  assert.equal(m.fromMe, true);
  let s = dm.unreadSummary(B);
  assert.equal(s.unread, 1);
  assert.deepEqual(s.latest.map((x) => [x.from, x.preview]), [["Alpha", "hello there"]]);
  const c = dm.conversations(B);
  assert.equal(c.unread, 1);
  assert.equal(c.conversations[0].friend.username, "Alpha");
  const t = dm.thread(B, A);
  assert.equal(t.messages.length, 1);
  assert.equal(t.messages[0].fromMe, false);
  assert.equal(t.canReply, true);
  assert.equal(dm.unreadSummary(B).unread, 0);
  assert.equal(dm.thread(A, B).messages[0].read, true);
});

test("strangers, blocked players, empty and long messages are refused", () => {
  dm._resetRate();
  assert.throws(() => dm.send(A, C, "hi"), /only message friends/);
  assert.throws(() => dm.send(A, B, "   "), /Write a message/);
  assert.throws(() => dm.send(A, B, "x".repeat(501)), /under 500/);
  assert.throws(() => dm.send(A, A, "me"), /Choose a friend/);
  blockFriendUser(B, A);
  assert.throws(() => dm.send(A, B, "hi"), /can't message/);
  unblockFriendUser(B, A);
  // A block ends the friendship; make friends again for the next test.
  acceptFriendRequest(B, sendFriendRequest(A, B).id);
});

test("sending is rate limited", () => {
  dm._resetRate();
  const now = Date.now();
  for (let i = 0; i < 10; i += 1) dm.send(B, A, "msg " + i, now + i);
  assert.throws(() => dm.send(B, A, "one more", now + 20), (e) => e.status === 429);
  assert.doesNotThrow(() => dm.send(B, A, "later", now + 31000));
});

test("companion summary carries unread messages only when signed in", () => {
  const messages = { unread: 2, latest: [{ id: 5, from: "Bravo", preview: "hey" }] };
  assert.deepEqual(buildSummary({ messages, signedIn: true }).messages, messages);
  assert.equal(buildSummary({ messages, signedIn: false }).messages, null);
});
