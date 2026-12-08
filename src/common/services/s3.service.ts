import { Injectable, BadRequestException, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import * as crypto from 'crypto';

@Injectable()
export class S3Service {
  private readonly logger = new Logger(S3Service.name);
  private s3Client: S3Client | null = null;
  private readonly bucketName: string | null;
  private readonly region: string;

  constructor(private configService: ConfigService) {
    this.region = this.configService.get<string>('AWS_REGION') || 'us-east-1';
    this.bucketName = this.configService.get<string>('AWS_S3_BUCKET_NAME') || null;

    // In ECS Fargate, credentials come from the task role. Locally, the AWS SDK
    // can still use an AWS profile or exported temporary credentials.
    if (this.bucketName) {
      this.logger.log(`S3 service initialized - Bucket: ${this.bucketName}, Region: ${this.region}`);

      this.s3Client = new S3Client({
        region: this.region,
      });
    }
  }

  /**
   * Upload a file to S3
   * @param file Buffer containing file data
   * @param subfolder Subfolder in S3 bucket (profiles, kyc, etc.)
   * @param mimetype MIME type of the file
   * @param originalName Original filename
   * @returns S3 key (path) of the uploaded file
   */
  async uploadFile(
    file: Buffer,
    subfolder: 'profiles' | 'agents-profiles' | 'kyc' | 'vehicles' | 'pro',
    mimetype: string,
    originalName: string,
  ): Promise<string> {
    if (!this.s3Client || !this.bucketName) {
      throw new InternalServerErrorException('S3 is not configured');
    }

    try {
      // Generate unique filename
      const fileExtension = originalName.split('.').pop();
      const uniqueName = `${crypto.randomUUID()}.${fileExtension}`;
      const key = `${subfolder}/${uniqueName}`;

      // Upload to S3
      const command = new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: file,
        ContentType: mimetype,
        ACL: 'private', // Files are private by default
        ...(subfolder === 'pro' ? { ServerSideEncryption: 'AES256' as const } : {}),
      });

      await this.s3Client.send(command);

      this.logger.debug(`File uploaded to S3 successfully: ${key}`);
      return key;
    } catch (error) {
      this.logger.error('S3 upload error:', error);
      throw new InternalServerErrorException("Le fichier n’a pas pu être envoyé. Veuillez réessayer.");
    }
  }

  /**
   * Delete a file from S3
   * @param key S3 key (path) of the file to delete
   */
  async deleteFile(key: string): Promise<void> {
    if (!key || !this.s3Client || !this.bucketName) {
      return;
    }

    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });

      await this.s3Client.send(command);
      this.logger.debug(`File deleted from S3: ${key}`);
    } catch (error) {
      this.logger.warn(`Failed to delete file from S3 ${key}:`, error.message);
      // Don't throw error, just log warning
    }
  }

  /**
   * Get a presigned URL for temporary access to a private file
   * @param key S3 key (path) of the file
   * @param expiresIn Expiration time in seconds (default: 1 hour)
   * @returns Presigned URL
   */
  async getPresignedUrl(key: string, expiresIn: number = 3600): Promise<any> {
    if (!key || !this.s3Client || !this.bucketName) {
      return null;
    }

    try {
      const command = new GetObjectCommand({
        Bucket: this.bucketName,
        Key: key,
      });

      const url = await getSignedUrl(this.s3Client, command, { expiresIn });
      // this.logger.debug(`Presigned URL generated for key ${key} (expires in ${expiresIn}s)`);
      return url;
    } catch (error) {
      // this.logger.error(`Error generating presigned URL for key ${key}:`, error);
      return null;
    }
  }

  /**
   * Get public URL for a file (if bucket is public)
   * @param key S3 key (path) of the file
   * @returns Public URL
   */
  getPublicUrl(key: string): any {
    if (!key || !this.bucketName) {
      return null;
    }

    return `https://${this.bucketName}.s3.${this.region}.amazonaws.com/${key}`;
  }
}

