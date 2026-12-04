import { Duration, Stack, type StackProps, Tags } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

export interface AgentReadOnlyProps extends StackProps {
  /** Your IAM user or SSO role ARN: the only principal that may assume the role. */
  trustedPrincipalArn: string;
  /** Buckets whose objects the agent must never read. */
  sensitiveBuckets?: string[];
}

/** Deploy once per AWS account, yourself. */
export class AgentReadOnlyStack extends Stack {
  constructor(scope: Construct, id: string, props: AgentReadOnlyProps) {
    super(scope, id, props);
    const role = new iam.Role(this, "AgentReadOnly", {
      roleName: "AgentReadOnly",
      assumedBy: new iam.ArnPrincipal(props.trustedPrincipalArn),
      maxSessionDuration: Duration.hours(1),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName("ReadOnlyAccess")],
    });
    const deny = (actions: string[], resources = ["*"]) =>
      role.addToPolicy(new iam.PolicyStatement({ effect: iam.Effect.DENY, actions, resources }));
    deny([
      "secretsmanager:GetSecretValue",
      "secretsmanager:BatchGetSecretValue",
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:GetParameterHistory",
      "kms:Decrypt",
      "kms:GenerateDataKey*",
      "ecr:GetAuthorizationToken",
      "ec2:GetPasswordData",
      "cognito-idp:DescribeUserPoolClient",
      // No customer data.
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
      "dynamodb:Scan",
      "dynamodb:GetRecords",
      "rds-data:*",
      "athena:GetQueryResults",
    ]);
    deny(["apigateway:GET"], [`arn:${this.partition}:apigateway:*::/apikeys*`]);
    // Without a list, no object in any bucket can be read.
    deny(
      ["s3:GetObject", "s3:GetObjectVersion"],
      props.sensitiveBuckets?.length ? props.sensitiveBuckets.map((b) => `arn:${this.partition}:s3:::${b}/*`) : ["*"],
    );
    Tags.of(this).add("purpose", "claude-devops-agent");
  }
}
