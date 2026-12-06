// The budget: read through the control role; changed only with PanelManagesBudget = Yes, only through the
// budget-admin role, only for a budget the panel made, and a higher amount only with an explicit confirmation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Deck, parseConnection } from "../src/worker/deck.js";
import { FakeAws, Clock, MemoryStorage, CONNECTION, CONNECTION_PANEL_BUDGET, PANEL } from "./helpers/fake-aws.mjs";

async function setup(connection) {
  const clock = new Clock();
  const holder = {};
  const deck = new Deck({ storage: new MemoryStorage(), env: { PANEL_URL: PANEL }, fetch: (u, i) => holder.aws.fetch(u, i), now: clock.now });
  holder.aws = new FakeAws({ deck, clock });
  holder.aws.budget = null;
  await deck.connect(connection);
  return { deck, aws: holder.aws };
}

test("connection: newer fields are read when present and ignored when malformed; older lines still work", () => {
  const c = parseConnection(CONNECTION_PANEL_BUDGET);
  assert.equal(c.budgetHere, "skipped");
  assert.match(c.budgetAdmin, /role\/bd-budget-admin$/);
  assert.equal(c.budgetUsd, "20");
  assert.equal(c.budgetEmail, "me@example.com");
  assert.equal(parseConnection(CONNECTION).budgetAdmin, undefined);
  assert.equal(parseConnection(`${CONNECTION};budgetAdmin=arn:aws:iam::1:role/x;budgetHere=maybe`).budgetHere, undefined);
});

test("without PanelManagesBudget = Yes the panel cannot change the budget at all", async () => {
  const { deck, aws } = await setup(CONNECTION);
  aws.budget = { limit: 20, stop: true, tags: {}, email: "a@example.com" };
  await assert.rejects(deck.budgetChange({ usd: 10 }), (e) => e.status === 403 && /PanelManagesBudget = Yes/.test(e.message));
  await assert.rejects(deck.budgetCreate({ usd: 10, email: "a@example.com" }), (e) => e.status === 403);
  assert.equal(aws.budget.limit, 20);
  const st = await deck.state();
  assert.equal(st.budget.panelManages, false);
});

test("with Yes: the panel creates the budget with alerts, its tag and the emergency stop, and checks the stop", async () => {
  const { deck, aws } = await setup(CONNECTION_PANEL_BUDGET);
  const b = await deck.budgetCreate({ usd: 25, email: "me@example.com" });
  assert.deepEqual([b.exists, b.stop, Number(b.limitUsd)], [true, true, 25]);
  assert.equal(aws.budget.tags["burstdeck:created-by"], "panel");
  assert.deepEqual(aws.budget.costTypes, { IncludeCredit: false, IncludeRefund: false }, "credits do not hide spending");
  await assert.rejects(deck.budgetCreate({ usd: 30, email: "me@example.com" }), (e) => e.status === 409, "never a second one");
  const st = await deck.state();
  assert.deepEqual([st.budget.panelManages, st.budget.here, st.budget.suggestUsd], [true, "skipped", "20"]);
});

test("with Yes: lowering is direct, raising needs the confirmation, email changes every alert", async () => {
  const { deck, aws } = await setup(CONNECTION_PANEL_BUDGET);
  await deck.budgetCreate({ usd: 25, email: "me@example.com" });
  await deck.budgetChange({ usd: 15 });
  assert.equal(aws.budget.limit, 15);
  await assert.rejects(deck.budgetChange({ usd: 40 }), (e) => e.status === 409 && e.extra?.needsConfirm === true && e.extra.toUsd === 40);
  assert.equal(aws.budget.limit, 15, "nothing changed without the confirmation");
  await deck.budgetChange({ usd: 40, confirmRaise: true });
  assert.equal(aws.budget.limit, 40);
  await deck.budgetChange({ email: "new@example.com" });
  assert.equal(aws.budget.email, "new@example.com");
  await assert.rejects(deck.budgetChange({ usd: 0 }), (e) => e.status === 400);
  await assert.rejects(deck.budgetChange({ email: "nope" }), (e) => e.status === 400);
});

test("with Yes: a budget that a stack made is left alone", async () => {
  const { deck, aws } = await setup(CONNECTION_PANEL_BUDGET);
  aws.budget = { limit: 20, stop: true, tags: {}, email: "a@example.com" };
  await assert.rejects(deck.budgetChange({ usd: 10 }), (e) => e.status === 409 && /belongs to a CloudFormation stack/.test(e.message));
  assert.equal(aws.budget.limit, 20);
});

test("reading the budget never takes the role that can change it", async () => {
  const { deck, aws } = await setup(CONNECTION_PANEL_BUDGET);
  aws.budget = { limit: 20, stop: true, tags: {}, email: "a@example.com" };
  aws.calls.length = 0;
  const b = await deck.budget();
  assert.deepEqual([b.exists, b.stop, b.limitUsd], [true, true, "20"]);
  assert.ok(!aws.calls.some((c) => c.startsWith("budgets:") && /Create|Update|Tag/.test(c)));
});
