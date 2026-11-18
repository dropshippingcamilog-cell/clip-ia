// Camera tracking on the source video: faces, people, objects and action. The code lives in ./tracking:
//   models.ts           optional ONNX models (faces, ball, object tracker, people, re-identification)
//   frames.ts           reading low-resolution frames and camera cuts with FFmpeg
//   thumbnail-moments.ts  moments that make a good cover picture
//   follow.ts           "follow the speaker" and the face-aware fixed crop
//   object-tracking.ts  manually marked objects, soccer ball detection
//   people-tracking.ts  marked people kept through occlusions and cuts (VitTrack, segmentation, ReID)
//   motion.ts           "follow the action": movement cues, camera pans, split screens
//   review.ts           checks on the rendered output and one bounded correction pass

export { parseSceneCuts } from "./tracking/frames";
export { findThumbnailMoments, type ThumbnailMoment } from "./tracking/thumbnail-moments";
export { type FollowCrop, type FollowFacePreview, planFixedCrop, planFollowCrop, previewFollowFaces } from "./tracking/follow";
export { actionFramingQuality, correctFixedCropFromRenderedFaces, correctFollowCropFromRenderedFaces, correctMotionCropFromRenderedAction, faceFramingQuality, type FixedCropReview, type FollowCropReview, type MotionCropReview, type RenderedActionObservation, type RenderedActionReview, type RenderedFaceObservation, type RenderedFaceReview, reviewRenderedAction, reviewRenderedFaces, shouldKeepFramingCorrection } from "./tracking/review";
export { type ManualMotionTarget, trackManualMotionObject } from "./tracking/object-tracking";
export { trackManualObjectWithVitTrack } from "./tracking/people-tracking";
export { combineManualTargetCenters, fillMissingManualTrack, motionAnalysisFps, type MotionCrop, planManualSubjectSplit, planMotionCrop, sampleSparseVisualActionCues, sampleStreamerVisualActionCues, sampleVisualActionCues, streamerVisualScanWindows, type VisualActionCue } from "./tracking/motion";
