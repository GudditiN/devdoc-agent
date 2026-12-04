#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { AgentReadOnlyStack } from "../lib/agent-readonly-stack.ts";

const app = new App();
const trustedPrincipalArn = app.node.tryGetContext("principal") as string | undefined;
if (!trustedPrincipalArn) throw new Error("Pass -c principal=<your IAM user or SSO role ARN>");
const buckets = app.node.tryGetContext("sensitiveBuckets") as string | undefined;
const region = (app.node.tryGetContext("region") as string | undefined) ?? process.env.CDK_DEFAULT_REGION;
new AgentReadOnlyStack(app, "AgentReadOnly", {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region },
  trustedPrincipalArn,
  sensitiveBuckets: buckets?.split(","),
});
