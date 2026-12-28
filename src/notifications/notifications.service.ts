import { rideCardContent } from './ride-card-content';
import { NotificationPreparation, NotificationPreparationLane } from './notification-preparation';
import { backgroundSql } from '../database/background-sql-budget';
import { availableAccountSql } from '../users/account-availability';
import { issueRideRingPermit, readRideRingPermit, needsRideRingPermit } from './ride-ring-permit';
import { DRIVER_PAYMENT_NOTIFICATION_TYPE } from './driver-payment-notification';
import { cashDeclarationRelevantSql } from './cash-declaration-policy';
import { sequentialInvitationSql, REQUEST_RESPONSE_MS } from '../trip-requests/dispatch/sequential-policy';
import { nearbyRequestDriverVisibilitySql } from '../trip-requests/request-proximity';
import { sendBoundedFirebase, prewarmFirebaseAccessToken } from './bounded-firebase-send';
import { FirebaseDeliveryError } from './firebase-delivery-error';
import { boundedFirebaseCredential } from './firebase-credential';
import { recoverUnacknowledgedRides } from './recover-unacknowledged-ride';
import { nativeAndroidDriverPush } from './native-android-driver-push';
import { rescueSupportPushAllowed } from '../support/rescue-support-notifications';
import { fieldRequestPushAllowed } from '../partners/field-request-notifications';
import { ownPushClaim, heartbeatPushClaim, renewPushClaim, saveNotificationResult, isRetryPushClaim } from './notification-push-claim';
import { claimTransactionalPushNotifications, URGENT_NOTIFICATION_TYPES } from './transactional-push-queue';
import { retryPushBatch } from './retry-push-batch';
import { saveExpoReceiptResult } from './expo-receipt-result';
import { enqueueTransactionalNotification } from './transactional-notification';
import { PUSH_RETRY_ELIGIBLE_SQL, recordPushFailure, urgentPushWorkers } from './push-retry-policy';
import { isAppUpdateDeliverable } from '../app-updates/app-update-dispatch.service';
import { installationUpdateToken } from '../app-updates/installation-update.policy';
import { drainMobileCampaigns, mobileCampaignToken } from '../mobile-operations/mobile-campaign-delivery';
import { isRideResponseDeliverable } from './ride-response-delivery';
import { androidDriverBackup, androidDriverBackupTtl } from './android-driver-backup';
import { isNearbyRingingRequest, prepareNearbyRequestRinging, reconcileNearbyRequestCooldowns } from './nearby-request-cooldown';
import { isTripReminderDeliverable } from './trip-reminder-delivery';
import { isStaleLocationReminderDeliverable } from '../trip-requests/dispatch/stale-location-reminder';
import {
  initializeApp,
  type App,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getMessaging, type MulticastMessage } from 'firebase-admin/messaging';
import { createHash, randomUUID } from 'node:crypto';
import { Injectable, OnModuleInit, OnApplicationBootstrap, OnModuleDestroy, Logger, Optional } from '@nestjs/common';
import { RideAlertRealtime } from './ride-alert-realtime.service';
import { claimRideRealtimeBatch } from './ride-realtime-delivery';
import { iosDriverPush } from './ios-driver-push';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { In, MoreThan, Repository } from 'typeorm';
import {
  Notification,
  NotificationStatus,
} from './entities/notification.entity';
import { User, UserRole, UserStatus } from '../users/entities/user.entity';
import { canReceiveDriverRequests, DRIVER_REQUEST_NOTIFICATION_TYPES, isDriverRequestNotification } from './driver-request-policy';
import { resolveDriverRequestOwner } from './driver-request-owner';
import { readPushRecipient } from './read-push-recipient';
import { isProfileNameReviewDeliverable } from '../users/profile-name/profile-name-delivery';
import { sharedTripAlertIsDeliverable } from '../trip-requests/dispatch/shared-trip-alert';
import { isTripStartDeliverable } from './trip-start-delivery';
import { isPassengerStopCancellationDeliverable } from './passenger-stop-cancellation-delivery';
import { AUTOMATIC_RIDE_NOTIFICATION_TYPES, isRideProgressDeliverable } from './ride-progress-delivery';
import { DriverPayout } from '../driver-settlements/entities/driver-payout.entity';
import { WalletWithdrawal } from '../wallet/entities/wallet-withdrawal.entity';
import { ReferralWithdrawal } from '../referrals/entities/referral-withdrawal.entity';
import { KycDocument } from '../users/entities/kyc-document.entity';
import { LATEST_IDENTITY_ORDER } from '../users/profile-state';
import { PaymentTransaction } from '../payments/entities/payment-transaction.entity';
import { PawaPayRefund } from '../payments/entities/pawapay-refund.entity';
import {
  TripRequest,
  TripRequestStatus,
} from '../trip-requests/entities/trip-request.entity';

import { AUTOMATIC_NOTIFICATION_COOLDOWN_MS } from './active-push-users';
const EXPO_PUSH_API_URL = 'https://exp.host/--/api/v2/push/send';
const EXPO_PUSH_RECEIPTS_API_URL =
  'https://exp.host/--/api/v2/push/getReceipts';
const PUSH_DELIVERY_TIMEOUT_MS = 10_000;
const CRITICAL_RETRY_DELAY_MS = 5 * 60 * 1000;
const CRITICAL_RETRY_WINDOW_MS = 72 * 60 * 60 * 1000;
const CRITICAL_RETRY_BATCH_SIZE = 25;
const EXPO_RECEIPT_DELAY_MS = 15 * 60 * 1000;
const EXPO_RECEIPT_WINDOW_MS = 24 * 60 * 60 * 1000;
const EXPO_RECEIPT_BATCH_SIZE = 100;
const EXPO_TICKET_PREFIX = 'expo-ticket:';
const EXPO_RECEIPT_OK_PREFIX = 'expo-receipt-ok:';
const EXPO_RECEIPT_CHECKING = 'EXPO_RECEIPT_CHECKING';
const CRITICAL_NOTIFICATION_TYPES = [
  'driver_trip_revenue',
  'driver_booking_earning_confirmed',
  'trip_request_driver_overdue',
] as const;

/**
 * Suivi courant des trajets et des demandes de trajet: indispensable dans
 * l'application mobile, mais ces notifications noieraient les alertes
 * importantes dans une boite de reception de back-office.
 */
const ROUTINE_TRIP_NOTIFICATION_TYPES = [
  'daily_engagement',
  'destination_proximity',
  'driver_arrived_destination',
  'driver_near_destination',
  'driver_near_pickup',
  'driver_offer',
  'dropoff_confirmed',
  'dropoff_confirmed_automatically',
  'dropoff_confirmed_by_driver',
  'dropoff_requested_by_passenger',
  'offer_accepted',
  'parties_nearby',
  'passenger_boarding_uncertain',
  'passenger_destination_proximity',
  'passenger_near_destination',
  'passenger_no_show',
  'passenger_ready_pickup',
  'pickup_confirmed',
  'pickup_confirmed_automatically',
  'pickup_confirmed_by_driver',
  'pickup_confirmed_by_passenger',
  'private_trip_cancelled',
  'ride_confirmation_required',
  'arrival_confirmation_requested',
  'trip_departure_reminder',
  'trip_expired',
  'trip_expiring_soon',
  'trip_paused',
  'trip_recommendation',
  'trip_request',
  'trip_request_nearby',
  'trip_request_accepted',
  'trip_request_expired',
  'trip_request_expiring',
  'trip_request_reopened',
  'trip_started',
] as const;

export type NotificationScope = 'all' | 'critical';

function inboxItem(row: Notification) {
  const { id, userId, title, body, data, isAutomatic, status, isRead, readAt,
    isActive, createdAt, updatedAt } = row;
  return { id, userId, title, body, data, isAutomatic, status, isRead, readAt,
    isActive, createdAt, updatedAt };
}

interface ExpoPushTicket {
  status?: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

interface ExpoPushResponse {
  data?: ExpoPushTicket | ExpoPushTicket[];
  errors?: Array<{ message?: string; code?: string }>;
}

interface ExpoPushReceiptsResponse {
  data?: Record<string, ExpoPushTicket>;
  errors?: Array<{ message?: string; code?: string }>;
}

@Injectable()
export class NotificationService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(NotificationService.name);
  private firebaseApp: App;
  private dispatchingTransactionalNotifications = false;
  private retryingCriticalNotifications = false;
  private dispatchingUrgentNotifications = false;
  private urgentWorkers = 0;
  private dispatchingRealtime = false;
  private stopping = false;
  private urgentWakePending = false;
  private urgentWake?: NodeJS.Immediate;
  private warmingFirebase = false;
  private notificationPreparation?: NotificationPreparation;

  private prepareInLane<T>(lane: NotificationPreparationLane, work: () => Promise<T>): Promise<T> {
    this.notificationPreparation ??= new NotificationPreparation();
    return this.notificationPreparation.run(lane, () => backgroundSql(this.notificationRepository.manager,
      lane === 'standard' ? 'maintenance' : 'delivery', work));
  }

  constructor(
    private configService: ConfigService,
    @InjectRepository(Notification)
    private readonly notificationRepository: Repository<Notification>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    @InjectRepository(TripRequest)
    private readonly tripRequestRepository: Repository<TripRequest>,
    @Optional() private readonly rideAlerts?: RideAlertRealtime,
  ) {}

  onModuleInit() {
    const projectId = this.configService.get<string>('FCM_PROJECT_ID');
    const privateKeyBase64 = this.configService.get<string>('FCM_PRIVATE_KEY');
    const clientEmail = this.configService.get<string>('FCM_CLIENT_EMAIL');
    const credentialsBase64 = this.configService.get<string>(
      'FCM_CREDENTIALS_BASE64',
    );

    if (credentialsBase64) {
      // Option 1: Utiliser le fichier JSON complet encodé en base64
      try {
        const credentialsJson = Buffer.from(
          credentialsBase64,
          'base64',
        ).toString('utf-8');
        const credentials = JSON.parse(credentialsJson) as ServiceAccount;
        this.firebaseApp = initializeApp({
          credential: boundedFirebaseCredential(credentials),
          projectId: (credentials as ServiceAccount & { project_id?: string }).projectId ?? (credentials as { project_id?: string }).project_id ?? projectId,
        });
        this.logger.log('FCM initialized successfully with base64 credentials');
        return;
      } catch (error) {
        this.logger.error('Error parsing FCM credentials from base64:', error);
      }
    }

    // Option 2: Utiliser les credentials individuels (avec privateKey en base64)
    if (projectId && privateKeyBase64 && clientEmail) {
      try {
        // Décoder la clé privée depuis base64
        const privateKey = Buffer.from(privateKeyBase64, 'base64').toString(
          'utf-8',
        );

        this.firebaseApp = initializeApp({
          projectId,
          credential: boundedFirebaseCredential({
            projectId,
            privateKey: privateKey.replace(/\\n/g, '\n'),
            clientEmail,
          }),
        });
        this.logger.log(
          'FCM initialized successfully with individual credentials',
        );
      } catch (error) {
        this.logger.error(
          'Error initializing FCM with individual credentials:',
          error,
        );
      }
    }
  }

  onApplicationBootstrap(): void {
    // Never block HTTP readiness on Google or send a notification to warm credentials.
    if (process.env.NODE_ENV !== 'test') void this.prewarmFirebase();
  }

  @Cron('*/30 * * * * *')
  async prewarmFirebase(): Promise<void> {
    if (this.stopping || this.warmingFirebase || !this.firebaseApp) return;
    this.warmingFirebase = true;
    try { await prewarmFirebaseAccessToken(this.firebaseApp); }
    catch { this.logger.warn('FCM credential prewarm unavailable; normal bounded delivery remains active.'); }
    finally { this.warmingFirebase = false; }
  }

  onModuleDestroy(): void {
    this.stopping = true;
    this.urgentWakePending = false;
    if (this.urgentWake) clearImmediate(this.urgentWake);
    this.urgentWake = undefined;
  }

  async sendNotification(
    fcmToken: string,
    title: string,
    body: string,
    data?: Record<string, any>,
    userId?: string,
  ): Promise<boolean> {
    return this.sendNotificationInternal(
      fcmToken,
      title,
      body,
      data,
      userId,
      false,
    );
  }

  /**
   * Persists the notification even if no current device token is available.
   * Critical financial notifications can then be delivered after the app
   * registers a fresh token, while remaining visible in the in-app inbox.
   */
  async sendNotificationToUser(
    userId: string,
    title: string,
    body: string,
    data?: Record<string, any>,
  ): Promise<boolean> {
    const user = await this.userRepository.findOne({
      where: { id: userId },
      select: ['id', 'fcmToken'],
    });
    return this.sendNotificationInternal(
      user?.fcmToken?.trim() ?? '',
      title,
      body,
      data,
      userId,
      false,
    );
  }

  async sendAutomaticNotification(
    fcmToken: string,
    title: string,
    body: string,
    data: Record<string, any> | undefined,
    userId: string,
  ): Promise<boolean> {
    if (!userId) {
      this.logger.warn(
        'Automatic notification skipped because userId is missing',
      );
      return false;
    }

    return this.notificationRepository.manager.transaction(async manager => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`zwanga:automatic-push:${userId}`]);
      const notifications = manager.getRepository(Notification);
      if (!await this.canSendAutomaticNotification(userId, notifications)) return false;
      // Enqueue while holding the per-user lock; the existing outbox delivers after commit.
      await notifications.save(notifications.create({
        userId, fcmToken, title, body, data: data ?? null, isAutomatic: true,
        status: NotificationStatus.PENDING,
        eventKey: data?.type === 'daily_engagement'
          ? `automatic:${userId}:daily:${new Date(Date.now() + 3600000).toISOString().slice(0, 10)}`
          : `automatic:${userId}:${randomUUID()}`,
      }));
      return true;
    });
  }

  private async canSendAutomaticNotification(userId: string, repository = this.notificationRepository): Promise<boolean> {
    const since = new Date(Date.now() - AUTOMATIC_NOTIFICATION_COOLDOWN_MS);
    const existingNotification = await repository.findOne({
      where: {
        userId,
        isAutomatic: true,
        // Failed durable work is retried by the outbox, not duplicated by another cron.
        status: In([NotificationStatus.PENDING, NotificationStatus.SENT, NotificationStatus.FAILED]),
        createdAt: MoreThan(since),
      },
      order: { createdAt: 'DESC' },
      select: ['id'],
    });

    return !existingNotification;
  }

  private async sendNotificationInternal(
    fcmToken: string,
    title: string,
    body: string,
    data?: Record<string, any>,
    userId?: string,
    isAutomatic = false,
  ): Promise<boolean> {
    // Ride-progress workers must not wait on provider HTTP. Stable keys also
    // prevent duplicate pushes when the same GPS transition is retried.
    if (userId && data?.bookingId && AUTOMATIC_RIDE_NOTIFICATION_TYPES.includes(data.type)) {
      // This path only appends one outbox row: the INSERT is already atomic.
      // Keep the stable key and await persistence, without BEGIN/COMMIT round
      // trips. If the repository belongs to a business transaction, its manager
      // still participates in that transaction; delivery remains deferred.
      await enqueueTransactionalNotification(this.notificationRepository.manager, {
        eventKey: `ride-progress:${data.bookingId}:${data.type}:${userId}`,
        userId, title, body, data,
      });
      return true;
    }
    // Créer l'enregistrement de notification en base de données
    const notification = this.notificationRepository.create({
      userId: userId || null,
      fcmToken,
      title,
      body,
      data: data || null,
      isAutomatic,
      status: NotificationStatus.PENDING,
    });

    // Sauvegarder la notification en attente
    const savedNotification =
      await this.notificationRepository.save(notification);

    return this.deliverSavedNotification(savedNotification);
  }

  /** Resolve fresh state after admission, never cache authorization across sends. */
  private async prepareSavedNotification(
    savedNotification: Notification,
    revalidate = false,
  ): Promise<string | null> {
    if ((savedNotification.data?.type === 'rescue_support_alert' || savedNotification.data?.type === 'safety_admin_alert') &&
        !await rescueSupportPushAllowed(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'RESCUE_SUPPORT_NO_LONGER_RELEVANT');
      return null;
    }
    if (!await fieldRequestPushAllowed(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'FIELD_REQUEST_NO_LONGER_RELEVANT');
      return null;
    }
    if (savedNotification.data?.type === 'profile_name_review' &&
        !await isProfileNameReviewDeliverable(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'PROFILE_NAME_REVIEW_NO_LONGER_RELEVANT');
      return null;
    }
    if (revalidate && !await this.isCriticalNotificationStillDeliverable(savedNotification)) {
      await this.suppressCriticalNotification(savedNotification,
        isRetryPushClaim(savedNotification) && !savedNotification.eventKey
          ? 'Notification critique obsolete: demande de trajet non recuperable'
          : 'Notification transactionnelle remplacée par un état plus récent');
      return null;
    }
    if (!revalidate && AUTOMATIC_RIDE_NOTIFICATION_TYPES.includes(savedNotification.data?.type) &&
        !await isRideProgressDeliverable(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'RIDE_PROGRESS_NO_LONGER_RELEVANT');
      return null;
    }
    if (!revalidate && savedNotification.data?.type === 'trip_started' &&
        !await isTripStartDeliverable(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'TRIP_START_PASSENGER_NO_LONGER_ELIGIBLE');
      return null;
    }
    if (savedNotification.data?.type === 'mobile_campaign') {
      const token = !savedNotification.userId && this.configService.get('MOBILE_OPERATIONS_ENABLED') === 'true' && this.configService.get('MOBILE_CAMPAIGNS_ENABLED') === 'true'
        ? await mobileCampaignToken(this.notificationRepository.manager, savedNotification.data) : null;
      if (!token) { await this.suppressCriticalNotification(savedNotification, 'MOBILE_CAMPAIGN_NO_LONGER_ELIGIBLE'); return null; }
      savedNotification.fcmToken = token;
    }
    if (savedNotification.data?.type === 'app_update' && savedNotification.data?.installationId) {
      // Resolve the fresh token again at the last boundary, including retries.
      const token = this.configService.get<string>('APP_UPDATES_ENABLED') === 'true'
        ? await installationUpdateToken(this.notificationRepository.manager, savedNotification.data) : null;
      if (!token) {
        await this.suppressCriticalNotification(savedNotification, 'INSTALLATION_UPDATE_NO_LONGER_ELIGIBLE');
        return null;
      }
      savedNotification.fcmToken = token;
    }
    const driverRequest = isDriverRequestNotification(savedNotification.data);
    if (driverRequest && !savedNotification.userId) {
      await this.suppressCriticalNotification(savedNotification, 'DRIVER_REQUEST_RECIPIENT_REQUIRED');
      return null;
    }
    // A queued token snapshot is not proof that the device still belongs to this account.
    let exclusivePushToken = false;
    if (savedNotification.userId) {
      const owner = await readPushRecipient(this.userRepository, savedNotification.userId);
      // Recheck at delivery, including retries: eligibility may have changed since enqueueing.
      if (driverRequest && !canReceiveDriverRequests(owner)) {
        await this.suppressCriticalNotification(savedNotification, 'DRIVER_REQUEST_RECIPIENT_REQUIRED');
        return null;
      }
      savedNotification.fcmToken = owner?.fcmToken?.trim() ?? '';
      exclusivePushToken = owner?.hasExclusivePushToken === true;
    }
    if (driverRequest) {
      let passengerId: string | undefined;
      try {
        passengerId = await resolveDriverRequestOwner(this.notificationRepository.manager, savedNotification.data);
      } catch {
        await this.markNotificationFailed(savedNotification, 'DRIVER_REQUEST_OWNER_CHECK_FAILED');
        return null;
      }
      if (!passengerId || passengerId === savedNotification.userId) {
        await this.suppressCriticalNotification(savedNotification,
          passengerId ? 'DRIVER_REQUEST_SELF_NOTIFICATION' : 'DRIVER_REQUEST_OWNER_UNAVAILABLE');
        return null;
      }
      // Preserve ownership on legacy retries and on both FCM/APNs payloads.
      savedNotification.data = { ...savedNotification.data, passengerId, notificationId: savedNotification.id };
    }
    const pushToken = savedNotification.fcmToken?.trim();
    if (!pushToken) {
      await this.markNotificationFailed(
        savedNotification,
        'Aucun token push actif pour cet utilisateur',
      );
      return null;
    }
    if (savedNotification.userId && !exclusivePushToken) {
      await this.markNotificationFailed(savedNotification, 'PUSH_TOKEN_OWNERSHIP_AMBIGUOUS');
      return null;
    }
    if (isNearbyRingingRequest(savedNotification.data) &&
        !await prepareNearbyRequestRinging(this.notificationRepository.manager, savedNotification)) {
      await this.suppressCriticalNotification(savedNotification, 'NEARBY_REQUEST_INVALID_OR_HANDLED');
      return null;
    }
    if (!await renewPushClaim(this.notificationRepository, savedNotification)) return null;
    return pushToken;
  }

  private async deliverSavedNotification(
    savedNotification: Notification,
    queued = false,
  ): Promise<boolean> {
    const preparationStartedAt = Date.now();
    let pushToken = '';
    try {
      const token = queued
        ? await this.prepareInLane(URGENT_NOTIFICATION_TYPES.includes(savedNotification.data?.type) ? 'urgent' : 'standard',
          () => this.stopping ? Promise.resolve(null) : this.prepareSavedNotification(savedNotification, true))
        : await this.prepareSavedNotification(savedNotification);
      if (!token) return false;
      pushToken = token;
      this.logger.debug(
        `Sending notification through ${this.isExpoPushToken(pushToken) ? 'Expo' : 'FCM'} - Title: ${savedNotification.title}`,
      );
      if (URGENT_NOTIFICATION_TYPES.includes(savedNotification.data?.type))
        this.logger.log(`URGENT_PUSH_PREFLIGHT notificationId=${savedNotification.id} elapsedMs=${Date.now() - preparationStartedAt}`);
      const messageId = this.isExpoPushToken(pushToken)
        ? await this.sendExpoPushNotification(savedNotification, pushToken)
        : await this.sendFirebaseNotification(savedNotification, pushToken);

      // Mettre à jour la notification avec le statut de succès
      savedNotification.status = NotificationStatus.SENT;
      savedNotification.messageId = messageId;
      savedNotification.errorMessage = null;
      savedNotification.pushRetryAt = null;
      savedNotification.pushPermanentFailure = false;
      const completed = await saveNotificationResult(this.notificationRepository, savedNotification);

      // Realtime has its own durable claim and never waits for this HTTP send.

      this.logger.log(
        `Notification sent successfully - Title: ${savedNotification.title}, MessageId: ${messageId}`,
      );
      return completed;
    } catch (error) {
      const message = this.getErrorMessage(error);
      if (savedNotification.data?.type === 'mobile_campaign' && this.isInvalidPushTokenError(error))
        savedNotification.data = { ...savedNotification.data, deliveryFailureCode: 'INVALID_PUSH_TOKEN' };
      await this.markNotificationFailed(savedNotification, message, error);
      if (this.isInvalidPushTokenError(error)) {
        await this.clearInvalidPushToken(savedNotification.userId, pushToken);
        await this.clearInvalidInstallationToken(
          savedNotification,
          pushToken,
          (error as { code?: string })?.code ===
            'messaging/invalid-registration-token'
            ? 'malformed'
            : undefined,
        );
      }
      if (error instanceof FirebaseDeliveryError) {
        const { phase, transient, timeoutMs, httpStatus } = error.details;
        const diagnostic = `FCM_DELIVERY_FAILED notificationId=${savedNotification.id} reason=${message} phase=${phase} transient=${transient} timeoutMs=${timeoutMs ?? 'n/a'} httpStatus=${httpStatus ?? 'n/a'}`;
        // A provider deadline is recoverable, not a process crash. Keep the
        // durable FAILED row, original event id/deadline and existing retry lane.
        if (transient) this.logger.warn(diagnostic);
        else this.logger.error(diagnostic);
      } else {
        this.logger.error(
          `Error sending notification: ${message}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
      return false;
    }
  }

  private async sendFirebaseNotification(
    notification: Notification,
    pushToken: string,
  ): Promise<string> {
    const savedNotification = notification;
    notification = this.withRideRingPermit(notification);
    if (!this.firebaseApp) {
      throw new Error('FCM non configuré sur le serveur');
    }
    const send = (message: import('firebase-admin/messaging').Message) =>
      URGENT_NOTIFICATION_TYPES.includes(notification.data?.type) || isRetryPushClaim(notification)
        ? sendBoundedFirebase(this.firebaseApp, message, undefined,
          // Invitations expire; a booking/decision can remain useful as a quiet
          // card after its ring window. Keep that existing recovery behavior.
          ['driver_dispatch_offer', 'trip_request_nearby'].includes(notification.data?.type)
            ? Date.parse(this.driverRingUntil(notification)) : undefined)
        : getMessaging(this.firebaseApp).send(message);
    if (notification.data?.type === 'safety_admin_alert') {
      return send({ token: pushToken, notification: { title: notification.title, body: notification.body },
        data: this.stringifyNotificationData(notification.data),
        android: { priority: 'high', ttl: 60_000, notification: { channelId: 'zwanga_default', tag: notification.id } },
        apns: { headers: { 'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now()/1000) + 60) },
          payload: { aps: { sound: 'default' } } } });
    }
    if (notification.data?.type === 'mobile_campaign' || notification.data?.type === 'profile_name_review') {
      const ttl = Math.max(0, Math.min(3600, Math.floor((Date.parse(notification.data.expiresAt) - Date.now()) / 1000)));
      return send({ token: pushToken, notification: { title: notification.title, body: notification.body },
        data: this.stringifyNotificationData(notification.data),
        android: { priority: 'normal', ttl: ttl * 1000, notification: { channelId: 'zwanga_default', tag: notification.id } },
        apns: { headers: { 'apns-priority': '5', 'apns-expiration': String(Math.floor(Date.now()/1000)+ttl), 'apns-collapse-id': notification.id } } });
    }
    if (notification.data?.type === 'app_update') {
      return send({ token: pushToken,
        notification: { title: notification.title, body: notification.body },
        data: this.stringifyNotificationData(notification.data),
        android: { priority: 'normal', ttl: 86_400_000, notification: { channelId: 'zwanga_default' } },
        apns: { headers: { 'apns-expiration': String(Math.floor(Date.now() / 1000) + 86_400) }, payload: { aps: { sound: 'default' } } },
      });
    }
    // Resolve capabilities once per send, never cache them across token rotations/retries.
    const nearbyAlert = this.isNearbyRequestRing(notification);
    const passengerResponse = this.isPassengerRideResponse(notification);
    const clientVersion = this.isDriverRingInvitation(notification) || nearbyAlert || passengerResponse
      ? await this.ringClientVersion(notification, pushToken) : 0;
    const version = this.isDriverRingInvitation(notification) ? clientVersion : 0;
    if (version === 6 || (nearbyAlert && clientVersion === 6)) {
      // Preserve existing durable v6 delivery telemetry, but never persist the capability.
      savedNotification.data = { ...savedNotification.data, nativeDeliveryVersion: 6 };
      notification.data = { ...notification.data, nativeDeliveryVersion: 6 };
      return send(nativeAndroidDriverPush(notification, pushToken, this.driverRingUntil(notification)));
    }
    if (version === 5 || ((nearbyAlert || passengerResponse) && clientVersion === 5)) {
      const iosNotification = this.isPassengerRideResponse(notification)
        ? { ...notification, data: this.passengerRingData(notification) } : notification;
      return send(iosDriverPush(iosNotification, pushToken, this.driverRingUntil(notification)));
    }
    if (version > 0) {
      const ringUntil = version >= 2 ? this.driverRingUntil(notification) : undefined;
      // v1-v3 stay headless. v4 adds a quiet native Expo safety card while
      // Notifee owns the sound and interactive card if the JS task runs.
      const data = { ...notification.data, actionProtocol: 'driver-v1', invitationText: notification.body,
        ...(ringUntil ? { ringVersion: 'v2', ringUntil } : {}) };
      return send({ token: pushToken,
        data: this.stringifyNotificationData(version >= 4 ? androidDriverBackup(notification, data) : data),
        android: { priority: 'high', ttl: version >= 4 ? androidDriverBackupTtl(notification) : this.driverNotificationTtl(notification, ringUntil) * 1000 },
      });
    }
    const passengerRing = passengerResponse && clientVersion >= 2;
    const nearbyVersion = nearbyAlert ? clientVersion : 0;
    const nearbyRing = nearbyVersion >= 2;
    // Capability registration may be delayed, or invalidated by token rotation.
    // Preserve an OS-visible alert for those devices instead of relying on JS.
    const ordinaryDriverAlert = this.isDriverRingInvitation(notification) || this.isNearbyRequestRing(notification);
    if (nearbyVersion >= 3) {
      // Local Notifee owns the finite ringtone. FCM alert sound has
      // no playback timeout (TTL only bounds delivery), so never play it twice.
      const ringUntil = this.driverRingUntil(notification);
      return send({ token: pushToken,
        data: this.stringifyNotificationData(nearbyVersion >= 4
          ? androidDriverBackup(notification, { ...notification.data, delivery: 'driver-phone-v3', invitationText: notification.body, ringUntil })
          : { ...notification.data, delivery: 'driver-phone-v3', invitationText: notification.body, ringUntil }),
        android: { priority: 'high', ttl: nearbyVersion >= 4 ? androidDriverBackupTtl(notification) : this.driverNotificationTtl(notification, ringUntil) * 1000 },
      });
    }
    return send({
      token: pushToken,
      notification: rideCardContent(notification),
      data: this.stringifyNotificationData(passengerRing
        ? this.passengerRingData(notification) : nearbyRing
          ? { ...notification.data, ringUntil: this.driverRingUntil(notification) } : notification.data),
      ...(passengerRing || nearbyRing ? { android: { priority: 'high' as const,
        ttl: nearbyRing ? this.driverNotificationTtl(notification, this.driverRingUntil(notification)) * 1000 : 60_000,
        notification: { channelId: 'booking-ring-v2', sound: 'driver_ring',
          tag: nearbyRing ? `request-nearby-${notification.data?.tripRequestId}`
            : `ride-response-${notification.data?.bookingId ?? notification.data?.tripRequestId}`, visibility: 'private' as const } } }
        : ordinaryDriverAlert ? { android: { priority: 'high' as const,
          ttl: this.driverNotificationTtl(notification, this.driverRingUntil(notification)) * 1000,
          notification: { channelId: 'zwanga_default', sound: 'default', visibility: 'private' as const,
            tag: `${notification.data?.type}-${notification.data?.offerId ?? notification.data?.bookingId ?? notification.data?.tripRequestId}` } } } : {}),
    });
  }

  private async sendExpoPushNotification(
    notification: Notification,
    pushToken: string,
  ): Promise<string> {
    notification = this.withRideRingPermit(notification);
    const nearbyAlert = this.isNearbyRequestRing(notification);
    const passengerResponse = this.isPassengerRideResponse(notification);
    const clientVersion = this.isDriverRingInvitation(notification) || nearbyAlert || passengerResponse
      ? await this.ringClientVersion(notification, pushToken) : 0;
    const version = this.isDriverRingInvitation(notification) ? clientVersion : 0;
    const driverActions = version > 0;
    const passengerRing = passengerResponse && clientVersion >= 2;
    const nearbyRing = nearbyAlert && clientVersion >= 2;
    // APNs can request a bundled sound independently of interactive JS support.
    // An older iOS binary without the file falls back to the system sound. Keep
    // categories and time-sensitive entitlement usage gated by client capability.
    const driverRing = this.isDriverRingInvitation(notification);
    const longRing = driverRing || passengerRing || nearbyRing;
    const timeSensitive = version >= 2 || passengerRing || nearbyRing;
    const ringUntil = driverRing || nearbyAlert ? this.driverRingUntil(notification) : undefined;
    const response = await fetch(EXPO_PUSH_API_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        to: pushToken,
        ...rideCardContent(notification),
        data: driverActions ? { ...notification.data, actionProtocol: 'driver-v1',
          ...(version >= 2 ? { ringVersion: 'v2', ringUntil } : {}) }
          : passengerRing ? this.passengerRingData(notification)
          : nearbyAlert ? { ...notification.data, ringUntil } : notification.data ?? undefined,
        ...(driverActions ? { categoryId: version >= 2 ? 'driver-offer-v2' : 'driver-offer-v1' } : {}),
        ...(driverRing || nearbyAlert ? { ttl: this.driverNotificationTtl(notification, ringUntil) } : {}),
        ...(timeSensitive ? { interruptionLevel: 'time-sensitive' } : {}),
        ...(passengerRing ? { ttl: 60 } : {}),
        ...(notification.data?.type === 'app_update' ? { ttl: 86400 } : {}),
        ...(notification.data?.type === 'safety_admin_alert' ? { ttl: 60 } : {}),
        ...(notification.data?.type === 'profile_name_review' ? {
          ttl: Math.max(0, Math.min(3600, Math.floor((Date.parse(notification.data.expiresAt) - Date.now()) / 1000))),
        } : {}),
        ...(version >= 2 || passengerRing || nearbyRing ? { channelId: 'booking-ring-v2' } : {}),
        sound: longRing ? 'driver_ring.wav' : 'default',
        priority: ['app_update', 'profile_name_review'].includes(notification.data?.type) ? 'normal' : 'high',
      }),
      signal: AbortSignal.timeout(PUSH_DELIVERY_TIMEOUT_MS),
    });
    const payload = (await response.json()) as ExpoPushResponse;
    if (!response.ok) {
      throw new Error(
        payload.errors?.[0]?.message ||
          `Expo Push a retourne HTTP ${response.status}`,
      );
    }

    const ticket = Array.isArray(payload.data) ? payload.data[0] : payload.data;
    if (!ticket || ticket.status !== 'ok') {
      const error = new Error(
        ticket?.message ||
          payload.errors?.[0]?.message ||
          'Expo Push a refusé la notification',
      ) as Error & { code?: string };
      error.code = `expo/${ticket?.details?.error || payload.errors?.[0]?.code || 'unknown'}`;
      throw error;
    }
    return ticket.id
      ? `${EXPO_TICKET_PREFIX}${ticket.id}`
      : `${EXPO_RECEIPT_OK_PREFIX}accepted-${notification.id}`;
  }

  private isPassengerRideResponse(notification: Notification): boolean {
    return notification.data?.type === 'trip_request_accepted' ||
      (notification.data?.type === 'offer_accepted' && notification.data.ringAlert === 'offer-accepted-v1') ||
      (notification.data?.type === 'driver_offer' && notification.data.ringAlert === 'counter-offer-v1') ||
      (notification.data?.type === 'booking_response' &&
        (!notification.data.status || ['accepted', 'rejected'].includes(notification.data.status)));
  }

  private passengerRingData(notification: Notification): Record<string, unknown> {
    if (notification.data?.type === 'driver_offer' && notification.data.negotiationStage === 'passenger_counter') return {
      ...notification.data, driverId: notification.userId, role: 'driver', ringAlert: 'counter-offer-v1',
      ringUntil: this.driverRingUntil(notification),
    };
    if (notification.data?.type === 'offer_accepted') return { ...notification.data,
      driverId: notification.userId, role: 'driver', ringAlert: 'offer-accepted-v1',
      ringUntil: this.driverRingUntil(notification) };
    return { ...notification.data, passengerId: notification.userId, role: 'passenger',
      ringAlert: notification.data?.type === 'driver_offer' ? 'counter-offer-v1' : notification.data?.type === 'booking_response' ? 'booking-response-v1' : 'request-accepted-v1',
      ringUntil: this.driverRingUntil(notification) };
  }

  /** A stale booking stays actionable in-app, but must not ring an hour later. */
  private driverRingUntil(notification: Notification): string {
    const expiry = Date.parse(String(notification.data?.alertExpiresAt ?? notification.data?.expiresAt ?? ''));
    const createdAt = new Date(notification.createdAt).getTime();
    const invitation = ['driver_dispatch_offer', 'trip_request_nearby'].includes(notification.data?.type);
    const window = invitation ? REQUEST_RESPONSE_MS : 60_000;
    const deadline = (Number.isFinite(createdAt) ? createdAt : Date.now()) + window;
    // The post-OAuth guard, ring permit and Android TTL must share the earliest
    // invitation deadline. A later alertExpiresAt cannot extend a business lease.
    const businessExpiry = invitation ? Date.parse(String(notification.data?.expiresAt ?? '')) : NaN;
    return new Date(Math.min(deadline, Number.isFinite(expiry) ? expiry : Infinity,
      Number.isFinite(businessExpiry) ? businessExpiry : Infinity)).toISOString();
  }

  private withRideRingPermit(notification: Notification): Notification {
    if (!needsRideRingPermit(notification.data) || !notification.userId) return notification;
    const original = Date.parse(String(notification.data?.ringUntil ?? ''));
    const deadline = Math.min(Date.parse(this.driverRingUntil(notification)), Number.isFinite(original) ? original : Infinity);
    if (deadline <= Date.now()) return notification;
    const ringValidationToken = issueRideRingPermit(this.configService.get('JWT_SECRET'),
      notification.id, notification.userId, deadline);
    return { ...notification, data: { ...notification.data, ringUntil: new Date(deadline).toISOString(), ringValidationToken } } as Notification;
  }

  /** Read-only delivery-time check. Never trusts the push's claimed business state. */
  async validateRideRing(token: string): Promise<{ allowed: boolean }> {
    const permit = readRideRingPermit(this.configService.get('JWT_SECRET'), token);
    if (!permit) return { allowed: false };
    const notification = await this.notificationRepository.findOne({
      where: { id: permit.notificationId, userId: permit.userId, isActive: true },
      select: ['id', 'userId', 'data', 'createdAt', 'isActive', 'eventKey'],
    });
    if (!notification || !needsRideRingPermit(notification.data) ||
        Date.parse(this.driverRingUntil(notification)) <= Date.now()) return { allowed: false };
    const owner = await this.userRepository.findOne({ where: { id: permit.userId },
      select: ['id', 'role', 'isActive', 'status'] });
    if (!canReceiveDriverRequests(owner)) return { allowed: false };
    const available = await this.isCriticalNotificationStillDeliverable(notification);
    // A slow database must not turn an expired capability into a fresh ring window.
    return { allowed: available && permit.until > Date.now() &&
      Date.parse(this.driverRingUntil(notification)) > Date.now() };
  }

  private driverNotificationTtl(notification: Notification, ringUntil?: string): number {
    const deadline = Date.parse(ringUntil ?? String(notification.data?.expiresAt ?? ''));
    return Number.isFinite(deadline) ? Math.max(1, Math.ceil((deadline - Date.now()) / 1000)) : 3600;
  }

  private isDriverRingInvitation(notification: Notification): boolean {
    return notification.data?.type === 'new_booking' ||
      (notification.data?.type === 'driver_dispatch_offer' &&
        this.configService.get<string>('DRIVER_DISPATCH_ENABLED') === 'true');
  }

  private isNearbyRequestRing(notification: Notification): boolean {
    return notification.data?.type === 'trip_request_nearby' && notification.data.ringAlert === 'nearby-request-v1' &&
      Boolean(notification.userId && notification.data.driverId === notification.userId) &&
      this.configService.get<string>('DRIVER_DISPATCH_ENABLED') === 'true';
  }

  private async ringClientVersion(notification: Notification, pushToken: string): Promise<number> {
    if (!notification.userId) return 0;
    const rows: { version: number }[] = await this.notificationRepository.manager.query(
      `SELECT CASE WHEN "tokenHash" = $7 THEN 6 WHEN "tokenHash" = $6 THEN 5 WHEN "tokenHash" = $5 THEN 4 WHEN "tokenHash" = $4 THEN 3 WHEN "tokenHash" = $3 THEN 2 ELSE 1 END AS version FROM driver_notification_clients
        WHERE "userId" = $1 AND "tokenHash" IN ($2,$3,$4,$5,$6,$7)`,
      [notification.userId, createHash('sha256').update(pushToken).digest('hex'),
        createHash('sha256').update(pushToken + ':driver-v2').digest('hex'),
        createHash('sha256').update(pushToken + ':driver-v3').digest('hex'),
        createHash('sha256').update(pushToken + ':driver-v4').digest('hex'),
        createHash('sha256').update(pushToken + ':driver-v5').digest('hex'),
        createHash('sha256').update(pushToken + ':driver-v6').digest('hex')]);
    return rows.length > 0 ? ([2, 3, 4, 5, 6].includes(rows[0].version) ? rows[0].version : 1) : 0;
  }

  private stringifyNotificationData(
    data: Record<string, any> | null,
  ): Record<string, string> | undefined {
    return data
      ? Object.fromEntries(
          Object.entries(data).map(([key, value]) => [key, String(value)]),
        )
      : undefined;
  }

  private isExpoPushToken(pushToken: string): boolean {
    return /^(?:ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(pushToken);
  }

  private isInvalidPushTokenError(error: unknown): boolean {
    const rawCode =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
    const code = typeof rawCode === 'string' ? rawCode : '';
    return [
      'messaging/invalid-registration-token',
      'messaging/registration-token-not-registered',
      'expo/DeviceNotRegistered',
    ].includes(code);
  }

  private async clearInvalidPushToken(
    userId: string | null,
    invalidToken: string,
  ): Promise<void> {
    if (!userId) {
      return;
    }
    const result = await this.userRepository.update(
      { id: userId, fcmToken: invalidToken },
      { fcmToken: null },
    );
    if (result.affected) {
      this.logger.warn(
        `Invalid push token cleared for user ${userId}; the app must register a fresh token`,
      );
    }
  }

  private async clearInvalidInstallationToken(
    notification: Notification,
    token: string,
    failure?: 'malformed',
  ): Promise<void> {
    const { type, installationId } = (notification.data ?? {}) as {
      type?: string;
      installationId?: string;
    };
    const installation =
      type === 'app_update' || type === 'mobile_campaign'
        ? installationId
        : null;
    if (
      (!installation &&
        (!notification.userId ||
          this.configService.get('RETENTION_ENABLED') !== 'true')) ||
      !token
    )
      return;
    const event =
      failure ??
      (this.isExpoPushToken(token) ? 'expo_unregistered' : 'fcm_unregistered');
    // An older receipt must match both the current token and the destination.
    await this.notificationRepository.manager.query(
      `UPDATE app_update_installations SET enabled=false, "pushToken"=NULL,
      "mobileMetadata"="mobileMetadata" || jsonb_build_object('_pushFailure',$3::text)
      WHERE ${installation ? 'id' : '"userId"'}=$1 AND "pushToken"=$2`,
      [installation || notification.userId, token, event],
    );
  }

  private async markNotificationFailed(
    notification: Notification,
    message: string,
    error?: unknown,
  ): Promise<void> {
    recordPushFailure(notification, error);
    notification.status = NotificationStatus.FAILED;
    notification.messageId = null;
    notification.errorMessage = message;
    await saveNotificationResult(this.notificationRepository, notification);
  }

  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  /** Deliver newly committed outbox rows without holding business/database locks over HTTP. */
  @Cron(CronExpression.EVERY_10_SECONDS)
  async dispatchTransactionalNotifications(): Promise<void> {
    await Promise.all([this.dispatchNotificationLane(false), this.dispatchUrgentNotifications(), this.dispatchRealtimeNotifications()]);
  }

  /** Independent from FCM/Expo capacity. Emits only authenticated business recipients. */
  @Cron('*/2 * * * * *')
  async dispatchRealtimeNotifications(): Promise<void> {
    if (this.dispatchingRealtime || !this.rideAlerts?.isBound()) return;
    this.dispatchingRealtime = true;
    const manager = this.notificationRepository.manager;
    try {
      const rows = await backgroundSql(manager, 'delivery', () => claimRideRealtimeBatch(manager));
      if (!rows.length) return;
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(5, rows.length) }, async () => {
        while (next < rows.length) {
          const row = rows[next++];
          try {
            await this.prepareInLane('realtime', async () => {
              if (this.stopping) return;
              await this.publishRealtimeInvitation(row);
              await manager.query(`UPDATE ride_realtime_deliveries SET "completedAt" = clock_timestamp()
                WHERE "notificationId" = $1`, [row.id]);
            });
          } catch {
            // Lease retries after 5s, never after the original invitation expires.
            this.logger.warn(`Ride realtime delivery deferred notificationId=${row.id}`);
          }
        }
      }));
    } catch { this.logger.warn('Ride realtime batch deferred.'); }
    finally { this.dispatchingRealtime = false; }
  }

  private async publishRealtimeInvitation(notification: Notification): Promise<void> {
    if (!notification.userId || !notification.isActive ||
        !(await this.isCriticalNotificationStillDeliverable(notification))) return;
    if (notification.data?.type === 'driver_offer' && notification.data.requiresPassengerKyc === true &&
        !notification.data.ringAlert) {
      if (!this.rideAlerts?.publish(notification.userId, { kind: 'changed',
        requestId: notification.data.tripRequestId, terminal: false })) throw new Error('Realtime transport unavailable');
      return;
    }
    if (notification.data?.type === 'booking_payment_requested') {
      // Informational refresh only: never use the new-ride ringtone or foreground launch.
      if (!this.rideAlerts?.publish(notification.userId, { kind: 'changed',
        bookingId: notification.data.bookingId, terminal: false })) throw new Error('Realtime transport unavailable');
      return;
    }
    if ((notification.data?.type === 'driver_offer' && notification.data.ringAlert === 'counter-offer-v1') ||
        (notification.data?.type === 'offer_accepted' && notification.data.ringAlert === 'offer-accepted-v1') ||
        (notification.data?.type === 'trip_request_accepted' && notification.data.ringAlert === 'request-accepted-v1')) {
      if (Date.parse(this.driverRingUntil(notification)) <= Date.now()) return;
      if (!this.rideAlerts?.publish(notification.userId, { kind: 'incoming', eventId: notification.id,
        data: this.passengerRingData(notification) })) throw new Error('Realtime transport unavailable');
      return;
    }
    if (notification.data?.role === 'driver' &&
        [DRIVER_PAYMENT_NOTIFICATION_TYPE, 'cash_payment_confirmed', 'cash_payment_declared'].includes(notification.data?.type)) {
      // A receipt is informational: never use the incoming-ride ringtone or require
      // availability/KYC/subscription just to inform a driver of their own payment.
      if (!this.rideAlerts?.publish(notification.userId, {
        kind: 'payment', eventId: notification.id, bookingId: notification.data.bookingId,
      })) throw new Error('Realtime transport unavailable');
      return;
    }
    const owner = await this.userRepository.findOne({ where: { id: notification.userId },
      select: ['id', 'role', 'isActive', 'status'] });
    if (!canReceiveDriverRequests(owner)) return;
    const passengerId = await resolveDriverRequestOwner(this.notificationRepository.manager, notification.data);
    if (!passengerId || passengerId === notification.userId) return;
    notification.data = { ...notification.data, passengerId, notificationId: notification.id };
    if (isNearbyRingingRequest(notification.data) &&
        !await prepareNearbyRequestRinging(this.notificationRepository.manager, notification)) return;
    const ringUntil = this.driverRingUntil(notification);
    if (Date.parse(ringUntil) <= Date.now()) return;
    notification = this.withRideRingPermit(notification);
    if (!this.rideAlerts?.publish(notification.userId!, {
      kind: 'incoming', eventId: notification.id,
      data: { ...notification.data, actionProtocol: 'driver-v1', delivery: 'driver-phone-v3',
        invitationText: notification.body, ringVersion: 'v2', ringUntil },
    })) throw new Error('Realtime transport unavailable');
  }

  private reconcilingNearbyRequests = false;

  @Cron('*/5 * * * * *', { waitForCompletion: true })
  async dispatchMobileCampaignNotifications(): Promise<void> {
    if (this.stopping || this.configService.get('MOBILE_OPERATIONS_ENABLED') !== 'true' || this.configService.get('MOBILE_CAMPAIGNS_ENABLED') !== 'true') return;
    try {
      await drainMobileCampaigns(this.notificationRepository, n => this.deliverSavedNotification(n),
        () => this.logger.warn('Mobile campaign push deferred.'));
    } catch { this.logger.warn('Mobile campaign lane unavailable; ride lanes unaffected.'); }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async reconcileNearbyRequestRinging(): Promise<void> {
    if (this.reconcilingNearbyRequests) return;
    this.reconcilingNearbyRequests = true;
    try { await reconcileNearbyRequestCooldowns(this.notificationRepository.manager); }
    catch { this.logger.warn('Nearby request ringing event reconciliation deferred.'); }
    finally { this.reconcilingNearbyRequests = false; }
  }

  @Cron('*/5 * * * * *')
  async dispatchUrgentNotifications(): Promise<void> {
    if (this.stopping) return;
    // Starting push delivery must never occupy the realtime lane's capacity.
    void this.dispatchRealtimeNotifications().catch(() => this.logger.warn('Ride realtime delivery deferred.'));
    await this.drainUrgentNotifications();
  }

  private async drainUrgentNotifications(): Promise<void> {
    if (this.stopping) return;
    // Drain a broadcast promptly when the provider is fast, without increasing
    // the configured worker cap or claiming a large backlog behind a slow request.
    const startedAt = Date.now();
    for (let batch = 0; batch < 20; batch += 1) {
      const processed = await this.dispatchNotificationLane(true);
      if (processed === 0 || Date.now() - startedAt >= 2_000) break;
    }
  }

  /** Coalesce wakeups; durable SQL remains authoritative if the process stops.
   * A free slot must not wait for the slowest HTTP request or the next cron. */
  private scheduleUrgentDrain(): void {
    if (this.stopping || !this.urgentWakePending || this.urgentWake || this.dispatchingUrgentNotifications ||
        this.urgentWorkers >= urgentPushWorkers(this.configService.get('URGENT_PUSH_WORKERS'))) return;
    this.urgentWake = setImmediate(() => {
      this.urgentWake = undefined;
      if (this.stopping || !this.urgentWakePending) return;
      this.urgentWakePending = false;
      // A push slot release is not a new business event: do not rescan the
      // realtime outbox too. Its own event wakeups and cron remain independent.
      void this.drainUrgentNotifications().catch(() =>
        this.logger.warn('Urgent push wake deferred to durable outbox recovery.'));
    });
    this.urgentWake.unref();
  }

  private recoveringRideAcknowledgements = false;
  /** Recovery of older messages must not sit in front of a freshly committed invitation. */
  @Cron('*/5 * * * * *')
  async recoverRideAcknowledgements(): Promise<void> {
    if (this.recoveringRideAcknowledgements) return;
    this.recoveringRideAcknowledgements = true;
    try {
      await backgroundSql(this.notificationRepository.manager, 'maintenance', () =>
        recoverUnacknowledgedRides(this.notificationRepository.manager));
    } catch { this.logger.warn('Native delivery acknowledgement recovery deferred.'); }
    finally { this.recoveringRideAcknowledgements = false; }
  }

  private async dispatchNotificationLane(urgent: boolean): Promise<number> {
    if (this.stopping) return 0;
    const capacity = urgentPushWorkers(this.configService.get('URGENT_PUSH_WORKERS'));
    if (urgent) {
      if (this.dispatchingUrgentNotifications || this.urgentWorkers >= capacity) {
        this.urgentWakePending = true;
        return 0;
      }
      this.urgentWakePending = false;
      this.dispatchingUrgentNotifications = true;
    } else {
      if (this.dispatchingTransactionalNotifications) return 0;
      this.dispatchingTransactionalNotifications = true;
    }
    let claimReleased = false;
    try {
      const notifications = await backgroundSql(this.notificationRepository.manager, urgent ? 'delivery' : 'maintenance', () => claimTransactionalPushNotifications(
        this.notificationRepository, urgent,
        urgent ? capacity - this.urgentWorkers : CRITICAL_RETRY_BATCH_SIZE,
      ));
      // Release the urgent claim gate before HTTP: the next tick can use free
      // slots while a previous provider request is slow. Never race a timeout
      // against an uncancelled send, which could duplicate delivery.
      const workerCount = Math.min(urgent ? capacity - this.urgentWorkers : 5, notifications.length);
      if (urgent) {
        this.urgentWorkers += workerCount;
        this.dispatchingUrgentNotifications = false;
        claimReleased = true;
        // A request may have committed while this SQL claim was in progress.
        this.scheduleUrgentDrain();
      }
      let next = 0;
      await Promise.all(Array.from({ length: workerCount }, async () => {
        try {
          while (next < notifications.length) {
            const notification = notifications[next++];
            const deliveryStartedAt = Date.now();
            const queueAgeMs = Math.max(0, deliveryStartedAt - new Date(notification.createdAt).getTime());
            if (urgent && queueAgeMs >= 5000) this.logger.warn(`URGENT_PUSH_QUEUE_DELAY notificationId=${notification.id} ageMs=${queueAgeMs} workers=${capacity}`);
            ownPushClaim(notification, notification.errorMessage!);
            const stopHeartbeat = heartbeatPushClaim(this.notificationRepository, notification,
              () => this.logger.warn('Push claim renewal deferred.'));
            try {
              // Retry transport only: the original server deadline is immutable.
              // Relevance below rejects expired invitations instead of reviving them.
              await this.deliverSavedNotification(notification, true);
            } catch (error) {
              // A crashed/failed delivery is recovered by the existing stale-claim retry.
              this.logger.error(
                `TRANSACTIONAL_PUSH_FAILED notificationId=${notification.id}: ${this.getErrorMessage(error)}`,
              );
            } finally {
              stopHeartbeat();
              const elapsedMs = Date.now() - deliveryStartedAt;
              if (urgent) this.logger.log(`URGENT_PUSH_RESULT notificationId=${notification.id} queueAgeMs=${queueAgeMs} elapsedMs=${elapsedMs} status=${notification.status} active=${notification.isActive}`);
              if (elapsedMs >= PUSH_DELIVERY_TIMEOUT_MS) this.logger.warn(`TRANSACTIONAL_PUSH_SLOW urgent=${urgent} elapsedMs=${elapsedMs}`);
            }
          }
        } finally {
          if (urgent) {
            this.urgentWorkers -= 1;
            this.urgentWakePending = true;
            this.scheduleUrgentDrain();
          }
        }
      }));
      return notifications.length;
    } finally {
      // Only release our claim gate on a failed claim. Once delivery starts,
      // another tick may own the gate, so do not overwrite it here.
      if (urgent) {
        if (!claimReleased) this.dispatchingUrgentNotifications = false;
      } else this.dispatchingTransactionalNotifications = false;
    }
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async retryCriticalFinancialNotifications(): Promise<void> {
    if (this.retryingCriticalNotifications) return;
    this.retryingCriticalNotifications = true;
    try {
    const notifications = await this.claimCriticalFinancialNotifications();
    if (notifications.length === 0) {
      return;
    }

    const delivered = await retryPushBatch(this.notificationRepository, notifications, async notification => {
      if (!notification.userId && !(notification.data?.type === 'app_update' && notification.data?.installationId)) {
        await this.markNotificationFailed(
          notification,
          'Notification financiere sans utilisateur destinataire',
        );
        return false;
      }
      return this.deliverSavedNotification(notification, true);
    }, () => this.logger.warn('Critical push retry deferred; durable claim retained.'));

    this.logger.log(
      `CRITICAL_PUSH_RETRY processed=${notifications.length} delivered=${delivered} failed=${notifications.length - delivered}`,
    );
    } finally { this.retryingCriticalNotifications = false; }
  }

  private async claimCriticalFinancialNotifications(): Promise<Notification[]> {
    const retryBefore = new Date(Date.now() - CRITICAL_RETRY_DELAY_MS);
    const createdAfter = new Date(Date.now() - CRITICAL_RETRY_WINDOW_MS);

    return this.notificationRepository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(Notification);
      const notifications = await repository
        .createQueryBuilder('notification')
        .where('notification.status IN (:...statuses)', {
          statuses: [NotificationStatus.FAILED, NotificationStatus.PENDING],
        })
        .andWhere("COALESCE(notification.data ->> 'type', '') <> 'mobile_campaign'")
        .andWhere(
          "(notification.eventKey IS NOT NULL OR notification.data ->> 'type' IN (:...types))",
          {
            types: [...CRITICAL_NOTIFICATION_TYPES],
          },
        )
        .andWhere('notification.isActive = true')
        .andWhere(PUSH_RETRY_ELIGIBLE_SQL)
        .andWhere("COALESCE(notification.data ->> 'type', '') NOT IN (:...urgentTypes)", { urgentTypes: URGENT_NOTIFICATION_TYPES })
        .andWhere('notification.updatedAt <= :retryBefore', { retryBefore })
        .andWhere('notification.createdAt >= :createdAfter', { createdAfter })
        .orderBy('notification.updatedAt', 'ASC')
        .take(CRITICAL_RETRY_BATCH_SIZE)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();

      for (const notification of notifications) {
        notification.status = NotificationStatus.PENDING;
        // A unique token forces an UPDATE even after a worker died while PENDING.
        // Completion/heartbeat can never modify a replacement worker's attempt.
        notification.errorMessage = `CRITICAL_PUSH_RETRY_CLAIMED:${randomUUID()}`;
      }
      return notifications.length > 0
        ? repository.save(notifications)
        : notifications;
    });
  }

  private async isCriticalNotificationStillDeliverable(
    notification: Notification,
  ): Promise<boolean> {
    const type = notification.data?.type;
    if (type === 'passenger_trip_interruption_cancelled')
      return isPassengerStopCancellationDeliverable(this.notificationRepository.manager, notification);
    if (type === 'booking_payment_requested') {
      if (Date.now() - new Date(notification.createdAt).getTime() > 10 * 60_000) return false;
      const rows = await this.notificationRepository.manager.query<unknown[]>(
        `SELECT 1 FROM bookings b JOIN trips t ON t.id = b."tripId"
         WHERE b.id::text = $1 AND b."passengerId"::text = $2
           AND b."paymentMode" IN ('electronic', 'points') AND b."paymentStatus" NOT IN ('succeeded', 'initiated')
           AND b."paymentAmount" > 0 AND
           ((b.status = 'accepted' AND b."pickedUp" = true AND t.status = 'ongoing') OR (b.status = 'completed' AND b."droppedOff" = true))`,
        [notification.data?.bookingId, notification.userId]);
      return rows.length > 0;
    }
    if (AUTOMATIC_RIDE_NOTIFICATION_TYPES.includes(type)) return isRideProgressDeliverable(this.notificationRepository.manager, notification);
    if (type === 'trip_started') return isTripStartDeliverable(this.notificationRepository.manager, notification);
    if (type === 'cash_payment_declared') {
      const rows = await this.notificationRepository.manager.query<unknown[]>(
        `SELECT 1 FROM notifications n WHERE n.id = $1 AND ${cashDeclarationRelevantSql('n')}`, [notification.id]);
      return rows.length > 0;
    }
    if (type === 'booking_response' || type === 'trip_request_accepted' || type === 'driver_offer' || type === 'offer_accepted') {
      return isRideResponseDeliverable(this.notificationRepository.manager, notification);
    }
    if (type === 'driver_location_stale') {
      if (this.configService.get<string>('DRIVER_DISPATCH_ENABLED') !== 'true') return false;
      return isStaleLocationReminderDeliverable(this.notificationRepository.manager, notification);
    }
    if (notification.eventKey && ['trip_departure_reminder', 'trip_expiring_soon'].includes(type)) {
      return isTripReminderDeliverable(this.notificationRepository.manager, notification);
    }
    if (['trip_request_nearby', 'trip_request', 'new_trip_request'].includes(type)) {
      if (type === 'trip_request_nearby' && (!this.isNearbyRequestRing(notification) ||
          !(Date.parse(String(notification.data?.alertExpiresAt)) > Date.now()))) return false;
      if ((notification.data?.sharedTrip === true || notification.data?.sharedTrip === 'true') &&
          !(await sharedTripAlertIsDeliverable(this.notificationRepository.manager, notification.userId,
            notification.data?.tripRequestId, notification.data?.existingTripId))) return false;
      const rows: { passengerId: string }[] = await this.notificationRepository.manager.query(`SELECT r."passengerId" FROM trip_requests r
        WHERE r.id = $1 AND r.status IN ('pending', 'offers_received') AND r."selectedDriverId" IS NULL
          AND r."tripId" IS NULL AND r."departureDateMax" > now() AND r."passengerId" <> $2
          AND ${nearbyRequestDriverVisibilitySql('r.id', '$2', true)} AND ${sequentialInvitationSql('r.id', '$2')}
          AND (r."sequentialDispatch"=false OR EXISTS (SELECT 1 FROM trip_request_dispatch_offers active
            WHERE active."requestId"=r.id AND active."driverId"=$2 AND active.status='pending' AND active.phase='driver'
              AND active."expiresAt">clock_timestamp() AND ($3::text IS NULL OR active.id::text=$3)))`,
        [notification.data?.tripRequestId ?? notification.data?.requestId, notification.userId, notification.data?.offerId ?? null]);
      if (rows[0]?.passengerId) notification.data = { ...notification.data, passengerId: rows[0].passengerId };
      return rows.length > 0;
    }
    if (type === 'new_booking') {
      const rows: unknown[] = await this.notificationRepository.manager.query(`SELECT 1 FROM bookings b
        JOIN trips t ON t.id = b."tripId" WHERE b.id = $1 AND t."driverId" = $2
        AND b.status = 'pending' AND t.status IN ('upcoming', 'ongoing')
        AND ${availableAccountSql('b."passengerId"')} AND ${availableAccountSql('t."driverId"')}
        AND t."tripRequestId" IS NULL`, [notification.data?.bookingId, notification.userId]);
      return rows.length > 0;
    }
    if (type === 'app_update') {
      if (this.configService.get<string>('APP_UPDATES_ENABLED') !== 'true') return false;
      if (notification.data?.installationId) return Boolean(await installationUpdateToken(this.notificationRepository.manager, notification.data));
      return isAppUpdateDeliverable(this.notificationRepository.manager, notification.data?.releaseId, notification.userId);
    }
    if (type === 'driver_dispatch_offer') {
      if (this.configService.get<string>('DRIVER_DISPATCH_ENABLED') !== 'true') return false;
      const rows: { passengerId: string }[] = await this.notificationRepository.manager.query(`SELECT r."passengerId" FROM trip_request_dispatch_offers o
        JOIN trip_requests r ON r.id = o."requestId" WHERE o.id = $1 AND o."driverId" = $2
        AND o.status = 'pending' AND o.phase = 'driver' AND o."expiresAt" > clock_timestamp()
        AND r.status IN ('pending', 'offers_received') AND r."passengerId" <> $2
        AND r."selectedDriverId" IS NULL AND r."tripId" IS NULL AND r."departureDateMax" > now()
        AND r."maxPricePerSeat" IS NOT NULL AND ${nearbyRequestDriverVisibilitySql('r.id', '$2', true)}`,
        [notification.data?.offerId, notification.userId]);
      if (rows[0]?.passengerId) notification.data = { ...notification.data, passengerId: rows[0].passengerId };
      return rows.length > 0;
    }
    if (
      notification.eventKey &&
      (type === 'kyc_approved' || type === 'kyc_rejected')
    ) {
      if (!notification.userId) return false;
      const document = await this.notificationRepository.manager.findOne(
        KycDocument,
        { where: { userId: notification.userId }, order: LATEST_IDENTITY_ORDER },
      );
      return Boolean(
        document &&
        document.id === notification.data!.kycId &&
        document.userId === notification.userId &&
        document.status === notification.data!.status &&
        (type === 'kyc_approved' || document.reviewedBy) &&
        (!notification.data!.reviewedAt ||
          document.reviewedAt?.toISOString() === notification.data!.reviewedAt),
      );
    }
    if (
      notification.eventKey &&
      typeof type === 'string' &&
      /^(driver|wallet|referral)_withdrawal_(pending|succeeded|failed|cancelled|review)$/.test(
        type,
      )
    ) {
      const entity = type.startsWith('driver_')
        ? DriverPayout
        : type.startsWith('wallet_')
          ? WalletWithdrawal
          : ReferralWithdrawal;
      const withdrawal = await this.notificationRepository.manager.findOneBy(
        entity as typeof WalletWithdrawal,
        { id: notification.data!.withdrawalId },
      );
      if (!withdrawal) return false;
      const driverPayout = withdrawal as unknown as DriverPayout;
      const review =
        withdrawal.status === 'review' || Boolean(driverPayout.recoveryBlocked);
      const currentStatus = review
        ? 'review'
        : withdrawal.status === 'initiated'
          ? 'pending'
          : withdrawal.status;
      return (
        (driverPayout.driverId ?? withdrawal.userId) === notification.userId &&
        currentStatus === notification.data!.status
      );
    }
    if (
      notification.eventKey &&
      typeof type === 'string' &&
      /^payment_(succeeded|failed|cancelled)$/.test(type)
    ) {
      const payment = await this.notificationRepository.manager.findOneBy(
        PaymentTransaction,
        { id: notification.data!.paymentTransactionId },
      );
      return Boolean(
        payment &&
        payment.userId === notification.userId &&
        payment.status === notification.data!.status,
      );
    }
    if (
      notification.eventKey &&
      typeof type === 'string' &&
      /^payment_refund_(completed|failed)$/.test(type)
    ) {
      const refund = await this.notificationRepository.manager.findOneBy(
        PawaPayRefund,
        { id: notification.data!.refundId },
      );
      return refund?.status === notification.data!.status;
    }
    if (type !== 'trip_request_driver_overdue') {
      return true;
    }

    const tripRequestId = this.extractTripRequestId(notification.data);
    if (!tripRequestId || !notification.userId) {
      return false;
    }

    const request = await this.tripRequestRepository.findOne({
      where: { id: tripRequestId },
      select: [
        'id',
        'passengerId',
        'status',
        'selectedDriverId',
        'driverPickupOverdueNotifiedAt',
        'departureDateMax',
      ],
    });

    if (!request || request.passengerId !== notification.userId) {
      return false;
    }

    const latestPickupAt = new Date(request.departureDateMax).getTime();
    return (
      request.status === TripRequestStatus.DRIVER_SELECTED &&
      Boolean(request.selectedDriverId) &&
      Boolean(request.driverPickupOverdueNotifiedAt) &&
      Number.isFinite(latestPickupAt) &&
      latestPickupAt <= Date.now()
    );
  }

  private extractTripRequestId(
    data: Record<string, any> | null,
  ): string | null {
    const value = data?.tripRequestId ?? data?.requestId;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }

  private async suppressCriticalNotification(
    notification: Notification,
    reason: string,
  ): Promise<void> {
    notification.status = NotificationStatus.FAILED;
    notification.isActive = false;
    notification.messageId = null;
    notification.errorMessage = reason;
    await saveNotificationResult(this.notificationRepository, notification);
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcileExpoPushReceipts(): Promise<void> {
    const notifications = await this.claimExpoPushReceipts();
    if (notifications.length === 0) {
      return;
    }

    const notificationByReceiptId = new Map<string, Notification>();
    for (const notification of notifications) {
      const receiptId = notification.messageId?.slice(
        EXPO_TICKET_PREFIX.length,
      );
      if (receiptId) {
        notificationByReceiptId.set(receiptId, notification);
      }
    }

    try {
      const response = await fetch(EXPO_PUSH_RECEIPTS_API_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: [...notificationByReceiptId.keys()] }),
        signal: AbortSignal.timeout(PUSH_DELIVERY_TIMEOUT_MS),
      });
      const payload = (await response.json()) as ExpoPushReceiptsResponse;
      if (!response.ok) {
        throw new Error(
          payload.errors?.[0]?.message ||
            `Expo Push receipts a retourne HTTP ${response.status}`,
        );
      }

      let confirmed = 0;
      let failed = 0;
      for (const [receiptId, notification] of notificationByReceiptId) {
        const receipt = payload.data?.[receiptId];
        if (!receipt) {
          await saveExpoReceiptResult(this.notificationRepository, notification, { status: 'unavailable' });
          continue;
        }
        if (receipt.status === 'ok') {
          if (await saveExpoReceiptResult(this.notificationRepository, notification, { status: 'confirmed', receiptId })) confirmed += 1;
          continue;
        }

        const error = new Error(
          receipt.message || 'Expo Push receipt a signalé un échec',
        ) as Error & { code?: string };
        error.code = `expo/${receipt.details?.error || 'unknown'}`;
        const invalidToken = this.isInvalidPushTokenError(error);
        const saved = await saveExpoReceiptResult(this.notificationRepository, notification, {
          status: 'failed', message: error.message, invalidToken,
        });
        if (!saved) continue;
        if (invalidToken) {
          await this.clearInvalidPushToken(
            notification.userId,
            notification.fcmToken,
          );
          await this.clearInvalidInstallationToken(notification, notification.fcmToken);
        }
        failed += 1;
      }

      this.logger.log(
        `EXPO_PUSH_RECEIPTS checked=${notifications.length} confirmed=${confirmed} failed=${failed} unavailable=${notifications.length - confirmed - failed}`,
      );
    } catch (error) {
      for (const notification of notifications) {
        await saveExpoReceiptResult(this.notificationRepository, notification, { status: 'unavailable' });
      }
      this.logger.error(
        `EXPO_PUSH_RECEIPTS_FAILED count=${notifications.length} reason=${this.getErrorMessage(error)}`,
      );
    }
  }

  private async claimExpoPushReceipts(): Promise<Notification[]> {
    const receiptBefore = new Date(Date.now() - EXPO_RECEIPT_DELAY_MS);
    const createdAfter = new Date(Date.now() - EXPO_RECEIPT_WINDOW_MS);

    return this.notificationRepository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(Notification);
      const notifications = await repository
        .createQueryBuilder('notification')
        .where('notification.status = :status', {
          status: NotificationStatus.SENT,
        })
        .andWhere('notification.messageId LIKE :ticketPrefix', {
          ticketPrefix: `${EXPO_TICKET_PREFIX}%`,
        })
        .andWhere(
          "(notification.eventKey IS NOT NULL OR notification.data ->> 'type' IN (:...types))",
          {
            types: [...CRITICAL_NOTIFICATION_TYPES],
          },
        )
        .andWhere(
          '(notification.errorMessage IS NULL OR notification.errorMessage = :checking OR notification.errorMessage LIKE :claimPrefix)',
          { checking: EXPO_RECEIPT_CHECKING, claimPrefix: `${EXPO_RECEIPT_CHECKING}:%` },
        )
        .andWhere('notification.updatedAt <= :receiptBefore', {
          receiptBefore,
        })
        .andWhere('notification.createdAt >= :createdAfter', { createdAfter })
        .orderBy('notification.updatedAt', 'ASC')
        .addOrderBy('notification.id', 'ASC')
        .take(EXPO_RECEIPT_BATCH_SIZE)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getMany();

      for (const notification of notifications) {
        notification.errorMessage = `${EXPO_RECEIPT_CHECKING}:${randomUUID()}`;
      }
      return notifications.length > 0
        ? repository.save(notifications)
        : notifications;
    });
  }

  async sendToMultiple(
    fcmTokens: string[],
    title: string,
    body: string,
    data?: Record<string, any>,
    userIds?: string[],
  ): Promise<void> {
    if (isDriverRequestNotification(data) && !userIds?.length) {
      this.logger.warn('Driver request alerts require identified recipients');
      return;
    }
    if ((!this.firebaseApp && !userIds?.length) || fcmTokens.length === 0) {
      this.logger.debug(
        'FCM not configured or no tokens provided, skipping multicast notification',
      );
      return;
    }

    // Créer les enregistrements de notifications en base de données
    const notifications = fcmTokens.map((token, index) =>
      this.notificationRepository.create({
        userId: userIds && userIds[index] ? userIds[index] : null,
        fcmToken: token,
        title,
        body,
        data: data || null,
        isAutomatic: false,
        status: NotificationStatus.PENDING,
      }),
    );

    // Sauvegarder toutes les notifications en attente
    const savedNotifications =
      await this.notificationRepository.save(notifications);

    if (userIds?.length) {
      // Account-addressed batches use current ownership and the appropriate Expo/FCM transport.
      // Never fall back to a stale token when an account id is missing in a partial batch.
      for (let offset = 0; offset < savedNotifications.length; offset += 5) {
        await Promise.all(savedNotifications.slice(offset, offset + 5).map(async notification => {
          try {
            if (!notification.userId) {
              await this.markNotificationFailed(notification, 'Destinataire manquant');
              return;
            }
            await this.deliverSavedNotification(notification);
          } catch { await this.markNotificationFailed(notification, 'Envoi temporairement indisponible'); }
        }));
      }
      return;
    }

    try {
      this.logger.log(
        `Sending multicast notification to ${fcmTokens.length} tokens - Title: ${title}`,
      );

      const message: MulticastMessage = {
        notification: {
          title,
          body,
        },
        data: data
          ? Object.fromEntries(
              Object.entries(data).map(([k, v]) => [k, String(v)]),
            )
          : undefined,
        tokens: fcmTokens,
      };

      const response = await getMessaging(
        this.firebaseApp,
      ).sendEachForMulticast(message);

      // Mettre à jour les notifications selon les résultats
      if (response.responses) {
        for (let i = 0; i < response.responses.length; i++) {
          const notificationResponse = response.responses[i];
          const notification = savedNotifications[i];

          if (notificationResponse.success) {
            notification.status = NotificationStatus.SENT;
            notification.messageId = notificationResponse.messageId || null;
          } else {
            notification.status = NotificationStatus.FAILED;
            notification.errorMessage =
              notificationResponse.error?.message || 'Unknown error';
          }

          await saveNotificationResult(this.notificationRepository, notification);
        }
      }

      this.logger.log(
        `Multicast notification sent - Success: ${response.successCount}, Failed: ${response.failureCount}`,
      );
    } catch (error) {
      const message = this.getErrorMessage(error);
      // Marquer toutes les notifications comme échouées en cas d'erreur globale
      for (const notification of savedNotifications) {
        notification.status = NotificationStatus.FAILED;
        notification.errorMessage = message;
        await saveNotificationResult(this.notificationRepository, notification);
      }

      this.logger.error(
        `Error sending multicast notifications: ${message}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  // ==================== Notification Retrieval ====================

  async findDriverPayments(userId: string) {
    // Existing user/read and user/date indexes bound this per-account inbox.
    // Reading/acknowledging does not depend on successful push delivery.
    const rows = await this.notificationRepository.createQueryBuilder('n')
      .where('n."userId" = :userId', { userId })
      .andWhere('n."isRead" = false AND n."isActive" = true')
      .andWhere("n.data ->> 'role' = 'driver'")
      .andWhere("n.data ->> 'driverId' = CAST(:userId AS text) AND n.data ? 'tripId'", { userId })
      .andWhere("n.data ->> 'type' IN (:...types)", { types: [DRIVER_PAYMENT_NOTIFICATION_TYPE, 'cash_payment_confirmed', 'cash_payment_declared'] })
      .andWhere(`(n.data ->> 'type' <> 'cash_payment_declared' OR ${cashDeclarationRelevantSql('n')})`)
      .orderBy('n.createdAt', 'ASC').addOrderBy('n.id', 'ASC').take(20).getMany();
    return { userId, notices: rows.map(row => ({ ...row.data, notificationId: row.id, createdAt: row.createdAt })) };
  }

  async findAllByUser(
    userId: string,
    options?: { limit?: number; offset?: number; scope?: NotificationScope },
  ): Promise<{
    notifications: ReturnType<typeof inboxItem>[];
    total: number;
    unreadCount: number;
  }> {
    const scope: NotificationScope = options?.scope ?? 'all';
    this.logger.debug(
      `Fetching notifications for user ${userId} (scope=${scope})`,
    );

    const { limit = 50, offset = 0 } = options ?? {};
    const [notifications, total] = await this.buildInboxQuery(userId, scope)
      .orderBy({ 'notification.createdAt': 'DESC', 'notification.id': 'DESC' })
      .take(Number.isInteger(limit) ? Math.min(100, Math.max(1, limit)) : 50)
      .skip(Number.isSafeInteger(offset) ? Math.max(0, offset) : 0)
      .getManyAndCount();

    const unreadCount = await this.buildInboxQuery(userId, scope)
      .andWhere('notification.isRead = false')
      .getCount();

    return {
      // Rehydrate the same short-lived capability as push delivery. Never renew
      // its original deadline or persist the transport token on the inbox row.
      notifications: notifications.map(notification => inboxItem(this.withRideRingPermit(notification))),
      total,
      unreadCount,
    };
  }

  /**
   * Boite de reception d'un utilisateur, limitee aux notifications actives.
   * Le scope `critical` retire le suivi courant des trajets, des demandes de
   * trajet et des conversations pour ne garder que ce qui demande une action.
   */
  private buildInboxQuery(userId: string, scope: NotificationScope) {
    const query = this.notificationRepository
      .createQueryBuilder('notification')
      .where('notification.userId = :userId', { userId })
      .andWhere('notification.isActive = true')
      .andWhere(`(COALESCE(notification.data ->> 'type', '') <> 'cash_payment_declared' OR ${cashDeclarationRelevantSql('notification')})`)
      .andWhere(
        `(COALESCE(notification.data ->> 'type', '') NOT IN (:...driverRequestTypes)
          OR EXISTS (SELECT 1 FROM users viewer WHERE viewer.id = :userId
            AND viewer.role = :notificationDriverRole AND viewer."isActive" = true
            AND viewer.status NOT IN (:...inactiveDriverStatuses)))`,
        {
          driverRequestTypes: [...DRIVER_REQUEST_NOTIFICATION_TYPES],
          notificationDriverRole: UserRole.DRIVER,
          inactiveDriverStatuses: [UserStatus.SUSPENDED, UserStatus.INACTIVE],
        },
      );

    // Reuse the UUID parameter consistently with the ownership/driver predicates.
    // Casting only this ID to text makes PostgreSQL compare text to UUID.
    query.andWhere(`(COALESCE(notification.data ->> 'type', '') NOT IN ('field_request_created','rescue_support_alert','safety_admin_alert') OR EXISTS (SELECT 1 FROM users admin_viewer WHERE admin_viewer.id=:userId AND admin_viewer.role IN ('admin','super_admin') AND admin_viewer."isActive"=true AND admin_viewer.status='active'))`);

    if (scope === 'critical') {
      query
        .andWhere(
          "COALESCE(notification.data ->> 'type', '') NOT IN (:...routineTypes)",
          { routineTypes: [...ROUTINE_TRIP_NOTIFICATION_TYPES] },
        )
        .andWhere("notification.data ->> 'conversationId' IS NULL");
    }

    return query;
  }

  async markAsRead(
    userId: string,
    notificationIds: string[],
  ): Promise<{ updated: number }> {
    this.logger.debug(
      `Marking ${notificationIds.length} notifications as read for user ${userId}`,
    );

    const updateResult = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ isRead: true, readAt: new Date() })
      .where('id IN (:...ids)', { ids: notificationIds })
      .andWhere('userId = :userId', { userId })
      .andWhere('isRead = :isRead', { isRead: false })
      .execute();

    return { updated: updateResult.affected || 0 };
  }

  async markAllAsRead(userId: string): Promise<{ updated: number }> {
    this.logger.debug(
      `Marking all active notifications as read for user ${userId}`,
    );

    const result = await this.notificationRepository.update(
      {
        userId,
        isRead: false,
        isActive: true, // Ne marquer que les notifications actives
      },
      {
        isRead: true,
        readAt: new Date(),
      },
    );

    return { updated: result.affected || 0 };
  }

  async markAsUnread(
    userId: string,
    notificationIds: string[],
  ): Promise<{ updated: number }> {
    this.logger.debug(
      `Marking ${notificationIds.length} notifications as unread for user ${userId}`,
    );

    if (notificationIds.length === 1) {
      const result = await this.notificationRepository.update(
        {
          id: notificationIds[0],
          userId,
        },
        {
          isRead: false,
          readAt: null,
        },
      );
      return { updated: result.affected || 0 };
    }

    const updateResult = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ isRead: false, readAt: null })
      .where('id IN (:...ids)', { ids: notificationIds })
      .andWhere('userId = :userId', { userId })
      .execute();

    return { updated: updateResult.affected || 0 };
  }

  async disableNotifications(
    userId: string,
    notificationIds: string[],
  ): Promise<{ updated: number }> {
    this.logger.debug(
      `Disabling ${notificationIds.length} notifications for user ${userId}`,
    );

    const updateResult = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ isActive: false })
      .where('id IN (:...ids)', { ids: notificationIds })
      .andWhere('userId = :userId', { userId })
      .andWhere('isActive = :isActive', { isActive: true })
      .execute();

    return { updated: updateResult.affected || 0 };
  }

  async enableNotifications(
    userId: string,
    notificationIds: string[],
  ): Promise<{ updated: number }> {
    this.logger.debug(
      `Enabling ${notificationIds.length} notifications for user ${userId}`,
    );

    const updateResult = await this.notificationRepository
      .createQueryBuilder()
      .update(Notification)
      .set({ isActive: true })
      .where('id IN (:...ids)', { ids: notificationIds })
      .andWhere('userId = :userId', { userId })
      .andWhere('isActive = :isActive', { isActive: false })
      .execute();

    return { updated: updateResult.affected || 0 };
  }
}
