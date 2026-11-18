import { desc, eq } from "drizzle-orm";
import { getDatabase, closeDatabase } from "../src/lib/db/index.ts";
import { clips, mediaAssets } from "../src/lib/db/schema.ts";
const db=getDatabase();
try {
 const rows=await db.select({clip:clips,asset:mediaAssets}).from(clips).innerJoin(mediaAssets,eq(clips.assetId,mediaAssets.id)).orderBy(desc(clips.createdAt)).limit(250);
 const recent=rows.filter(({clip})=>clip.createdAt.toISOString().startsWith("2026-11-10")&&clip.renderOptions?.layout==="follow");
 console.log(recent.map(({clip,asset})=>{const p=clip.renderOptions?.renderedPath;const pts=p?.points??[];return JSON.stringify({id:clip.id,created:clip.createdAt.toISOString(),asset:asset.originalName,assetId:asset.id,sourceKey:asset.objectKey,title:clip.title,quality:clip.renderOptions?.technicalQuality?.score,framing:clip.renderOptions?.technicalQuality?.checks.framing,continuity:clip.renderOptions?.technicalQuality?.checks.continuity,warnings:clip.renderOptions?.qualityWarnings,pointCount:pts.length,centerMin:pts.length?Math.min(...pts.map(x=>x.center)):null,centerMax:pts.length?Math.max(...pts.map(x=>x.center)):null,sourceStart:clip.startSeconds,sourceEnd:clip.endSeconds,teaser:clip.teaser,videoKey:clip.renderObjectKey});}).join("\n"));
} finally {await closeDatabase();}
