import { expect, it } from 'vitest';
import { nextPermission, permissionAfterGrant, type SetupStatus } from '../src/permissions/permissionFlow';

const complete: SetupStatus = {
  notifications: true, exact: true, fullScreen: true, overlay: true, alarmChannel: true, alarmHeadsUp: true,
  reminderChannel: true, backgroundAllowed: true, microphone: true,
};

it('advances to the next missing permission only after confirming the previous grant', () => {
  const pending = { ...complete, notifications: false, fullScreen: false, microphone: false };
  expect(nextPermission(pending)?.key).toBe('notifications');
  expect(permissionAfterGrant(pending, 'notifications')).toBeUndefined();
  const afterNotification = { ...pending, notifications: true };
  expect(permissionAfterGrant(afterNotification, 'notifications')).toBe('fullScreen');
  const afterFullScreen = { ...afterNotification, fullScreen: true };
  expect(permissionAfterGrant(afterFullScreen, 'fullScreen')).toBe('microphone');
  expect(nextPermission(complete)).toBeUndefined();
});

it('accepts an unavailable microphone and keeps unchecked Android permissions pending', () => {
  expect(nextPermission({ ...complete, microphone: null })).toBeUndefined();
  const unchecked = { ...complete };
  Reflect.deleteProperty(unchecked, 'backgroundAllowed');
  expect(nextPermission(unchecked)?.key).toBe('backgroundAllowed');
  expect(permissionAfterGrant(unchecked, 'backgroundAllowed')).toBeUndefined();
});
