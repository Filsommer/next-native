// @next-native/push/client: the web's names (Notification, PushManager, the Badging API) for the app's notifications.
export type NotificationPermission = 'default' | 'denied' | 'granted';

export interface PushNotificationInfo {
  id: string;
  title: string;
  body: string;
  subtitle?: string;
  badge?: number;
  /** the URL a tap opens (the payload's `navigate`) */
  navigate?: string;
  /** the payload's `data` */
  data?: unknown;
  /** ms since 1970 */
  timestamp: number;
}

export interface PushClickInfo extends PushNotificationInfo {
  /** 'default' for a tap on the notification */
  action: string;
  /** whether its `navigate` route opened in the app */
  opened: boolean;
}

export interface NativePushSubscription {
  /** iOS `apns://<hex token>?topic=<bundle id>&env=sandbox|production`; Android
   *  `fcm://<Firebase project id>/<FCM token>?app=<application id>` */
  readonly endpoint: string;
  readonly platform: 'ios' | 'android';
  /** iOS: the APNs environment of the build; Android: always 'production' */
  readonly environment: 'sandbox' | 'production';
  readonly token: string;
  readonly topic: string;
  readonly expirationTime: null;
  /** what to POST to the server (createPush().routes()) */
  toJSON(): { endpoint: string; expirationTime: null; platform: 'ios' | 'android'; environment: 'sandbox' | 'production' };
  unsubscribe(): Promise<boolean>;
}

export declare class Notification {
  private constructor();
  static readonly permission: NotificationPermission;
  static requestPermission(options?: { provisional?: boolean }): Promise<NotificationPermission>;
}

export declare const pushManager: {
  subscribe(): Promise<NativePushSubscription>;
  getSubscription(): Promise<NativePushSubscription | null>;
  permissionState(): Promise<'granted' | 'denied' | 'prompt'>;
};

export declare function isSupported(): boolean;
export declare function setAppBadge(count?: number): Promise<unknown>;
export declare function clearAppBadge(): Promise<unknown>;

export declare const push: {
  isSupported(): boolean;
  onNotification(callback: (n: PushNotificationInfo) => void): () => void;
  onNotificationClick(callback: (n: PushClickInfo) => void): () => void;
  onSubscriptionChange(callback: (s: NativePushSubscription) => void): () => void;
  setForeground(mode: 'show' | 'hide'): Promise<unknown>;
  getLastNotification(): Promise<{ received: PushNotificationInfo | null; clicked: PushClickInfo | null }>;
  setAppBadge: typeof setAppBadge;
  clearAppBadge: typeof clearAppBadge;
};
export default push;
