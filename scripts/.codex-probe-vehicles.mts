import * as ort from "onnxruntime-node";
import { grabFrame } from "../src/lib/video/tracking/frames.ts";
import { sportsFrameSize, sportsTensorData } from "../src/lib/video/tracking/sports-detector.ts";
const source = "var/private-media/e393b13db9222baa20be327b/b2007b7e-e440-4952-abdc-064a1e1a8b0d/source";
const model = await ort.InferenceSession.create("var/models/object_detection_yolox_2022nov.onnx", { intraOpNumThreads: 1, interOpNumThreads: 1, executionMode: "sequential", logSeverityLevel: 3 });
for (const time of [756.2, 762, 788.3, 790, 800]) {
 const size = sportsFrameSize(1920,1080);
 const raw = await grabFrame(source,time,size);
 const rgb = new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength);
 const tensor = sportsTensorData(rgb,size.width,size.height);
 const result = await model.run({[model.inputNames[0]]:new ort.Tensor("float32",tensor,[1,3,640,640])});
 const out=result[model.outputNames[0]]; const vals=out.data; const rows=out.dims[1],cols=out.dims[2]; const candidates=[]; let row=0;
 for(const stride of [8,16,32]) { const side=640/stride; for(let gy=0;gy<side;gy++) for(let gx=0;gx<side;gx++,row++) {const at=row*cols;const obj=vals[at+4];const cx=(vals[at]+gx)*stride/size.width,cy=(vals[at+1]+gy)*stride/size.height,w=Math.exp(vals[at+2])*stride/size.width,h=Math.exp(vals[at+3])*stride/size.height;for(const [id,name] of [[2,"car"],[3,"motorcycle"],[4,"airplane"],[5,"bus"],[7,"truck"],[8,"boat"]]){const score=obj*vals[at+5+id];if(score>.08)candidates.push({name,score:+score.toFixed(3),cx:+cx.toFixed(3),cy:+cy.toFixed(3),w:+w.toFixed(3),h:+h.toFixed(3)});}} }
 candidates.sort((a,b)=>b.score-a.score); console.log(JSON.stringify({time,top:candidates.slice(0,12)}));
}
await model.release();
