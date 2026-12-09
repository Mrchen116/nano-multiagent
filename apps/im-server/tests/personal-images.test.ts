import {expect,it,vi} from 'vitest';
import sharp from 'sharp';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {personalFixture} from './personal-fixture.js';
import {decodePersonalImages} from '../src/personal-images.js';

it.each(['png','jpeg','webp'] as const)('freezes and copies the exact decoded %s image after independent review',async format=>{
 const {ctx,db,service,principal,args}=personalFixture();ctx.gateway.groupReply=vi.fn();
 db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
 const root=mkdtempSync(join(tmpdir(),'pa-image-'));ctx.dbPath=join(root,'im.db');mkdirSync(join(root,'message-images'));
 try {
  const bytes=await sharp({create:{width:12,height:8,channels:3,background:'red'}})[format]().toBuffer();
  const sha=createHash('sha256').update(bytes).digest('hex');
  writeFileSync(join(root,'message-images','original'),bytes);
  db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run('image','chat','uploaded',sha,`image/${format}`,`photo.${format}`,bytes.length,'original');
  const source='root = Image("/im/v1/conversations/chat/images/image", "Agreed image")';
  const p=await service.actions.prepareChecked(principal,{...args,request_key:'photo',representation:'owner',conversation_id:'peer',content:'Agreed image',attachments:[{url:'/im/v1/conversations/chat/images/image'}],interactive:{format:'openui',catalog_version:'nano-iui-1',source}});
  expect(p.evidence.payload.attachment_snapshots[0]).toMatchObject({base64:bytes.toString('base64'),sha256:sha,width:12,height:8});
  expect((db.prepare('SELECT payload_json FROM pa_operations WHERE operation_id=?').get(p.proposal_ref)!.payload_json as string)).not.toContain(bytes.toString('base64'));
  const v=service.actions.review(principal,{...args,proposal_ref:p.proposal_ref,payload_digest:p.payload_digest,evidence_digest:p.evidence_digest,verdict:{decision:'allow'}});
  const result=service.actions.commit(principal,{...args,proposal_ref:p.proposal_ref,verdict_ref:v.verdict_ref});
  const message=ctx.messaging.message(result.message_id);
  expect(message.attachments[0]!.url).toMatch(/^\/im\/v1\/conversations\/peer\/images\//);
  const card=db.prepare('SELECT source FROM message_interactive WHERE message_id=?').get(result.message_id)!;
  expect(card.source).toBe(source.replace('/im/v1/conversations/chat/images/image',message.attachments[0]!.url));
  const copy=db.prepare("SELECT * FROM message_images WHERE conversation_id='peer'").get()!;
  writeFileSync(join(root,'message-images','original'),'changed after commit');
  expect(readFileSync(join(root,'message-images',String(copy.storage_name)))).toEqual(bytes);
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('rejects fake media and changed resources, and never sends a denied image',async()=>{
 const {ctx,db,service,principal,args}=personalFixture();ctx.gateway.groupReply=vi.fn();
 const root=mkdtempSync(join(tmpdir(),'pa-image-risk-'));ctx.dbPath=join(root,'im.db');mkdirSync(join(root,'message-images'));
 try {
  const install=(bytes:Buffer,mime:string)=>{
   writeFileSync(join(root,'message-images','original'),bytes);
   db.prepare('INSERT OR REPLACE INTO message_images VALUES(?,?,?,?,?,?,?,?)').run('image','chat','uploaded',createHash('sha256').update(bytes).digest('hex'),mime,'image.png',bytes.length,'original');
  };
  const input={...args,request_key:'photo',representation:'owner',conversation_id:'peer',content:'Image',attachments:[{url:'/im/v1/conversations/chat/images/image'}]};
  install(Buffer.from('not an image'),'image/png');
  await expect(service.actions.prepareChecked(principal,input)).rejects.toThrow('attachment_image_decode_failed');
  const png=await sharp({create:{width:2,height:2,channels:3,background:'red'}}).png().toBuffer();
  install(png,'image/jpeg');
  await expect(service.actions.prepareChecked(principal,input)).rejects.toThrow('attachment_image_unsupported');
  install(png,'image/png');
  const p=await service.actions.prepareChecked(principal,input);
  service.actions.review(principal,{...args,proposal_ref:p.proposal_ref,payload_digest:p.payload_digest,evidence_digest:p.evidence_digest,verdict:{decision:'deny',reason:'Private details in the image'}});
  expect(()=>service.actions.commit(principal,{...args,proposal_ref:p.proposal_ref,verdict_ref:'invented'})).toThrow('independent_review_required');
  const retry=await service.actions.prepareChecked(principal,{...input,request_key:'permitted'});
  const verdict=service.actions.review(principal,{...args,proposal_ref:retry.proposal_ref,payload_digest:retry.payload_digest,evidence_digest:retry.evidence_digest,verdict:{decision:'allow'}});
  install(Buffer.from('new bytes'),'image/png');
  expect(await service.actions.commitChecked(principal,{...args,proposal_ref:retry.proposal_ref,verdict_ref:verdict.verdict_ref})).toMatchObject({state:'not_sent',changed_reason:'attachment_snapshot_changed'});
  expect(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id='peer'").get()!.n).toBe(0);
 }finally{rmSync(root,{recursive:true,force:true});}
});

it('requires the PA itself to be allowed to post before preparing a screenshot', async () => {
  const {db, service, principal, args} = personalFixture();
  const check = {...args, conversation_id:'peer', request_key:'screenshot', prepare_screenshot:true};
  await expect(service.handle(principal,'pa.action.status',check)).rejects.toThrow('destination_not_accessible');
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  await expect(service.handle(principal,'pa.action.status',check)).resolves.toEqual({found:false});
});

it('requires a new image review when nonparticipants gain access to the destination', async () => {
  const {ctx, db, service, principal, args} = personalFixture();
  ctx.gateway.groupReply = vi.fn();
  db.prepare("UPDATE conversations SET type='group', visibility='private' WHERE id='peer'").run();
  db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  const root = mkdtempSync(join(tmpdir(), 'pa-image-audience-'));
  ctx.dbPath = join(root, 'im.db');
  mkdirSync(join(root, 'message-images'));
  try {
    const bytes = await sharp({create:{width:2,height:2,channels:3,background:'red'}}).png().toBuffer();
    writeFileSync(join(root, 'message-images', 'original'), bytes);
    db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(
      'image', 'chat', 'uploaded', createHash('sha256').update(bytes).digest('hex'), 'image/png', 'photo.png', bytes.length, 'original');
    const input = {...args, request_key:'photo-audience', conversation_id:'peer', content:'Image',
      attachments:[{url:'/im/v1/conversations/chat/images/image'}]};
    const privateProposal = await service.actions.prepareChecked(principal, input);
    const verdict = service.actions.review(principal, {...args, proposal_ref:privateProposal.proposal_ref,
      payload_digest:privateProposal.payload_digest, evidence_digest:privateProposal.evidence_digest, verdict:{decision:'allow'}});
    db.prepare("UPDATE conversations SET visibility='public' WHERE id='peer'").run();
    expect(await service.actions.commitChecked(principal, {...args, proposal_ref:privateProposal.proposal_ref,
      verdict_ref:verdict.verdict_ref})).toMatchObject({state:'not_sent', changed_reason:'audience_changed'});
    const publicProposal = await service.actions.prepareChecked(principal, input);
    expect(publicProposal.evidence.recipient).toMatchObject({additional_readers:'eligible_company_members_outside_group'});
    expect(db.prepare("SELECT count(*) n FROM messages WHERE conversation_id='peer'").get()!.n).toBe(0);
  } finally {
    rmSync(root, {recursive:true, force:true});
  }
});


it('allows up to 9 images (<= 36 MiB total) via Markdown links, attaches matched_sources for non-private review, and rejects 10 images or > 36 MiB', async () => {
  const { ctx, db, service, principal, args } = personalFixture();
  ctx.gateway.groupReply = vi.fn();
  db.prepare("INSERT OR IGNORE INTO conversation_participants(conversation_id,user_id) VALUES('peer','a1')").run();
  const root = mkdtempSync(join(tmpdir(), 'pa-image-nine-'));
  ctx.dbPath = join(root, 'im.db');
  mkdirSync(join(root, 'message-images'));
  try {
    const urls: string[] = [];
    for (let i = 1; i <= 10; i++) {
      const tag = String(i).padStart(2, '0');
      const bytes = await sharp({ create: { width: 8 + i, height: 8, channels: 3, background: { r: i * 20, g: 40, b: 80 } } }).png().toBuffer();
      const sha = createHash('sha256').update(bytes).digest('hex');
      writeFileSync(join(root, 'message-images', `img-${tag}`), bytes);
      db.prepare('INSERT INTO message_images VALUES(?,?,?,?,?,?,?,?)').run(`img_${tag}`, 'chat', `uploaded-${tag}`, sha, 'image/png', `report-${tag}.png`, bytes.length, `img-${tag}`);
      db.prepare("INSERT INTO messages(id,conversation_id,sender_user_id,sender_type,content,attachments_json,delivery_status,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(`m_owner_${tag}`, 'chat', 'u1', 'user', `Report photo ${tag}`, JSON.stringify([{ url: `/im/v1/conversations/chat/images/img_${tag}`, file_name: `report-${tag}.png`, content_type: 'image/png' }]), 'completed', `2026-12-09T10:00:${tag}Z`);
      urls.push(`![report-${tag}](/im/v1/conversations/chat/images/img_${tag})`);
    }
    // 6 images (previously blocked at 5) and 9 images both succeed.
    const six = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'six-photos',
      conversation_id: 'peer',
      content: urls.slice(0, 6).join('\n'),
    });
    expect(six.evidence.payload.attachment_snapshots).toHaveLength(6);
    expect(six.evidence.payload.attachment_snapshots[0]).toMatchObject({
      image: true,
      content_review: 'on_demand_image',
      matched_sources: [expect.objectContaining({ conversation_id: 'chat', message_id: 'm_owner_01', is_owner: true })],
    });

    const nine = await service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'nine-photos',
      conversation_id: 'peer',
      content: urls.slice(0, 9).join('\n'),
    });
    expect(nine.evidence.payload.attachment_snapshots).toHaveLength(9);

    // 10 images exceed the 9-image limit.
    await expect(service.actions.prepareChecked(principal, {
      ...args,
      request_key: 'ten-photos',
      conversation_id: 'peer',
      content: urls.join('\n'),
    })).rejects.toThrow('attachment_image_limit');

    // Total size > 36 MiB (e.g. 5 images x 8 MiB = 40 MiB) exceeds the 36 MiB review limit.
    const pngBytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } }).png().toBuffer();
    const oversizedTotal = Array.from({ length: 5 }, (_, idx) => ({
      content_type: 'image/png',
      byte_size: 8 * 1024 * 1024,
      bytes: pngBytes,
      resource_id: `big_${idx}`,
    }));
    await expect(decodePersonalImages(oversizedTotal)).rejects.toThrow('attachment_image_limit');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
