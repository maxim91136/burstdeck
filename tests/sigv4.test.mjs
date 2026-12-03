// Signature Version 4 against the worked examples published by AWS (example key AKIDEXAMPLE).
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign, signingKey, sha256Hex, presignGet } from "../src/worker/sigv4.js";

const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

test("derived signing key matches the AWS documentation example", async () => {
  const k = await signingKey(credentials.secretAccessKey, "20150830", "us-east-1", "iam");
  assert.equal(hex(k), "c4afb1cc5771d871763a393e44b703571b55cc28424d1a5e86da6ed3c154a4b9");
});

test("IAM ListUsers example from the AWS documentation", async () => {
  const s = await sign({
    method: "GET",
    url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    region: "us-east-1", service: "iam", credentials, now: new Date("2015-08-30T12:36:00Z"),
  });
  assert.equal(await sha256Hex(s.canonicalRequest), "f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59");
  assert.equal(s.signature, "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  assert.equal(s.headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
});

test("get-vanilla from the AWS SigV4 test suite", async () => {
  const s = await sign({ method: "GET", url: "https://example.amazonaws.com/", region: "us-east-1", service: "service", credentials, now: new Date("2015-08-30T12:36:00Z") });
  assert.equal(s.signature, "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
});

test("session token is signed along", async () => {
  const s = await sign({ method: "POST", url: "https://ec2.eu-north-1.amazonaws.com/", body: "Action=DescribeInstances", region: "eu-north-1", service: "ec2", credentials: { ...credentials, sessionToken: "tok" } });
  assert.match(s.headers.authorization, /SignedHeaders=host;x-amz-date;x-amz-security-token,/);
  assert.equal(s.headers["x-amz-security-token"], "tok");
});

test("presigned GET matches the S3 documentation example", async () => {
  const url = await presignGet({
    url: "https://examplebucket.s3.amazonaws.com/test.txt", region: "us-east-1", expires: 86400,
    credentials: { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    now: new Date("2013-05-24T00:00:00Z"),
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});
