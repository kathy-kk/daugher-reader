import * as cdk from 'aws-cdk-lib';
import { PollyStack } from '../iac/pollyStack';

const app = new cdk.App();

new PollyStack(app, 'PollyStack', {
  env: { 
    account: process.env.AWS_ACCOUNT, 
    region: process.env.AWS_REGION 
  },
});