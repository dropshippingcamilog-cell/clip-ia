// Pure helpers for "follow the speaker" 9:16 reframing: face boxes in, an FFmpeg crop expression out.
// The code lives in ./framing:
//   geometry.ts      detector input size, face boxes and coordinate conversions; shared types
//   split-screen.ts  when and how two people are shown stacked in a split screen
//   speaker-path.ts  who is speaking and which face the camera follows over time
//   crop-path.ts     smoothing the path and turning it into crop keyframes and an FFmpeg expression

export { faceAppearanceSimilarity, type CropKey, type CutMarks, decodeFaces, DETECT_HEIGHT, DETECT_WIDTH, type FaceBox, type FaceObservation, type ManualFaceTarget, type SpeakerInterval, type SpeechInterval, toDetectorX, toDetectorY, toSourceX, toSourceY, type TrackSample } from "./framing/geometry";
export { choosePrimarySpeaker, planSpeakerSplitScreen, planSplitScreen, type SplitPlan, type SplitShot } from "./framing/split-screen";
export { chooseSpeakerPath, estimateFaceTrackConfidence, mouthActivity, retainStableFaceObservations } from "./framing/speaker-path";
export { chooseStaticCropCenter, cropExpression, cropKeyPositionAt, fillGaps, fitCropCenterToFace, guardFaceEdgeMargin, medianSmooth, planCrop, verticalCropWidth } from "./framing/crop-path";
