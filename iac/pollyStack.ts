import * as cdk from 'aws-cdk-lib';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as iam from 'aws-cdk-lib/aws-iam';
import { CorsHttpMethod, HttpApi, HttpMethod } from '@aws-cdk/aws-apigatewayv2-alpha';
import { HttpLambdaIntegration } from '@aws-cdk/aws-apigatewayv2-integrations-alpha';

export class PollyStack extends cdk.Stack {
  /** Base URL of the Polly HTTP API, exposed so other stacks (e.g. TextExtractStack) can call it. */
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    //S3 Storage Layer for Audio Caching
    const audioBucket = new s3.Bucket(this, 'DaughterStoryAudioBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // Use RETAIN for enterprise production
      autoDeleteObjects: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      lifecycleRules: [{
        expiration: cdk.Duration.days(7),
      }]
    });

    const lambdaLogGroup = new logs.LogGroup(this, 'LambdaLogGroup', {
      logGroupName: '/aws/lambda/PollyStack-PollyHandlerFunction',
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const pollyHandlerLambda = new nodejs.NodejsFunction(this, 'PollyHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/pollyHandler.ts',
      handler: 'handler',
      logGroup: lambdaLogGroup,
      timeout: cdk.Duration.seconds(29),
      memorySize: 256,
      environment: {
        BUCKET_NAME: audioBucket.bucketName,
      },
    });

    audioBucket.grantReadWrite(pollyHandlerLambda);
    
    pollyHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ['polly:SynthesizeSpeech'],
      resources: ['*'],
    }));

    const httpApi = new HttpApi(this, 'PollyAudioHttpApi', {
      apiName: 'PollyAudioGateway',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [CorsHttpMethod.POST, CorsHttpMethod.OPTIONS],
        allowHeaders: ['Content-Type'],
      },
    });

    const pollyIntegration = new HttpLambdaIntegration('PollyLambdaIntegration', pollyHandlerLambda);

    httpApi.addRoutes({
      path: '/api/v1/synthesize',
      methods: [HttpMethod.POST],
      integration: pollyIntegration,
    });

    this.apiUrl = httpApi.apiEndpoint;

    new cdk.CfnOutput(this, 'ApiGatewayUrl', {
      value: httpApi.apiEndpoint ?? 'Gateway Init Failed',
      description: 'The endpoint base URL for your frontend client to hit.',
    });
  }
}