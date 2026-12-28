import { DocumentCallbackController } from './document-callback.controller';
import { ProServiceStore } from './pro-service.store';
import { FileUploadService } from '../common/services/file-upload.service';
import { KycEvidenceService } from '../users/kyc-evidence/kyc-evidence.service';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request = require('supertest');
import { randomUUID } from 'node:crypto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { UserRole } from '../users/entities/user.entity';
import { DocumentIntakeController } from './document-intake.controller';
import { DocumentIntakeService } from './document-intake.service';

describe('document intake HTTP boundaries with a synthetic session', () => {
  let app: INestApplication;
  const userId = randomUUID(), id = randomUUID();
  const service = {
    attachment: jest.fn().mockResolvedValue({ url:'https://example.invalid' }),
    publish: jest.fn().mockResolvedValue({ version:'one' }),
    submit: jest.fn().mockResolvedValue({ id }),
    appointment: jest.fn().mockResolvedValue({ id }),
  };
  const manager = { findOneBy: jest.fn().mockResolvedValue(null), findOne: jest.fn() };
  const store = { db: { manager }, create: jest.fn().mockResolvedValue({ id }),
    requireCase: jest.fn().mockResolvedValue({ ownerId: userId, serviceCode: 'documents' }),
    audit: jest.fn().mockResolvedValue(undefined) };
  const files = { saveFile: jest.fn().mockResolvedValue('kyc/test.jpg'), deleteFile: jest.fn().mockResolvedValue(undefined),
    getPresignedUrlIfS3Key: jest.fn().mockResolvedValue('https://example.invalid/id') };
  const evidence = { list: jest.fn(), details: jest.fn(), file: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers:[DocumentIntakeController, DocumentCallbackController],
      providers:[{provide: DocumentIntakeService, useValue: service}, {provide: ProServiceStore, useValue: store},
        {provide: FileUploadService, useValue: files}, {provide: KycEvidenceService, useValue: evidence}],
    }).overrideGuard(JwtAuthGuard).useValue({canActivate:()=>true}).compile();
    app = module.createNestApplication();
    app.use((req, _res, next) => { req.user = { userId, role: req.headers['test-role'] ?? 'driver' }; next(); });
    app.useGlobalGuards(new RolesGuard(app.get(Reflector)));
    app.useGlobalPipes(new ValidationPipe({ transform:true, whitelist:true, forbidNonWhitelisted:true,
      transformOptions:{enableImplicitConversion:true} }));
    await app.init();
  });
  afterAll(async()=>{ await app?.close(); });
  it('accepts one ID or a server-resolved KYC without a signature and rejects extra files or forged evidence', async () => {
    const http = request(app.getHttpServer());
    const data = { contactConsent: true, submissionKey: randomUUID(), source:'upload',
      application:{documentVehicleType:'moto',fullName:'Demo user',phone:'0000000000',documents:['carte-rose'],vehicleDescription:'',plate:'',description:''} };
    const send = (fields: object) => http.post('/pro-services/mine/document-callback').field('data', JSON.stringify(fields));
    manager.findOne.mockResolvedValue(null);
    await http.get('/pro-services/mine/document-identity').expect(200,{source:'upload'});
    await send(data).expect(400);
    await send({...data,kycId:id}).attach('identity',Buffer.from('x'),'x.jpg').expect(400);
    await send(data).attach('identity',Buffer.from('x'),'x.jpg').attach('identity',Buffer.from('y'),'y.jpg').expect(400);
    await send(data).attach('identity',Buffer.from('x'),'x.jpg').expect(201,{id});
    manager.findOne.mockResolvedValue({ id, status:'approved' });
    await http.get('/pro-services/mine/document-identity').expect(200,{source:'kyc'});
    await send({...data,source:'kyc',contactConsent:false}).expect(400);
    await send({...data,source:'kyc'}).expect(201,{id});
    expect(store.create).toHaveBeenLastCalledWith(expect.objectContaining({serviceCode:'documents'}),userId,
      expect.objectContaining({source:'kyc'}));
    expect(files.saveFile).toHaveBeenCalledTimes(1);
  });
  it('guards case photos, checks their revision and reads only the matching approved identity', async () => {
    const http = request(app.getHttpServer());
    const path = '/pro-services/admin/cases/'+id+'/identity/';
    const reference = randomUUID();
    const event = { id:reference, actorId:userId, detail:{kycId:id} };
    await http.post(path+'identity').send({reference}).expect(403);
    const read = (kind: string) => http.post(path+kind).set('test-role',UserRole.ADMIN).send({reference});
    manager.findOne.mockResolvedValueOnce({...event,id:randomUUID()});
    await read('identity').expect(404);
    manager.findOne.mockResolvedValueOnce(event).mockResolvedValueOnce({id,status:'approved',cniFrontUrl:'kyc/test.jpg'});
    await read('identity').expect(201,{url:'https://example.invalid/id'});
    expect(files.getPresignedUrlIfS3Key).toHaveBeenCalledWith('kyc/test.jpg',true);
    manager.findOne.mockResolvedValueOnce(event).mockResolvedValueOnce({id,status:'approved',provider:'didit'});
    evidence.list.mockResolvedValue([{id:'active',state:'ready'}]);
    evidence.details.mockResolvedValue({files:[{kind:'document_front',index:0},{kind:'selfie',index:2}]});
    evidence.file.mockResolvedValue(Buffer.from('photo'));
    await read('portrait').expect(201,{url:'data:image/jpeg;base64,'+Buffer.from('photo').toString('base64')});
    expect(evidence.file).toHaveBeenCalledWith(id,'active',2,userId);
    manager.findOne.mockResolvedValueOnce(event).mockResolvedValueOnce({id,status:'approved',provider:'aws'});
    await read('identity').expect(201);
    expect(evidence.file).toHaveBeenLastCalledWith(id,'active',0,userId);
    manager.findOne.mockResolvedValueOnce(event).mockResolvedValueOnce({id,status:'approved',provider:'aws'});
    evidence.list.mockResolvedValue([{id:'expired',state:'ready',expiresAt:new Date(0)}]);
    await read('portrait').expect(404);
    expect(evidence.file).toHaveBeenCalledTimes(2);
    expect(store.audit).toHaveBeenCalledTimes(3);
  });
  it('restricts files and proposals to admin and rejects a proposal in the response route',async()=>{
    const http = request(app.getHttpServer());
    const base = '/pro-services/admin/cases/'+id;
    await http.post(base+'/attachments/0').expect(403);
    await http.post(base+'/appointment').send({}).expect(403);
    await http.post('/pro-services/mine/'+id+'/appointment')
      .send({slotId:randomUUID(),answer:'confirmed',startsAt:new Date().toISOString()}).expect(400);
    expect(service.appointment).not.toHaveBeenCalled();
    await http.post(base+'/attachments/0').set('test-role',UserRole.ADMIN).expect(201);
    expect(service.attachment).toHaveBeenCalledWith(id,userId,0,undefined);
    const digest = 'c'.repeat(64);
    await http.post(base+'/attachments/1').set('test-role',UserRole.ADMIN).send({digest}).expect(201);
    expect(service.attachment).toHaveBeenLastCalledWith(id,userId,1,digest);
  });
  it('requires super admin and explicit booleans to publish',async()=>{
    const put = (role: string) => request(app.getHttpServer()).put('/pro-services/admin/document-intake').set('test-role',role);
    const data = { version:'one', previousVersion:'', enabled:true, legalValidated:true, text:'Test '.repeat(12),
      validationReference:'demo',city:'Test city',repaymentInstructions:'Test payments',validityDays:14,catalogueVersion:1,
      config:{office:'Demo office',rccm:'demo',nationalId:'demo',taxId:'demo',representative:'Demo',capacity:'Test',
        creditRateBps:0,dossierRateBps:100,taxRateBps:0},
      documents:[{vehicle:'moto',code:'carte-rose',pieces:['Test piece']}] };
    await put(UserRole.ADMIN).send(data).expect(403);
    await put(UserRole.SUPER_ADMIN).send({...data,legalValidated:'false'}).expect(400);
    await put(UserRole.SUPER_ADMIN).send(data).expect(200);
    expect(service.publish).toHaveBeenCalledTimes(1);
  });
  it('validates the mobile multipart JSON and posts ordered file buffers',async()=>{
    const body = { version:'one',submissionKey:randomUUID(),contactConsent:true,
      application:{documentVehicleType:'moto',fullName:'Demo user',phone:'0000000000',documents:['carte-rose'],vehicleDescription:'',plate:'',description:''},
      profile:{birthDate:'2000-01-01',birthPlace:'Test',address:'Demo only',identityType:'Test',identityNumber:'Test',
        mobileMoney:'0000000000',vehicle:'Demo',chassis:'DEMO',plate:'TEST',usage:'privé',language:'français'},
      digest:'a'.repeat(64),signedName:'Demo user',mention:'Lu et approuvé',mandateReviewed:true,informationConfirmed:true,
      labels:['Photo 1','Photo 2'] };
    const post = (data:unknown) => request(app.getHttpServer()).post('/pro-services/mine/document-intake')
      .field('data',JSON.stringify(data)).attach('files',Buffer.from('one'),'one.jpg').attach('files',Buffer.from('two'),'two.jpg');
    await post({...body,informationConfirmed:'false'}).expect(400);
    await post({...body,totalMinor:0}).expect(400);
    await post(body).expect(201,{id});
    expect(service.submit).toHaveBeenCalledTimes(1);
    const [owner,dto,files] = service.submit.mock.calls[0];
    expect(owner).toEqual(userId);
    expect(dto.mention).toBe(body.mention);
    expect(files.map((file: Express.Multer.File)=>file.buffer.toString())).toEqual(['one','two']);
    const revision = { id, mode:'full', expectedUpdatedAt:new Date().toISOString() };
    await post({...body, revision:{...revision, mode:'overwrite'}}).expect(400);
    await post({...body, revision:{...revision, expectedUpdatedAt:'bad'}}).expect(400);
    await post({...body, revision:{...revision, ownerId:userId}}).expect(400);
    await post({...body, revision}).expect(201,{id});
    expect(service.submit).toHaveBeenCalledTimes(2);
    expect(service.submit.mock.calls[1][1].revision).toEqual(revision);
  });
});
