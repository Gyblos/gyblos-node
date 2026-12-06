import {
  PORTAL_COMMANDS,
  PORTAL_REQUEST_BACKSTOP_MS,
} from '@gyblos/buyer/portal-constants';
import { BUYER_PORTAL_PATHS } from '@gyblos/config/home-portal';

import { SERVICE } from './constants';

export const BUYER_PORTAL_SERVICE = {
  name: 'buyer portal',
  unit: 'gyblos-buyer-portal.service',
  label: 'com.gyblos.buyer-portal',
  description: 'Gyblos buyer portal',
  start: ['buyer', 'portal', PORTAL_COMMANDS.START, '--service-environment'],
  baselineBytes: 0,
  environmentFile: 'portalEnvironment',
  logFile: 'portalLog',
  taskName: 'Gyblos\\BuyerPortal',
  taskFile: 'buyer-portal-task.xml',
  taskScript: 'buyer-portal-service.cmd',
  supervisorCommand: ['buyer', 'portal', PORTAL_COMMANDS.SERVICE_RUN],
  pipePrefix: '\\\\.\\pipe\\gyblos-buyer-portal-',
  pipeFile: BUYER_PORTAL_PATHS.servicePipe,
  stopTimeoutSeconds:
    Math.ceil(PORTAL_REQUEST_BACKSTOP_MS / SERVICE.secondMs) +
    SERVICE.agentStopMarginSeconds,
  privateSettings: true,
} as const;
