// What the agent hands the user: artifacts and the artifact:// server (artifacts.ts; create_artifact in artifact.ts), the
// images it shows (images/; show_image in image.ts) and the pull request and document cards under a reply
// (chat-cards/). setup.ts wires the images and the cards into the app.
export { createArtifact } from './artifact';
export { ghExec } from './chat-cards/gh';
export { ghError, type GhExec, parsePullRequestUrl } from './chat-cards/pull-requests';
export { ARTIFACT_SCHEME, type ArtifactInput, ArtifactStore, kindLabel, serveArtifactRequest } from './artifacts';
export { imageSize, sniffImage } from './images/sniff';
export { describeImage, imagesByCall, resolveUserPath, SHOWN_PREFIX, storeImage } from './images/store';
