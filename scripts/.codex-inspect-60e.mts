import { reviewRenderedFaces } from "../src/lib/video/faces.ts";
import { resolve } from "node:path";

const path = resolve("var/private-media/e393b13db9222baa20be327b/557c7f9e-c8fe-48bf-b120-f6ae4871b9ef/clips/60e4aa34-4482-4445-9ee2-ee3671242c1f.mp4");
const review = await reviewRenderedFaces(path, 39.633333);
console.log(JSON.stringify({
  samples: review?.samples,
  observations: review?.observations.map(({ t, cx, left, right, score }) => ({ t, cx, left, right, score })),
}, null, 2));
