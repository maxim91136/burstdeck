import { test } from "node:test";
import assert from "node:assert/strict";
import { scanText } from "../scripts/scan.mjs";

const rules = (t) => scanText(t).map((h) => h.rule);

test("finds keys, account IDs, private keys, tokens and addresses", () => {
  assert.deepEqual(rules("key = AKIA" + "ABCDEFGHIJKLMNOP"), ["AWS access key"]);
  assert.deepEqual(rules("arn:aws:iam::" + "2109876" + "54321" + ":role/x"), ["AWS account ID"]);
  assert.deepEqual(rules("-----BEGIN RSA " + "PRIVATE KEY-----"), ["private key"]);
  assert.deepEqual(rules("token ghp_" + "a".repeat(36)), ["GitHub token"]);
  assert.deepEqual(rules("mail me: someone" + "@" + "mailbox.de"), ["email address"]);
  assert.deepEqual(rules("aws_secret_access_key = " + "Ab3/".repeat(10)), ["AWS secret key"]);
});

test("lets public values and placeholders through", () => {
  assert.deepEqual(rules('"ec2:Owner": ["099720109477", "amazon"]'), []);
  assert.deepEqual(rules("Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request"), []);
  assert.deepEqual(rules("ops@example.com"), []);
  assert.deepEqual(rules("commit 0123456789abcdef0123456789abcdef01234567"), []);
  assert.deepEqual(rules("price 0.043500000000 and 1700000000000 ms"), []);
});
