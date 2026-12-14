// Photo attachments for the glasses page: pick or take a picture, shrink it, upload it to the companion and
// remember the upload ids per composer until the message is sent. The companion validates everything again.
(function(root){
 const MAX_EDGE=1600,QUALITY=0.85;
 function fitSize(width,height,max=MAX_EDGE){
  if(!(width>0)||!(height>0))return null;
  const scale=Math.min(1,max/Math.max(width,height));
  return {width:Math.max(1,Math.round(width*scale)),height:Math.max(1,Math.round(height*scale))};
 }
 // Draws the picture onto a canvas (this also drops EXIF data such as GPS) and returns plain base64 JPEG.
 async function toJpegBase64(file,{createImageBitmap,document}={}){
  const make=createImageBitmap||root.createImageBitmap,doc=document||root.document;
  if(typeof make!=='function'||!doc)throw new Error('Photos are not supported in this browser.');
  const bitmap=await make(file);
  try{
   const size=fitSize(bitmap.width,bitmap.height);if(!size)throw new Error('The picture could not be read.');
   const canvas=doc.createElement('canvas');canvas.width=size.width;canvas.height=size.height;
   const context=canvas.getContext('2d');if(!context)throw new Error('Photos are not supported in this browser.');
   context.drawImage(bitmap,0,0,size.width,size.height);
   const url=canvas.toDataURL('image/jpeg',QUALITY),prefix='data:image/jpeg;base64,';
   if(!url.startsWith(prefix))throw new Error('The picture could not be converted.');
   return url.slice(prefix.length);
  }finally{bitmap.close?.();}
 }
 function createPhotoStore(limit=4){
  const items=new Map();
  return {
   add(key,id){const list=items.get(key)||[];if(list.length>=limit)return false;items.set(key,[...list,id]);return true;},
   list(key){return [...(items.get(key)||[])];},
   count(key){return (items.get(key)||[]).length;},
   clear(key){items.delete(key);},
   payload(key){const ids=this.list(key);return ids.length?{attachments:ids}:{};}
  };
 }
 root.WearablePhotos={fitSize,toJpegBase64,createPhotoStore,MAX_EDGE};
})(typeof window!=='undefined'?window:globalThis);
