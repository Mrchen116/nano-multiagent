import Fastify from 'fastify';
import sharp from 'sharp';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect, it} from 'vitest';
import {personalFixture} from './personal-fixture.js';
import {registerMediaRoutes} from '../src/media.js';

it('authorizes a thumbnail of an existing upload and preserves its original', async () => {
  const {ctx,db}=personalFixture();
  const temp=mkdtempSync(join(tmpdir(),'im-thumbnail-'));
  const app=Fastify();
  try {
    ctx.dbPath=join(temp,'im.sqlite');
    ctx.uploadDir=temp;
    await registerMediaRoutes(app,ctx);
    const original=await sharp({create:{width:1200,height:600,channels:3,background:'#123456'}}).png().toBuffer();
    writeFileSync(join(temp,'message-images','fixture.png'),original);
    db.prepare("INSERT INTO message_images VALUES('img','chat','source','digest','image/png','fixture.png',?,'fixture.png')").run(original.length);
    for(const kind of ['images','attachments']){
      const path=`/im/v1/conversations/chat/${kind}/img`;
      const thumb=await app.inject(path+'?view=thumbnail');
      expect(thumb.statusCode,thumb.body).toBe(200);
      expect(thumb.headers['content-type']).toMatch(/^image\/webp/);
      expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({width:480,height:240});
      expect((await app.inject(path)).rawPayload.equals(original)).toBe(true);
      expect((await app.inject({url:path+'?view=thumbnail',headers:{'x-user':'u2'}})).statusCode).toBe(404);
    }
  } finally { await app.close(); rmSync(temp,{recursive:true,force:true}); }
});
