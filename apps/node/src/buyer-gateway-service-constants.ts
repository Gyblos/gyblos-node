import {
  GATEWAY_COMMANDS,
  GATEWAY_REQUEST_BACKSTOP_MS,
} from '@gyblos/buyer/gateway-constants';
import { BUYER_GATEWAY_PATHS } from '@gyblos/config/home-gateway';

import { SERVICE } from './constants';

export const BUYER_GATEWAY_SERVICE = {
  name: 'buyer gateway',
  unit: 'gyblos-buyer-gateway.service',
  label: 'com.gyblos.buyer-gateway',
  description: 'Gyblos buyer gateway',
  start: ['buyer', 'gateway', GATEWAY_COMMANDS.START, '--service-environment'],
  baselineBytes: 0,
  environmentFile: 'gatewayEnvironment',
  logFile: 'gatewayLog',
  taskName: 'Gyblos\\BuyerGateway',
  taskFile: 'buyer-gateway-task.xml',
  taskScript: 'buyer-gateway-service.cmd',
  supervisorCommand: ['buyer', 'gateway', GATEWAY_COMMANDS.SERVICE_RUN],
  pipePrefix: '\\\\.\\pipe\\gyblos-buyer-gateway-',
  pipeFile: BUYER_GATEWAY_PATHS.servicePipe,
  stopTimeoutSeconds:
    Math.ceil(GATEWAY_REQUEST_BACKSTOP_MS / SERVICE.secondMs) +
    SERVICE.agentStopMarginSeconds,
  privateSettings: true,
} as const;
