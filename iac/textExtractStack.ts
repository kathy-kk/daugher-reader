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

    const httpApi = new HttpApi(this, 'TextExtractHttpApi', {
      apiName: 'TextExtractGateway',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [CorsHttpMethod.POST, CorsHttpMethod.OPTIONS],
        allowHeaders: ['Content-Type'],
      },
    });

    const textExtractIntegration = new HttpLambdaIntegration('TextExtractLambdaIntegration', textExtractHandlerLambda);

    httpApi.addRoutes({
      path: '/api/v1/extract',
      methods: [HttpMethod.POST],
      integration: textExtractIntegration,
    });

    new cdk.CfnOutput(this, 'ExtractApiUrl', {
      value: httpApi.apiEndpoint ?? 'Gateway Init Failed',
      description: 'Base URL the camera client POSTs a captured frame to (append /api/v1/extract).',
    });
  }
}
