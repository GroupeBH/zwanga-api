import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository, MoreThan, Not, FindOptionsWhere } from 'typeorm';
import { Message } from './entities/message.entity';
import { Booking, BookingStatus } from '../bookings/entities/booking.entity';
import { Conversation, ConversationType } from './entities/conversation.entity';
import { ConversationParticipant } from './entities/conversation-participant.entity';
import { User } from '../users/entities/user.entity';
import { ADMIN_USER_ROLES } from '../users/user-role.policy';
import {
  CreateConversationDto,
  ListConversationsQueryDto,
  CreateSupportConversationDto,
  SendMessageDto,
} from './dto/conversation.dto';
import { persistChatMessage } from './persist-chat-message';
import { FileUploadService } from '../common/services/file-upload.service';
import { loadMessagePage } from './message-page';
import { messageResponse } from './message-response';
import { loadConversationSummaries, ConversationSummary } from './conversation-summaries';
import type { MessagePageDto } from './dto/message-page.dto';
import { LegacyPageQuery, legacyPage } from '../common/legacy-page';
import { resolveDirectConversation } from './direct-conversation';
import { ChatRealtime } from './chat-realtime.service';

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    @InjectRepository(Message)
    private readonly messageRepository: Repository<Message>,
    @InjectRepository(Conversation)
    private readonly conversationRepository: Repository<Conversation>,
    @InjectRepository(ConversationParticipant)
    private readonly participantRepository: Repository<ConversationParticipant>,
    @InjectRepository(Booking)
    private readonly bookingRepository: Repository<Booking>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly fileUploadService: FileUploadService,
    @Optional() private readonly realtime?: ChatRealtime,
  ) {}

  /* -------------------------------------------------------------------------- */
  /*                                Conversation                                */
  /* -------------------------------------------------------------------------- */

  async createConversation(
    creatorId: string,
    dto: CreateConversationDto,
  ) {
    const participantIds = Array.from(
      new Set([creatorId, ...dto.participantIds]),
    );

    let conversation: Conversation | null = null;

    if (dto.bookingId) {
      const booking = await this.ensureUserCanAccessBookingChat(
        dto.bookingId,
        creatorId,
      );
      this.assertBookingParticipants(booking, participantIds);
      conversation = await this.findOrCreateConversationForBooking(
        dto.bookingId,
        booking,
      );
      await this.ensureParticipants(conversation.id, participantIds);
    } else {
      await this.assertDirectPair(participantIds);
      conversation = await resolveDirectConversation(
        this.conversationRepository, creatorId, participantIds.find(id => id !== creatorId)!,
      );
    }

    if (dto.initialMessage) {
      await this.sendConversationMessage(
        conversation.id,
        creatorId,
        dto.initialMessage,
      );
    }

    return this.getConversation(creatorId, conversation.id);
  }

  async listConversations(
    userId: string,
    query: ListConversationsQueryDto,
    options?: { type?: ConversationType },
  ) {
    const page = Math.max(1, Math.trunc(query.page ?? 1));
    const limit = Math.min(50, Math.max(1, Math.trunc(query.limit ?? 20)));
    const skip = (page - 1) * limit;

    const qb = this.conversationRepository
      .createQueryBuilder('conversation')
      .innerJoin(
        'conversation.participants',
        'membership',
        'membership.userId = :userId',
        { userId },
      )
      .leftJoinAndSelect('conversation.participants', 'participants')
      .leftJoinAndSelect('participants.user', 'participantUser')
      // Conversation.bookingId is varchar, whereas Booking.id is uuid.
      .leftJoin(
        Booking,
        'conversationBooking',
        'CAST(conversationBooking.id AS text) = conversation.bookingId',
      )
      .leftJoin('conversationBooking.trip', 'conversationTrip')
      // Filter before pagination/counting; stale memberships never grant booking access.
      .andWhere(
        '(conversation.bookingId IS NULL OR conversationBooking.passengerId = :viewerId OR conversationTrip.driverId = :viewerId)',
        { viewerId: userId },
      )
      // Legacy support threads could be opened to additional customers.
      // Hide both their preview and their count before pagination.
      .andWhere(
        `(conversation.type <> :supportType OR NOT EXISTS (
          SELECT 1 FROM conversation_participants cp
          LEFT JOIN users u ON u.id = cp."userId"
          WHERE cp."conversationId" = conversation.id
            AND (u.id IS NULL OR u.role NOT IN (:...supportRoles))
          OFFSET 1
        ))`,
        { supportType: ConversationType.SUPPORT, supportRoles: [...ADMIN_USER_ROLES] },
      )
      .orderBy('conversation.updatedAt', 'DESC')
      .skip(skip)
      .take(limit);

    if (options?.type) {
      qb.andWhere('conversation.type = :type', { type: options.type });
    }

    const [conversations, total] = await qb.getManyAndCount();
    const summaries = await loadConversationSummaries(this.messageRepository, conversations.map(item => item.id), userId);

    const data = await Promise.all(
      conversations.map((conversation) =>
        this.enrichConversation(conversation, userId, summaries.get(conversation.id)),
      ),
    );

    return {
      data,
      meta: {
        page,
        limit,
        total,
      },
    };
  }

  async getConversation(
    userId: string,
    conversationId: string,
    expectedType?: ConversationType,
  ) {
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants', 'participants.user'],
    });

    if (!conversation) {
      throw new NotFoundException("Conversation introuvable.");
    }

    await this.ensureConversationAccess(conversation, userId);
    this.ensureConversationType(conversation, expectedType);

    return this.enrichConversation(conversation, userId);
  }

  async getConversationMessagePage(conversationId: string, userId: string, options: MessagePageDto) {
    await this.ensureUserInConversation(conversationId, userId);
    return loadMessagePage(this.messageRepository, conversationId, options);
  }

  async getConversationMessages(
    conversationId: string,
    userId: string,
    expectedType?: ConversationType,
    options: LegacyPageQuery = {},
  ) {
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants'],
    });

    if (!conversation) {
      throw new NotFoundException("Conversation introuvable.");
    }

    await this.ensureConversationAccess(conversation, userId);
    this.ensureConversationType(conversation, expectedType);

    const messages = await this.messageRepository.find({
      where: { conversationId },
      relations: ['sender'],
      order: { createdAt: 'DESC', id: 'DESC' },
      ...legacyPage(options),
    });

    return messages.reverse().map(messageResponse);
  }

  async sendConversationMessage(
    conversationId: string,
    senderId: string,
    content: string,
  ) {
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants'],
    });

    if (!conversation) {
      throw new NotFoundException("Conversation introuvable.");
    }

    this.ensureMembership(conversation.participants, senderId);
    let recipients = conversation.participants;
    if (conversation.bookingId) {
      const booking = await this.ensureUserCanAccessBookingChat(conversation.bookingId, senderId);
      recipients = recipients.filter(p => p.userId === booking.passengerId || p.userId === booking.trip.driverId);
    } else if (conversation.type === ConversationType.SUPPORT) {
      await this.assertSupportParticipants(recipients);
    } else {
      await this.assertDirectPair(recipients.map(p => p.userId));
    }

    const committed = await persistChatMessage(
      this.messageRepository.manager, conversation, recipients, senderId, content,
    );
    this.realtime?.publish(committed.recipients, committed.response);
    return committed.response;
  }

  async addParticipants(
    conversationId: string,
    requestUserId: string,
    userIds: string[],
  ) {
    const conversation = await this.ensureUserInConversation(
      conversationId,
      requestUserId,
    );
    if (conversation.bookingId) {
      const booking = await this.ensureUserCanAccessBookingChat(
        conversation.bookingId,
        requestUserId,
      );
      this.assertBookingParticipants(booking, userIds);
    } else {
      throw new ForbiddenException('Les participants sont déterminés par Zwanga.');
    }
    await this.ensureUsersExist(userIds);
    await this.ensureParticipants(conversationId, userIds);
    return this.getConversation(requestUserId, conversationId);
  }

  async removeParticipant(
    conversationId: string,
    requestUserId: string,
    userIdToRemove: string,
  ) {
    await this.ensureUserInConversation(conversationId, requestUserId);
    if (requestUserId !== userIdToRemove) {
      throw new ForbiddenException('Vous pouvez uniquement quitter la conversation.');
    }

    const participant = await this.participantRepository.findOne({
      where: { conversationId, userId: userIdToRemove },
    });

    if (!participant) {
      throw new NotFoundException("Participant introuvable.");
    }

    await this.participantRepository.remove(participant);
  }

  async markConversationRead(conversationId: string, userId: string) {
    await this.ensureUserInConversation(conversationId, userId);
    await this.participantRepository.update(
      { conversationId, userId },
      { lastReadAt: new Date() },
    );
  }

  /**
   * Delete a conversation for the current user.
   * - Seul l'utilisateur courant est retiré des participants (il ne verra plus la conversation).
   * - La conversation, les autres participants et les messages restent en base.
   */
  async deleteConversationForUser(
    conversationId: string,
    userId: string,
  ): Promise<void> {
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants'],
    });

    if (!conversation) {
      throw new NotFoundException("Conversation introuvable.");
    }

    // Ensure the user is part of this conversation
    await this.ensureConversationAccess(conversation, userId);

    // Remove the participant (soft delete for this user)
    const participant = conversation.participants.find(
      (p) => p.userId === userId,
    );

    if (participant) {
      await this.participantRepository.remove(participant);
    }

    this.logger.log(
      `User ${userId} removed from conversation ${conversationId}; conversation and messages kept for other participants`,
    );
  }

  /* -------------------------------------------------------------------------- */
  /*                          Booking-specific helpers                          */
  /* -------------------------------------------------------------------------- */

  async ensureUserCanAccessBookingChat(
    bookingId: string,
    userId: string,
  ): Promise<Booking> {
    // Never pass an absent identity to TypeORM: undefined predicates can be ignored.
    if (!bookingId || !userId) {
      throw new ForbiddenException('Accès à cette conversation refusé.');
    }
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip'],
    });
    if (
      !booking ||
      (booking.passengerId !== userId && booking.trip?.driverId !== userId)
    ) {
      throw new ForbiddenException('Accès à cette conversation refusé.');
    }
    return booking;
  }

  private assertBookingParticipants(booking: Booking, userIds: string[]): void {
    const allowedIds = new Set([booking.passengerId, booking.trip?.driverId]);
    if (userIds.some((id) => !allowedIds.has(id))) {
      throw new ForbiddenException(
        'Seuls le passager et le conducteur peuvent participer à cette conversation.',
      );
    }
  }

  async ensureConversationForBooking(bookingId: string) {
    const booking = await this.bookingRepository.findOne({
      where: { id: bookingId },
      relations: ['trip', 'trip.driver', 'passenger'],
    });

    if (!booking) {
      throw new NotFoundException("Réservation introuvable.");
    }

    return this.findOrCreateConversationForBooking(booking.id, booking);
  }

  async createMessage(
    bookingId: string,
    senderId: string,
    content: string,
  ) {
    await this.ensureUserCanAccessBookingChat(bookingId, senderId);
    const conversation = await this.ensureConversationForBooking(bookingId);

    return this.sendConversationMessage(conversation.id, senderId, content);
  }

  async getMessages(bookingId: string, userId: string, options: LegacyPageQuery = {}) {
    await this.ensureUserCanAccessBookingChat(bookingId, userId);
    const conversation = await this.ensureConversationForBooking(bookingId);
    return this.getConversationMessages(conversation.id, userId, undefined, options);
  }

  async markAsRead(messageId: string, userId: string): Promise<void> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException("Message introuvable.");
    }

    await this.markConversationRead(message.conversationId, userId);
  }

  async editMessage(
    messageId: string,
    userId: string,
    newContent: string,
  ) {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
      relations: ['conversation'],
    });

    if (!message) {
      throw new NotFoundException("Message introuvable.");
    }

    if (message.senderId !== userId) {
      throw new ForbiddenException('Vous ne pouvez modifier que vos propres messages');
    }

    await this.ensureUserInConversation(message.conversationId, userId);

    if (!newContent || newContent.trim().length === 0) {
      throw new BadRequestException('Le contenu du message ne peut pas être vide');
    }

    message.content = newContent;
    const updated = await this.messageRepository.save(message);

    return messageResponse(updated);
  }

  async deleteMessage(
    messageId: string,
    userId: string,
  ): Promise<void> {
    const message = await this.messageRepository.findOne({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException("Message introuvable.");
    }

    if (message.senderId !== userId) {
      throw new ForbiddenException('Vous ne pouvez supprimer que vos propres messages');
    }

    await this.ensureUserInConversation(message.conversationId, userId);

    await this.messageRepository.delete(messageId);
  }

  /* -------------------------------------------------------------------------- */
  /*                                Private bits                                */
  /* -------------------------------------------------------------------------- */

  private async enrichConversation(conversation: Conversation, userId: string, summary?: ConversationSummary) {
    const lastMessage = summary ? summary.lastMessage : await this.messageRepository.findOne({
      where: { conversationId: conversation.id },
      relations: ['sender'],
      order: { createdAt: 'DESC' },
    });

    const membership = conversation.participants.find(
      (participant) => participant.userId === userId,
    );

    const lastReadAt = membership?.lastReadAt ?? null;

    const unreadWhere: FindOptionsWhere<Message> = {
      conversationId: conversation.id,
      senderId: Not(userId),
    };

    if (lastReadAt) {
      unreadWhere.createdAt = MoreThan(lastReadAt);
    }

    const unreadCount = summary ? summary.unreadCount : await this.messageRepository.count({
      where: unreadWhere,
    });

    return {
      ...conversation,
      participants: await Promise.all(
        conversation.participants.map(async (participant) => {
          let profilePicture = participant.user?.profilePicture || null;
          if (profilePicture) {
            profilePicture = await this.fileUploadService.getPresignedUrlIfS3Key(profilePicture) || profilePicture;
          }
          return {
            id: participant.id,
            userId: participant.userId,
            user: participant.user
              ? {
                  id: participant.user.id,
                  firstName: participant.user.firstName,
                  lastName: participant.user.lastName,
                  profilePicture,
                }
              : null,
            lastReadAt: participant.lastReadAt,
            isMuted: participant.isMuted,
          };
        }),
      ),
      lastMessage: lastMessage ? messageResponse(lastMessage) : null,
      unreadCount,
    };
  }

  async createSupportConversation(
    userId: string,
    dto: CreateSupportConversationDto,
  ) {
    const supportAgents = await this.getSupportAgents();

    if (supportAgents.length === 0) {
      throw new BadRequestException(
        'Support indisponible pour le moment. Veuillez réessayer plus tard.',
      );
    }

    const conversation = this.conversationRepository.create({
      title: dto.subject || 'Support',
      type: ConversationType.SUPPORT,
    });

    const savedConversation = await this.conversationRepository.save(
      conversation,
    );

    const participantIds = Array.from(
      new Set([userId, ...supportAgents.map((agent) => agent.id)]),
    );

    await this.ensureParticipants(savedConversation.id, participantIds);

    if (dto.message) {
      await this.sendConversationMessage(
        savedConversation.id,
        userId,
        dto.message,
      );
    }

    return this.getConversation(
      userId,
      savedConversation.id,
      ConversationType.SUPPORT,
    );
  }

  async listSupportConversations(
    userId: string,
    query: ListConversationsQueryDto,
  ) {
    return this.listConversations(userId, query, {
      type: ConversationType.SUPPORT,
    });
  }

  async getSupportConversation(userId: string, conversationId: string) {
    return this.getConversation(
      userId,
      conversationId,
      ConversationType.SUPPORT,
    );
  }

  async getSupportConversationMessages(
    conversationId: string,
    userId: string,
    options: LegacyPageQuery = {},
  ) {
    return this.getConversationMessages(
      conversationId,
      userId,
      ConversationType.SUPPORT,
      options,
    );
  }

  async sendSupportMessage(
    conversationId: string,
    userId: string,
    dto: SendMessageDto,
  ) {
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
    });

    if (!conversation) {
      throw new NotFoundException("Conversation introuvable.");
    }

    this.ensureConversationType(conversation, ConversationType.SUPPORT);
    // The common send path rechecks membership and the support roster.
    return this.sendConversationMessage(conversationId, userId, dto.content);
  }

  private async ensureParticipants(conversationId: string, userIds: string[]) {
    if (userIds.length === 0) {
      return;
    }

    await this.ensureUsersExist(userIds);

    const existing = await this.participantRepository.find({
      where: {
        conversationId,
        userId: In(userIds),
      },
    });

    const existingIds = new Set(existing.map((p) => p.userId));
    const toInsert = userIds.filter((id) => !existingIds.has(id));

    const entities = toInsert.map((userId) =>
      this.participantRepository.create({
        conversationId,
        userId,
        joinedAt: new Date(),
      }),
    );

    if (entities.length > 0) {
      await this.participantRepository.save(entities);
    }
  }

  private async ensureUsersExist(userIds: string[]) {
    const unique = Array.from(new Set(userIds));
    if (unique.length === 0) {
      return;
    }

    const found = await this.userRepository.find({
      where: { id: In(unique) },
    });

    if (found.length !== unique.length) {
      throw new NotFoundException("Un ou plusieurs utilisateurs sont introuvables.");
    }
  }

  private ensureMembership(
    participants: ConversationParticipant[],
    userId: string,
  ) {
    if (
      !userId ||
      !participants.some((participant) => participant.userId === userId)
    ) {
      throw new ForbiddenException("Vous ne faites pas partie de cette conversation.");
    }
  }

  private async ensureConversationAccess(
    conversation: Conversation,
    userId: string,
  ): Promise<void> {
    this.ensureMembership(conversation.participants, userId);
    if (conversation.bookingId) {
      await this.ensureUserCanAccessBookingChat(conversation.bookingId, userId);
    } else if (conversation.type === ConversationType.SUPPORT) {
      await this.assertSupportParticipants(conversation.participants);
    }
  }

  private async assertSupportParticipants(participants: ConversationParticipant[]) {
    const agents = new Set((await this.getSupportAgents()).map(agent => agent.id));
    if (participants.filter(p => !agents.has(p.userId)).length > 1) {
      throw new ForbiddenException('Veuillez ouvrir une nouvelle conversation avec le support.');
    }
  }

  private async ensureUserInConversation(
    conversationId: string,
    userId: string,
  ) {
    if (!conversationId || !userId) {
      throw new ForbiddenException('Accès à cette conversation refusé.');
    }
    const conversation = await this.conversationRepository.findOne({
      where: { id: conversationId },
      relations: ['participants'],
    });

    if (!conversation) {
      throw new ForbiddenException("Vous ne faites pas partie de cette conversation.");
    }
    await this.ensureConversationAccess(conversation, userId);
    return conversation;
  }

  private async findOrCreateConversationForBooking(
    bookingId: string,
    bookingRecord?: Booking,
  ) {
    let conversation = await this.conversationRepository.findOne({
      where: { bookingId },
      relations: ['participants'],
    });

    const booking =
      bookingRecord ||
      (await this.bookingRepository.findOne({
        where: { id: bookingId },
        relations: ['trip', 'trip.driver', 'passenger'],
      }));

    if (!booking) {
      throw new NotFoundException("Réservation introuvable.");
    }

    if (!conversation) {
      conversation = this.conversationRepository.create({
        bookingId: booking.id,
        title: `Trajet ${booking.trip.departureLocation} -> ${booking.trip.arrivalLocation}`,
        lastMessageAt: new Date(),
        type: ConversationType.BOOKING,
      });
      conversation = await this.conversationRepository.save(conversation);
      conversation.participants = [];
    }

    await this.ensureParticipants(conversation.id, [
      booking.trip.driverId,
      booking.passengerId,
    ]);

    return conversation;
  }

  private async getSupportAgents(): Promise<User[]> {
    return this.userRepository.find({
      where: { role: In([...ADMIN_USER_ROLES]) },
      select: ['id'],
    });
  }

  private ensureConversationType(
    conversation: Conversation,
    expectedType?: ConversationType,
  ) {
    if (expectedType && conversation.type !== expectedType) {
      throw new BadRequestException("Ce type de conversation ne permet pas cette action.");
    }
  }

  private async assertDirectPair(ids: string[]) {
    const [a, b] = ids;
    if (ids.length !== 2 || !a || !b || a === b) {
      throw new ForbiddenException('La discussion privée nécessite une réservation commune.');
    }
    const status = In([BookingStatus.PENDING, BookingStatus.ACCEPTED, BookingStatus.COMPLETED]);
    const shared = await this.bookingRepository.exists({
      where: [
        { passengerId: a, trip: { driverId: b }, status },
        { passengerId: b, trip: { driverId: a }, status },
      ],
    });
    if (!shared) throw new ForbiddenException('La discussion privée nécessite une réservation commune.');
  }
}
