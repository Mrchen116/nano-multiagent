import sharp from 'sharp';
import { isRasterImageMime } from '@nano/product-contracts';
import { fail, type Row } from './context.js';

export const MAX_PERSONAL_REVIEW_IMAGES = 9;
export const MAX_PERSONAL_REVIEW_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_PERSONAL_REVIEW_IMAGE_TOTAL_BYTES = 36 * 1024 * 1024;

/** Decode bounded static images before freezing their dimensions and media type.
 *
 * Args:
 *   snapshots: Candidate attachment snapshots with raw bytes and declared metadata.
 * Returns:
 *   Verified static raster snapshots enriched with decoded width and height.
 */
export async function decodePersonalImages(snapshots:Row[]):Promise<Row[]> {
  const images=snapshots.filter(row=>isRasterImageMime(row.content_type));
  if(images.length>MAX_PERSONAL_REVIEW_IMAGES||images.reduce((total,row)=>total+row.byte_size,0)>MAX_PERSONAL_REVIEW_IMAGE_TOTAL_BYTES)fail(422,'attachment_image_limit');
  return Promise.all(images.map(async row=>{
    if(row.byte_size>MAX_PERSONAL_REVIEW_IMAGE_BYTES)fail(422,'attachment_image_limit');
    try {
      const decoder=sharp(row.bytes,{animated:true,limitInputPixels:4096*4096});
      const metadata=await decoder.metadata();
      const types:Record<string,string>={png:'image/png',jpeg:'image/jpeg',webp:'image/webp'};
      if(!metadata.format||types[metadata.format]!==row.content_type||(metadata.pages??1)!==1||!metadata.width||!metadata.height||metadata.width>4096||metadata.height>4096)fail(422,'attachment_image_unsupported');
      await decoder.raw().toBuffer();
      return {...row,width:metadata.width,height:metadata.height};
    } catch(error) {
      if((error as {statusCode?:number}).statusCode)throw error;
      fail(422,'attachment_image_decode_failed');
    }
  }));
}
