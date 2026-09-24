import { beforeEach, describe, expect, it, vi } from 'vitest';

const permissions = vi.hoisted(() => ({
  get: vi.fn(),
  request: vi.fn(),
}));

vi.mock('expo-notifications', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    DENIED: 'denied',
    UNDETERMINED: 'undetermined',
  },
  getPermissionsAsync: permissions.get,
  requestPermissionsAsync: permissions.request,
}));

import {
  readNotificationPermission,
  requestNotificationPermission,
} from './notification-permissions';

describe('local notification permission', () => {
  beforeEach(() => vi.resetAllMocks());

  it('reads denied without requesting or registering a push token', async () => {
    permissions.get.mockResolvedValue({ status: 'denied' });
    await expect(readNotificationPermission()).resolves.toBe('DENIED');
    expect(permissions.request).not.toHaveBeenCalled();
  });

  it('requests permission only after the explicit caller action', async () => {
    permissions.request.mockResolvedValue({ status: 'granted' });
    await expect(requestNotificationPermission()).resolves.toBe('GRANTED');
    expect(permissions.request).toHaveBeenCalledTimes(1);
  });
});
