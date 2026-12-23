import { UsersService } from './users.service';
import {
  KycDocument,
  KycProvider,
  KycStatus,
} from './entities/kyc-document.entity';
import { User } from './entities/user.entity';

function setup(config: Record<string, string | undefined> = {}) {
  const documents = {
    findOne: jest.fn().mockResolvedValue(null),
    save: jest.fn(async (value) => value),
    create: jest.fn((value) => value),
  };
  const users = {
    findOne: jest.fn().mockResolvedValue({ id: 'owner' }),
    update: jest.fn(),
  };
  const files = {
    saveFile: jest.fn(async (file) => file.key),
    deleteFile: jest.fn(),
    getPresignedUrlIfS3Key: jest.fn(async (key) => key),
  };
  const manager = {
    getRepository: (entity: unknown) => (entity === User ? users : documents),
  };
  const service: UsersService = Object.assign(
    Object.create(UsersService.prototype),
    {
      fileUploadService: files,
      kycDocumentRepository: documents,
      userRepository: users,
      configService: { get: (key: string) => config[key] },
      logger: { warn: jest.fn(), log: jest.fn() },
      dataSource: {
        transaction: (work: (m: typeof manager) => Promise<KycDocument>) =>
          work(manager),
      },
    },
  );
  const upload = () =>
    service.uploadKyc(
      'owner',
      { documentNumber: 'synthetic' } as any,
      { cniFront: [{ key: 'doc' }], selfie: [{ key: 'selfie' }] } as any,
    );
  return { upload, files, users, documents };
}

describe('legacy ID upload', () => {
  it.each([
    { KYC_PROVIDER: 'aws' },
    { KYC_PROVIDER: 'didit' },
    { DIDIT_KYC_ENABLED: 'true' },
    { AWS_KYC_ENABLED: 'true' },
  ])(
    'requires the configured provider before accepting files %j',
    async (config) => {
      const f = setup(config);
      await expect(f.upload()).rejects.toMatchObject({
        response: { code: 'KYC_APP_UPDATE_REQUIRED' },
      });
      expect(f.files.saveFile).not.toHaveBeenCalled();
    },
  );
  it('opens only a manual review and preserves the rejected provider dossier', async () => {
    const f = setup({ AWS_REKOGNITION_KYC_ENABLED: 'true' });
    f.documents.findOne.mockResolvedValue({
      id: 'old',
      status: KycStatus.REJECTED,
      diditSessionId: 'previous',
    });
    const row = await f.upload();
    expect(row).toMatchObject({
      userId: 'owner',
      provider: KycProvider.LEGACY,
      status: KycStatus.PENDING,
    });
    expect(row).not.toHaveProperty('diditSessionId');
    expect(f.users.update).not.toHaveBeenCalled();
  });
  it('discards new files if another decision won the race', async () => {
    const f = setup();
    f.documents.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ id: 'new', status: KycStatus.APPROVED });
    await expect(f.upload()).rejects.toMatchObject({ status: 400 });
    expect(f.files.deleteFile).toHaveBeenCalledTimes(2);
    expect(f.documents.save).not.toHaveBeenCalled();
  });
  it('never deletes committed evidence when URL signing is unavailable', async () => {
    const f = setup();
    f.files.getPresignedUrlIfS3Key.mockRejectedValue(
      new Error('signing failed'),
    );
    await expect(f.upload()).rejects.toThrow('signing failed');
    expect(f.documents.save).toHaveBeenCalledTimes(1);
    expect(f.files.deleteFile).not.toHaveBeenCalled();
  });
});
