export type CustomerNotificationPermission = 'GRANTED' | 'DENIED' | 'UNDETERMINED';

function normalized(status: string): CustomerNotificationPermission {
  if (status === 'granted') return 'GRANTED';
  if (status === 'denied') return 'DENIED';
  return 'UNDETERMINED';
}

export async function readNotificationPermission(): Promise<CustomerNotificationPermission> {
  const Notifications = await import('expo-notifications');
  return normalized((await Notifications.getPermissionsAsync()).status);
}

export async function requestNotificationPermission(): Promise<CustomerNotificationPermission> {
  const Notifications = await import('expo-notifications');
  return normalized((await Notifications.requestPermissionsAsync()).status);
}
