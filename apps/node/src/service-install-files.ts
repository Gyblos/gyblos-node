import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import { ensurePrivateDirectory } from '@gyblos/runtime/private-file';

import { SERVICE, SERVICE_ERRORS, SERVICE_KINDS } from './constants';
import {
  ServiceError,
  type ServiceInput,
  type ServicePlan,
  type ServiceRole,
} from './service';
import { servicePipe } from './service-run';

export async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

const UTF16_BOM = Buffer.from('\ufeff', 'utf16le');

export async function writeServiceDefinition(
  input: ServiceInput,
  plan: ServicePlan,
  role: ServiceRole,
) {
  if (role.privateSettings && input.kind === SERVICE_KINDS.SYSTEMD_USER) {
    try {
      await ensurePrivateDirectory(
        buyerGatewayLayout({ GYBLOS_HOME: input.home }).root,
      );
    } catch {
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_UNREADABLE);
    }
  }
  await mkdir(dirname(plan.path), { recursive: true });
  const contents = plan.encoding
    ? Buffer.concat([UTF16_BOM, Buffer.from(plan.contents, plan.encoding)])
    : plan.contents;
  if (role.privateSettings) {
    if (
      input.kind === SERVICE_KINDS.SCHEDULED_TASK &&
      !(await servicePipe(input.home, true, role))
    )
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_UNREADABLE);
    await writeFile(plan.path, contents, {
      flag: 'wx',
      mode: SERVICE.unitMode,
    });
    try {
      for (const file of plan.extra ?? [])
        await writeFile(file.path, file.contents, {
          flag: 'wx',
          mode: SERVICE.unitMode,
        });
    } catch (error) {
      await rm(plan.path).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new ServiceError(SERVICE_ERRORS.ALREADY_INSTALLED);
      throw error;
    }
  } else {
    for (const file of plan.extra ?? [])
      await writeFile(file.path, file.contents, { mode: SERVICE.unitMode });
    await writeFile(plan.path, contents, {
      flag: 'wx',
      mode: SERVICE.unitMode,
    });
    if (input.kind === SERVICE_KINDS.SCHEDULED_TASK)
      await servicePipe(input.home, true, role);
  }
}
