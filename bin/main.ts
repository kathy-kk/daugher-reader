import * as cdk from 'aws-cdk-lib';
import { PollyStack } from '../iac/pollyStack';
import { TextExtractStack } from '../iac/textExtractStack';

const app = new cdk.App();

const env = {
  account: process.env.AWS_ACCOUNT,
  region: process.env.AWS_REGION,
};

const pollyStack = new PollyStack(app, 'PollyStack', { env });

new TextExtractStack(app, 'TextExtractStack', {
  env,
  pollyApiUrl: pollyStack.apiUrl,
});