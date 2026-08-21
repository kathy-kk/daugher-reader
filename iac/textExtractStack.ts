import * as cdk from 'aws-cdk-lib';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as iam from 'aws-cdk-lib/aws-iam';
import { CorsHttpMethod, HttpApi, HttpMethod } from '@aws-cdk/aws-apigatewayv2-alpha';
import { HttpLambdaIntegration } from '@aws-cdk/aws-apigatewayv2-integrations-alpha';

export interface TextExtractStackProps extends cdk.StackProps {
  /**
   * Base URL of the PollyStack HTTP API (PollyStack.apiUrl). The extract
   * handler POSTs the OCR'd text here to get a synthesized-audio URL back.
   */
  readonly pollyApiUrl: string;
}

export class TextExtractStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: TextExtractStackProps) {
    super(scope, id, props);

    const lambdaLogGroup = new logs.LogGroup(this, 'LambdaLogGroup', {
      logGroupName: '/aws/lambda/TextExtractStack-TextExtractHandlerFunction',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const textExtractHandlerLambda = new nodejs.NodejsFunction(this, 'TextExtractHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/textExtractHandler.ts',
      handler: 'handler',
      logGroup: lambdaLogGroup,
      timeout: cdk.Duration.seconds(29),
      memorySize: 512,
      environment: {
        POLLY_API_URL: `${props.pollyApiUrl.replace(/\/$/, '')}/api/v1/synthesize`,
      },
    });

    textExtractHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ['textract:DetectDocumentText'],
      resources: ['*'],
    }));

    // Polled by the frontend while the camera is watching (before Send is
    // pressed) — a cheap, Polly-free, S3-free check of whether the current
    // frame looks likely to OCR well, using Textract's own per-word
    // confidence instead of a second (client-side) OCR engine.
    const textReliableLogGroup = new logs.LogGroup(this, 'TextReliableLogGroup', {
      logGroupName: '/aws/lambda/TextExtractStack-TextReliableHandlerFunction',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const textReliableHandlerLambda = new nodejs.NodejsFunction(this, 'TextReliableHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/textReliableHandler.ts',
      handler: 'handler',
      logGroup: textReliableLogGroup,
      timeout: cdk.Duration.seconds(15),
      memorySize: 512,
    });

    textReliableHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ['textract:DetectDocumentText'],
      resources: ['*'],
    }));

    const httpApi = new HttpApi(this, 'TextExtractHttpApi', {
      apiName: 'TextExtractGateway',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [CorsHttpMethod.POST, CorsHttpMethod.OPTIONS],
        allowHeaders: ['Content-Type'],
      },
    });

    // NOTE: each route needs its OWN integration instance, even when
    // pointing at different Lambdas that happen to be fine sharing — the
    // underlying @aws-cdk/aws-apigatewayv2-alpha caches an integration the
    // first time it's bound to a route and skips re-granting invoke
    // permission on reuse (see textExtractHandlerLambda's history: reusing
    // one instance across two routes once left a route silently unable to
    // invoke its Lambda). Using two separate Lambdas here already avoids
    // that trap, but keep each integration scoped to exactly one route.
    httpApi.addRoutes({
      path: '/api/v1/extract',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('TextExtractLambdaIntegration', textExtractHandlerLambda),
    });

    httpApi.addRoutes({
      path: '/api/v1/reliable',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration('TextReliableLambdaIntegration', textReliableHandlerLambda),
    });

    new cdk.CfnOutput(this, 'ExtractApiUrl', {
      value: httpApi.apiEndpoint ?? 'Gateway Init Failed',
      description: 'Base URL the camera client POSTs to (append /api/v1/extract or /api/v1/reliable).',
    });
  }
}
