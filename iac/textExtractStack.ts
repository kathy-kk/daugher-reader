import * as cdk from 'aws-cdk-lib';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import { WebSocketApi, WebSocketStage } from '@aws-cdk/aws-apigatewayv2-alpha';
import { WebSocketLambdaIntegration } from '@aws-cdk/aws-apigatewayv2-integrations-alpha';

export interface TextExtractStackProps extends cdk.StackProps {
  /**
   * Base URL of the PollyStack HTTP API (PollyStack.apiUrl). The text-extract
   * handler POSTs the OCR'd text here to get synthesized audio back.
   */
  readonly pollyApiUrl: string;
}

export class TextExtractStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: TextExtractStackProps) {
    super(scope, id, props);

    // Tracks active WebSocket connections: written on $connect, removed on
    // $disconnect. Not read by the extract handler today (it replies on the
    // same connection it was invoked on) but keeps connection state accurate
    // for future multi-subscriber broadcast and avoids postToConnection
    // errors piling up against long-dead connections.
    const connectionsTable = new dynamodb.Table(this, 'ConnectionsTable', {
      partitionKey: { name: 'connectionId', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl',
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const makeLogGroup = (name: string) => new logs.LogGroup(this, `${name}LogGroup`, {
      logGroupName: `/aws/lambda/TextExtractStack-${name}`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const connectHandlerLambda = new nodejs.NodejsFunction(this, 'ConnectHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/connectHandler.ts',
      handler: 'handler',
      logGroup: makeLogGroup('ConnectHandlerFunction'),
      timeout: cdk.Duration.seconds(10),
      memorySize: 128,
      environment: {
        CONNECTIONS_TABLE_NAME: connectionsTable.tableName,
      },
    });

    const disconnectHandlerLambda = new nodejs.NodejsFunction(this, 'DisconnectHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/disconnectHandler.ts',
      handler: 'handler',
      logGroup: makeLogGroup('DisconnectHandlerFunction'),
      timeout: cdk.Duration.seconds(10),
      memorySize: 128,
      environment: {
        CONNECTIONS_TABLE_NAME: connectionsTable.tableName,
      },
    });

    const textExtractHandlerLambda = new nodejs.NodejsFunction(this, 'TextExtractHandlerFunction', {
      runtime: lambda.Runtime.NODEJS_20_X,
      entry: 'src/lambda/textExtractHandler.ts',
      handler: 'handler',
      logGroup: makeLogGroup('TextExtractHandlerFunction'),
      timeout: cdk.Duration.seconds(29),
      memorySize: 512,
      environment: {
        CONNECTIONS_TABLE_NAME: connectionsTable.tableName,
        // The handler's own Lambda invoke URL isn't known until the stage is created,
        // so its POST-back target (Polly) is wired from a sibling stack instead.
        POLLY_API_URL: `${props.pollyApiUrl.replace(/\/$/, '')}/api/v1/synthesize`,
      },
    });

    connectionsTable.grantWriteData(connectHandlerLambda);
    connectionsTable.grantWriteData(disconnectHandlerLambda);
    connectionsTable.grantReadData(textExtractHandlerLambda);

    textExtractHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ['textract:DetectDocumentText'],
      resources: ['*'],
    }));

    // NOTE: each route needs its OWN WebSocketLambdaIntegration instance,
    // even when they target the same Lambda. @aws-cdk/aws-apigatewayv2-alpha
    // caches the integration the first time it's bound to a route and skips
    // re-running bind() (the step that grants API Gateway invoke permission)
    // on reuse — so sharing one instance across $default and extractFrame
    // silently left extractFrame's route without permission to invoke the
    // Lambda, meaning API Gateway matched the route but every invocation was
    // rejected before the function ever ran.
    const webSocketApi = new WebSocketApi(this, 'TextExtractWebSocketApi', {
      apiName: 'TextExtractGateway',
      connectRouteOptions: {
        integration: new WebSocketLambdaIntegration('ConnectIntegration', connectHandlerLambda),
      },
      disconnectRouteOptions: {
        integration: new WebSocketLambdaIntegration('DisconnectIntegration', disconnectHandlerLambda),
      },
      // Client sends {"action":"extractFrame", "image": "<base64 camera frame>"}.
      defaultRouteOptions: {
        integration: new WebSocketLambdaIntegration('TextExtractDefaultIntegration', textExtractHandlerLambda),
      },
    });

    webSocketApi.addRoute('extractFrame', {
      integration: new WebSocketLambdaIntegration('TextExtractFrameIntegration', textExtractHandlerLambda),
    });

    const stage = new WebSocketStage(this, 'ProdStage', {
      webSocketApi,
      stageName: 'prod',
      autoDeploy: true,
    });

    // Lets the handler push {text, audio} back down the socket via postToConnection.
    webSocketApi.grantManageConnections(textExtractHandlerLambda);

    new cdk.CfnOutput(this, 'WebSocketApiUrl', {
      value: stage.url,
      description: 'wss:// URL the camera client connects to.',
    });
  }
}
